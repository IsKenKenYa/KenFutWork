import { isDeepStrictEqual } from "node:util";
import type { CodeExecutionScope } from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ServerEnv } from "../config/env.js";
import { withToolScope } from "../features/execution/scope-service.js";
import type { PermissionInvocation } from "../features/permissions/approval-types.js";
import {
  allowsPlanControl,
  narrowCodeApprovalMode,
} from "../features/permissions/code-policy.js";
import type { PermissionService } from "../features/permissions/permission-service.js";
import { isStrictReadOnlyShellCommand } from "../features/permissions/shell-readonly-classifier.js";
import { contributionFingerprint } from "./contribution-fingerprint.js";
import { findOwnedToolInterruption } from "./owned-tool-interruption.js";
import { publicToolArguments } from "./tool-arguments.js";
import type {
  AgentRunEvent,
  AgentRunEventPayloads,
  CapabilityRegistration,
  CapabilityRegistry,
  DepsOf,
  DynamicToolEntry,
  KernelEvents,
  ListenerOf,
  PluginContext,
  PromptCompositionContext,
  PromptSectionDefinition,
  RunToolResolutionContext,
  SerialListener,
  ServiceKey,
  ServiceMap,
  SystemPromptRegistry,
  ToolContributionSnapshot,
  ToolDefinition,
  ToolDenial,
  ToolExecutionContext,
  ToolExecutionObservation,
  ToolRegistry,
  ToolScope,
  TurnStoppingPayload,
  WaterfallListener,
} from "./types.js";

type RegisterFn = <K extends ServiceKey>(
  key: K,
  factory: (deps: DepsOf<K>) => ServiceMap[K],
) => void;

type GetFn = <K extends ServiceKey>(key: K) => ServiceMap[K];

export class ToolDeniedError extends Error {
  readonly denial: ToolDenial;

  constructor(toolName: string, reason: string | undefined) {
    super(
      `工具 ${toolName} 被 tool-pre-execute 拦截拒绝${reason ? `：${reason}` : ""}`,
    );
    this.name = "ToolDeniedError";
    this.denial = {
      isError: true,
      errorCode: "tool_denied",
      status: "denied",
      error: reason?.trim() || "工具未获授权，请检查任务权限。",
    };
  }
}

/**
 * agent-run 事件缝派发器（DEC-1，只有 3 个事件）。
 * waterfall：监听器按注册顺序包链，必须调 next() 委托，不调即拦截；
 * serial：监听器按注册顺序串行，next() 进入下一个。
 */
export class AgentRunEventBus {
  private readonly listeners = new Map<
    AgentRunEvent,
    Array<
      (
        payload: never,
        next: never,
      ) => Promise<AgentRunEventPayloads[AgentRunEvent]> | Promise<void>
    >
  >();

  on<E extends AgentRunEvent>(event: E, listener: ListenerOf<E>): () => void {
    const bucket = this.listeners.get(event) ?? [];
    bucket.push(listener as never);
    this.listeners.set(event, bucket);
    return () => {
      const current = this.listeners.get(event);
      if (!current) {
        return;
      }
      const index = current.indexOf(listener as never);
      if (index >= 0) {
        current.splice(index, 1);
      }
    };
  }

  emitWaterfall<E extends Exclude<AgentRunEvent, "turn-stopping">>(
    event: E,
    payload: AgentRunEventPayloads[E],
  ): Promise<AgentRunEventPayloads[E]> {
    // 派发前拷贝快照：监听器执行期间退订会 splice 实时数组，
    // 按索引推进就会跳过后续监听器。
    const chain = [
      ...((this.listeners.get(event) ?? []) as unknown as Array<
        WaterfallListener<E>
      >),
    ];
    const dispatch = (
      index: number,
      current: AgentRunEventPayloads[E],
    ): Promise<AgentRunEventPayloads[E]> => {
      const listener = chain[index];
      if (!listener) {
        return Promise.resolve(current);
      }
      return listener(current, (next) => dispatch(index + 1, next));
    };
    return dispatch(0, payload);
  }

  emitSerial(
    event: "turn-stopping",
    payload: TurnStoppingPayload,
  ): Promise<void> {
    const chain = (this.listeners.get(event) ?? []) as unknown as Array<
      SerialListener<"turn-stopping">
    >;
    const dispatch = (index: number): Promise<void> => {
      const listener = chain[index];
      if (!listener) {
        return Promise.resolve();
      }
      return listener(payload, () => dispatch(index + 1));
    };
    return dispatch(0);
  }
}

class ToolRegistrationRevokedError extends ToolDeniedError {}

function registrationSignature(tool: ToolDefinition) {
  return {
    name: tool.name,
    scope: tool.scope,
    access: tool.access,
    planControl: tool.planControl,
    readonlyExecution: tool.readonlyExecution,
    approvalReviewKind: tool.approvalReviewKind,
    parameters: structuredClone(tool.parameters),
    configurationVersion: tool.configurationVersion,
  };
}

function contributionSignature(
  kind: "static" | "dynamic",
  entry: ToolDefinition | DynamicToolEntry,
) {
  const value =
    kind === "static"
      ? {
          ...registrationSignature(entry as ToolDefinition),
          execute: (entry as ToolDefinition).execute.toString(),
        }
      : {
          id: (entry as DynamicToolEntry).id,
          scope: entry.scope,
          configurationVersion: entry.configurationVersion,
          resolve: (entry as DynamicToolEntry).resolve.toString(),
        };
  return contributionFingerprint(value);
}
type RegistrationReceipt = {
  token: symbol;
  key: string;
  signature: ReturnType<typeof registrationSignature>;
  frozenSignature?: string;
} & (
  | {
      kind: "static";
      definition: ToolDefinition;
      execute: ToolDefinition["execute"];
      schema: ToolDefinition["zodSchema"];
    }
  | {
      kind: "dynamic";
      resolver: DynamicToolEntry["resolve"];
      resolution: RunToolResolutionContext;
    }
);

/** 统一工具注册表：schema + scope + guarded 执行（先过 tool-pre-execute 事件）。 */
export class ToolRegistryImpl implements ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly dynamicEntries = new Map<string, DynamicToolEntry>();
  private readonly staticTokens = new Map<string, symbol>();
  private readonly dynamicTokens = new Map<string, symbol>();
  private readonly receipts = new WeakMap<
    ToolDefinition,
    RegistrationReceipt
  >();

  constructor(
    private readonly events: AgentRunEventBus,
    private readonly permissions?: () => PermissionService | undefined,
  ) {}

  register(tool: ToolDefinition): () => void {
    if (this.tools.has(tool.name)) {
      throw new Error(`[kernel] 工具 ${tool.name} 重复注册。`);
    }
    const key = tool.name;
    const token = Symbol(key);
    this.tools.set(key, tool);
    this.staticTokens.set(key, token);
    this.receipts.set(tool, {
      kind: "static",
      key,
      token,
      definition: tool,
      execute: tool.execute,
      schema: tool.zodSchema,
      signature: registrationSignature(tool),
    });
    return () => {
      if (this.staticTokens.get(key) !== token) return;
      this.tools.delete(key);
      this.staticTokens.delete(key);
    };
  }

  registerDynamic(entry: DynamicToolEntry): () => void {
    if (this.dynamicEntries.has(entry.id)) {
      throw new Error(`[kernel] 动态工具 ${entry.id} 重复注册。`);
    }
    const key = entry.id;
    const token = Symbol(key);
    this.dynamicEntries.set(key, entry);
    this.dynamicTokens.set(key, token);
    return () => {
      if (this.dynamicTokens.get(key) !== token) return;
      this.dynamicEntries.delete(key);
      this.dynamicTokens.delete(key);
    };
  }

  resolveRunTools(ctx: RunToolResolutionContext): ToolDefinition[] {
    if (
      ctx.frozenContributions &&
      ctx.frozenContributions.preset !== ctx.preset
    )
      throw new Error("运行能力快照与工作方式不一致，不能解析工具。");
    const matches = (
      kind: "static" | "dynamic",
      key: string,
      entry: ToolDefinition | DynamicToolEntry,
    ) =>
      !ctx.frozenContributions ||
      ctx.frozenContributions.entries.some(
        (frozen) =>
          frozen.kind === kind &&
          frozen.id === key &&
          frozen.signature === contributionSignature(kind, entry),
      );
    const statics = this.list(ctx.preset).flatMap((tool) => {
      if (!matches("static", tool.name, tool)) return [];
      if (!ctx.frozenContributions) return [tool];
      const definition = { ...tool };
      const receipt = this.receipts.get(tool);
      if (!receipt || receipt.kind !== "static")
        throw new Error("静态工具注册缺少有效凭据。");
      this.receipts.set(definition, {
        ...receipt,
        frozenSignature: contributionSignature("static", tool),
      });
      return [definition];
    });
    const resolved: ToolDefinition[] = [];
    for (const [key, entry] of this.dynamicEntries) {
      if (entry.scope !== "shared" && entry.scope !== ctx.preset) {
        continue;
      }
      if (!matches("dynamic", key, entry)) continue;
      const tool = entry.resolve(ctx);
      if (tool && (tool.scope === "shared" || tool.scope === ctx.preset)) {
        // Each resolved receipt carries its own Run context, even when a factory reuses an object.
        const definition = { ...tool };
        const token = this.dynamicTokens.get(key);
        if (!token) throw new Error("动态工具注册缺少有效凭据。");
        this.receipts.set(definition, {
          kind: "dynamic",
          key,
          token,
          resolver: entry.resolve,
          resolution: ctx,
          signature: registrationSignature(tool),
          ...(ctx.frozenContributions
            ? { frozenSignature: contributionSignature("dynamic", entry) }
            : {}),
        });
        resolved.push(definition);
      }
    }
    return [...statics, ...resolved];
  }

  captureContributions(preset: "code" | "design"): ToolContributionSnapshot {
    return {
      version: 1,
      preset,
      entries: [
        ...this.list(preset).map((tool) => ({
          kind: "static" as const,
          id: tool.name,
          signature: contributionSignature("static", tool),
        })),
        ...[...this.dynamicEntries.values()]
          .filter((entry) => entry.scope === "shared" || entry.scope === preset)
          .map((entry) => ({
            kind: "dynamic" as const,
            id: entry.id,
            signature: contributionSignature("dynamic", entry),
          })),
      ].sort((left, right) =>
        `${left.kind}:${left.id}` < `${right.kind}:${right.id}`
          ? -1
          : `${left.kind}:${left.id}` > `${right.kind}:${right.id}`
            ? 1
            : 0,
      ),
    };
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  require(name: string): ToolDefinition {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`[kernel] 工具 ${name} 未注册。`);
    }
    return tool;
  }

  list(scope?: ToolScope): ToolDefinition[] {
    const all = [...this.tools.values()];
    if (!scope) {
      return all;
    }
    return all.filter(
      (tool) => tool.scope === scope || tool.scope === "shared",
    );
  }

  async execute(
    name: string,
    args: Record<string, unknown>,
    execCtx: ToolExecutionContext = {},
  ): Promise<unknown> {
    return this.executeDefinition(this.require(name), args, execCtx);
  }

  private currentDefinition(
    tool: ToolDefinition,
    receipt: RegistrationReceipt | undefined,
  ): ToolDefinition {
    const denied = () =>
      new ToolRegistrationRevokedError(
        tool.name,
        "工具注册或schema已改变，请重新发起工具调用。",
      );
    if (!receipt) throw denied();
    let current: ToolDefinition | undefined | null;
    if (receipt.kind === "static") {
      current = this.tools.get(receipt.key);
      if (
        this.staticTokens.get(receipt.key) !== receipt.token ||
        current !== receipt.definition ||
        current.execute !== receipt.execute ||
        current.zodSchema !== receipt.schema
      )
        throw denied();
      if (
        receipt.frozenSignature &&
        receipt.frozenSignature !== contributionSignature("static", current)
      )
        throw denied();
    } else {
      const entry = this.dynamicEntries.get(receipt.key);
      if (
        !entry ||
        this.dynamicTokens.get(receipt.key) !== receipt.token ||
        entry.resolve !== receipt.resolver
      )
        throw denied();
      if (
        receipt.frozenSignature &&
        receipt.frozenSignature !== contributionSignature("dynamic", entry)
      )
        throw denied();
      current = entry.resolve(receipt.resolution);
    }
    if (
      !current ||
      !isDeepStrictEqual(registrationSignature(current), receipt.signature)
    )
      throw denied();
    return current;
  }

  async executeDefinition(
    tool: ToolDefinition,
    args: Record<string, unknown>,
    execCtx: ToolExecutionContext = {},
  ): Promise<unknown> {
    execCtx.signal?.throwIfAborted();
    const receipt = this.receipts.get(tool);
    const handle = execCtx.scopeHandle;
    const approval = execCtx.codeApproval;
    const permissions = handle ? this.permissions?.() : undefined;
    let invocation: PermissionInvocation | undefined;
    let observedStarted = false;
    let executionCompleted = false;
    let normalizedArgs = args;
    const observe = async (
      phase: ToolExecutionObservation["phase"],
      output?: unknown,
      error?: ToolExecutionObservation["error"],
    ) => {
      await execCtx.observeToolExecution?.({
        phase,
        runId: execCtx.runId,
        toolCallId: execCtx.toolCallId,
        scopeHandle: handle,
        definition: tool,
        args: normalizedArgs,
        ...(phase === "completed" ? { output } : {}),
        ...(error ? { error } : {}),
      });
    };
    try {
      const planControl = tool.planControl !== undefined;
      if (
        planControl &&
        (handle?.preset !== "code" ||
          (tool.scope !== "code" && tool.scope !== "shared") ||
          !allowsPlanControl({
            role: handle.role,
            access: tool.access,
            planControl: tool.planControl,
          }))
      )
        throw new ToolDeniedError(
          tool.name,
          "规划控制必须由主Code Task独立声明，不能混合资源访问效果。",
        );
      const registered = this.currentDefinition(tool, receipt);
      const normalized = (
        registered.zodSchema ?? z.fromJSONSchema(registered.parameters)
      ).parse(args) as Record<string, unknown>;
      normalizedArgs = normalized;
      const revalidateRegistration = () => {
        const current = this.currentDefinition(tool, receipt);
        if (execCtx.frozenContributions && receipt) {
          if (
            execCtx.workContext &&
            execCtx.frozenContributions.preset !== execCtx.workContext.preset
          )
            throw new ToolRegistrationRevokedError(
              tool.name,
              "能力快照与本轮工作方式不一致。",
            );
          const admitted = execCtx.frozenContributions.entries.find(
            (entry) => entry.kind === receipt?.kind && entry.id === receipt.key,
          );
          const live = this.captureContributions(
            execCtx.frozenContributions.preset,
          ).entries.find(
            (entry) => entry.kind === receipt?.kind && entry.id === receipt.key,
          );
          if (!admitted || !live || admitted.signature !== live.signature)
            throw new ToolRegistrationRevokedError(
              tool.name,
              "工具不属于本轮已接纳能力，请重新提交输入。",
            );
        }
        try {
          const fresh = (
            current.zodSchema ?? z.fromJSONSchema(current.parameters)
          ).parse(args);
          if (!isDeepStrictEqual(fresh, normalized))
            throw new Error("schema normalization changed");
        } catch {
          throw new ToolRegistrationRevokedError(
            tool.name,
            "工具schema已改变，原审批参数不再有效，请重新发起工具调用。",
          );
        }
      };
      let approvedExecutionMode: ToolExecutionContext["approvedExecutionMode"];
      let invocationScope: CodeExecutionScope | undefined;
      let fullAccess = false;
      let effectiveAccess = tool.access;
      let approvalSummary: string | undefined;
      if (execCtx.scopeHandle) {
        const policy = await approval?.resolve();
        await execCtx.scopeHandle.resolvePath(".", "read");
        if (
          tool.scope !== "shared" &&
          tool.scope !==
            (execCtx.workContext?.preset ?? execCtx.scopeHandle.preset)
        )
          throw new ToolDeniedError(tool.name, "工具模式与当前Task不匹配。");
        const readonly =
          execCtx.scopeHandle.role === "explore" ||
          execCtx.scopeHandle.role === "review" ||
          execCtx.scopeHandle.describe().sandboxMode === "read-only";
        if (
          readonly &&
          !planControl &&
          tool.access !== "read" &&
          !(tool.access === "execute" && tool.readonlyExecution)
        )
          throw new ToolDeniedError(
            tool.name,
            "当前作用域只读，该工具没有声明可验证的只读执行能力。",
          );
        if (
          !approval ||
          !policy ||
          !execCtx.runId ||
          !execCtx.toolCallId ||
          !execCtx.actor ||
          !permissions
        )
          throw new ToolDeniedError(tool.name, "缺少可信逐调用审批上下文。");
        const scope = execCtx.scopeHandle.describe();
        invocationScope = scope;
        if (execCtx.actor.instanceId !== scope.instanceId) {
          throw new ToolDeniedError(
            tool.name,
            "调用者与工作域不属于同一本地实例。",
          );
        }
        if (
          tool.planControl === "exit" &&
          (policy.planEnabled !== true ||
            !Number.isSafeInteger(policy.planningEpoch))
        )
          throw new ToolDeniedError(
            tool.name,
            "退出规划要求当前Task持久规划仍开启。",
          );
        if (policy.scopeGeneration !== scope.generation)
          throw new ToolDeniedError(tool.name, "工具调用的授权代际已失效。");
        if (registered.resolveApproval) {
          const override = await registered.resolveApproval(
            normalized,
            execCtx,
          );
          if (override?.denyReason) {
            throw new ToolDeniedError(tool.name, override.denyReason);
          }
          if (override?.summary) {
            approvalSummary = override.summary;
          }
          if (override?.access) {
            const inReadOnlyMode =
              policy.mode === "plan" ||
              approval.ceiling === "plan" ||
              execCtx.executionMode === "plan" ||
              execCtx.executionMode === "solo";
            if (
              !(
                inReadOnlyMode &&
                tool.access !== "read" &&
                override.access === "read"
              )
            ) {
              effectiveAccess = override.access;
            }
          }
        }
        const bashCommand =
          tool.name === "Bash" &&
          typeof normalized.command === "string" &&
          (!normalized.env ||
            (typeof normalized.env === "object" &&
              Object.keys(normalized.env).length === 0))
            ? normalized.command
            : undefined;
        invocation = {
          preset: execCtx.workContext?.preset ?? execCtx.scopeHandle.preset,
          ...(execCtx.goalId ? { goalId: execCtx.goalId } : {}),
          instanceId: scope.instanceId,
          taskId: scope.taskId,
          runId: execCtx.runId,
          toolCallId: execCtx.toolCallId,
          agentId: execCtx.scopeHandle.agentId,
          role: execCtx.scopeHandle.role,
          scopeGeneration: policy.scopeGeneration,
          branchGeneration: policy.branchGeneration,
          mode: policy.mode,
          approvalCeiling: policy.activeCeiling ?? approval.ceiling,
          toolName: tool.name,
          args: normalized,
          displayArgs: publicToolArguments(tool, normalized),
          access: effectiveAccess,
          ...(approvalSummary ? { summary: approvalSummary } : {}),
          planControl: tool.planControl,
          ...(tool.planControl === "exit"
            ? { planningEpoch: policy.planningEpoch }
            : {}),
          readonlyExecution: tool.readonlyExecution,
          ...(bashCommand !== undefined &&
          isStrictReadOnlyShellCommand(bashCommand)
            ? { readonlyCommandSafe: true }
            : {}),
          reviewKind: tool.approvalReviewKind,
          ...(execCtx.actor &&
          execCtx.requestModel &&
          execCtx.readApprovalContext
            ? {
                reviewContext: {
                  actor: execCtx.actor,
                  readContext: execCtx.readApprovalContext,
                  scope,
                  maxCharacters:
                    execCtx.scopeHandle.backend.limits.codeReadPageCharacters,
                  requestModel: execCtx.requestModel,
                  ...(execCtx.modelSpecifier
                    ? { modelSpecifier: execCtx.modelSpecifier }
                    : {}),
                },
              }
            : {}),
          signal: execCtx.signal,
          ...(execCtx.threadId ? { threadId: execCtx.threadId } : {}),
        };
      } else if (registered.resolveApproval) {
        const override = await registered.resolveApproval(normalized, execCtx);
        if (override?.denyReason) {
          throw new ToolDeniedError(tool.name, override.denyReason);
        }
        if (override?.access) {
          const inReadOnlyMode =
            execCtx.executionMode === "plan" ||
            execCtx.executionMode === "solo";
          if (
            !(
              inReadOnlyMode &&
              tool.access !== "read" &&
              override.access === "read"
            )
          ) {
            effectiveAccess = override.access;
          }
        }
      }
      revalidateRegistration();
      await observe("started");
      observedStarted = true;
      const decision = await this.events.emitWaterfall("tool-pre-execute", {
        ...(execCtx.goalId ? { goalId: execCtx.goalId } : {}),
        ...(execCtx.executionMode
          ? { executionMode: execCtx.executionMode }
          : {}),
        args: normalized,
        ...(invocation ? { permissionInvocation: invocation } : {}),
        decision: "allow",
        runId: execCtx.runId,
        ...(execCtx.threadId ? { threadId: execCtx.threadId } : {}),
        toolName: tool.name,
        ...(effectiveAccess ? { access: effectiveAccess } : {}),
      });
      if (decision.decision === "deny") {
        throw new ToolDeniedError(tool.name, decision.denyReason);
      }
      execCtx.signal?.throwIfAborted();
      revalidateRegistration();
      if (invocation && handle && approval && permissions) {
        const current = await approval.resolve();
        await handle.resolvePath(".", "read");
        if (
          invocation.planControl === "exit" &&
          (current.planEnabled !== true ||
            current.planningEpoch !== invocation.planningEpoch)
        )
          throw new ToolDeniedError(
            tool.name,
            "等待批准期间规划代际已改变，原批准不能退出新规划。",
          );
        if (
          current.branchGeneration !== invocation.branchGeneration ||
          current.scopeGeneration !== handle.describe().generation
        )
          throw new ToolDeniedError(
            tool.name,
            "等待审批期间 Task 授权代际或分支已改变。",
          );
        const reviewed = await permissions.revalidate(
          invocation,
          current.scopeGeneration,
        );
        if (reviewed.decision === "deny")
          throw new ToolDeniedError(tool.name, reviewed.reason);
        execCtx.signal?.throwIfAborted();
        revalidateRegistration();
        const claim = permissions.claim({
          ...invocation,
          mode: current.mode,
        });
        if (claim.decision === "deny")
          throw new ToolDeniedError(tool.name, claim.reason);
        // 原申请通过签名和答复核验后，执行时绑定刚核验的授权版本。
        if (invocation.scopeGeneration !== current.scopeGeneration)
          invocation = {
            ...invocation,
            scopeGeneration: current.scopeGeneration,
          };
        approvedExecutionMode = narrowCodeApprovalMode(
          invocation.mode === "plan" || current.mode === "plan"
            ? "plan"
            : current.mode,
          invocation.approvalCeiling,
        );
        fullAccess =
          current.activeCeiling === "yolo" && approvedExecutionMode === "yolo";
      }
      revalidateRegistration();
      const { observeToolExecution: _observer, ...implementationContext } =
        execCtx;
      const execute = () =>
        tool.execute(
          normalized,
          invocation
            ? {
                ...implementationContext,
                permissionInvocation: invocation,
                approvedExecutionMode,
              }
            : implementationContext,
        );
      const output = await (invocationScope && handle
        ? withToolScope(handle, invocationScope, fullAccess, execute)
        : execute());
      executionCompleted = true;
      await observe("completed", output);
      return output;
    } catch (error) {
      if (
        error instanceof ToolRegistrationRevokedError &&
        invocation &&
        permissions
      )
        await permissions
          .cancel(
            {
              instanceId: invocation.instanceId,
              taskId: invocation.taskId,
              runId: invocation.runId,
              agentId: invocation.agentId,
              toolCallId: invocation.toolCallId,
            },
            "工具注册已撤销，原审批不能重用。",
          )
          .catch(() => {});
      if (!executionCompleted) {
        if (!observedStarted) await observe("started");
        const interruption = findOwnedToolInterruption(error);
        await observe(
          interruption ? "cancelled" : "failed",
          undefined,
          interruption
            ? undefined
            : error instanceof ToolDeniedError
              ? error.denial
              : error instanceof Error
                ? error.message
                : String(error),
        );
      }
      throw error;
    }
  }
}

/**
 * 系统提示段注册表：插件贡献段（scope/order/resolve），组装按 scope 过滤、
 * order 升序（Map 迭代序=注册序，sort 稳定 → 同 order 保注册序）、空段剔除。
 */
export class SystemPromptRegistryImpl implements SystemPromptRegistry {
  private readonly sections = new Map<string, PromptSectionDefinition>();

  register(section: PromptSectionDefinition): () => void {
    if (this.sections.has(section.name)) {
      throw new Error(`[kernel] 提示段 ${section.name} 重复注册。`);
    }
    this.sections.set(section.name, section);
    return () => {
      this.sections.delete(section.name);
    };
  }

  async compose(ctx: PromptCompositionContext): Promise<string> {
    const execution = ctx.execution;
    const workContext = execution?.workContext;
    // Task preset identifies the execution host; the admitted Run freezes its working mode.
    // A work snapshot is usable only with the same actual Task handle and Run actor.
    if (
      workContext
        ? !ctx.scopeHandle ||
          execution?.scopeHandle !== ctx.scopeHandle ||
          !execution?.runId ||
          execution?.actor?.instanceId !==
            ctx.scopeHandle.describe().instanceId ||
          workContext.preset !== ctx.preset
        : ctx.scopeHandle && ctx.scopeHandle.preset !== ctx.preset
    )
      throw new Error("系统提示工作模式与可信Task不匹配。");
    const active = [...this.sections.values()].filter(
      (section) => section.scope === "always" || section.scope === ctx.preset,
    );
    active.sort((a, b) => a.order - b.order);
    const texts: string[] = [];
    for (const section of active) {
      const text = await section.resolve(ctx);
      if (text && text.trim().length > 0) {
        texts.push(text);
      }
    }
    return texts.join("\n\n");
  }
}

/** 能力贡献者注册表：开放贡献（同一 capability 多 provider）、运行时按 key 解析。 */
export class CapabilityRegistryImpl implements CapabilityRegistry {
  private readonly providers = new Map<
    string,
    Map<string, CapabilityRegistration<unknown>>
  >();

  register<T>(
    capability: string,
    provider: CapabilityRegistration<T>,
  ): () => void {
    const bucket = this.providers.get(capability) ?? new Map();
    if (bucket.has(provider.id)) {
      throw new Error(
        `[kernel] 能力 ${capability} 的贡献者 ${provider.id} 重复注册。`,
      );
    }
    bucket.set(
      provider.id,
      provider as unknown as CapabilityRegistration<unknown>,
    );
    this.providers.set(capability, bucket);
    return () => {
      bucket.delete(provider.id);
    };
  }

  list<T>(capability: string): Array<CapabilityRegistration<T>> {
    const bucket = this.providers.get(capability);
    if (!bucket) {
      return [];
    }
    return [...bucket.values()] as unknown as Array<CapabilityRegistration<T>>;
  }

  get<T>(capability: string, id: string): T | undefined {
    return this.providers.get(capability)?.get(id)?.value as T | undefined;
  }

  require<T>(capability: string, id: string): T {
    const value = this.get<T>(capability, id);
    if (value === undefined) {
      throw new Error(`[kernel] 能力 ${capability} 的贡献者 ${id} 未注册。`);
    }
    return value;
  }
}

export interface KernelContextOptions {
  env: ServerEnv;
  /** worker 进程 compose 时不传 Fastify 实例，此时 ctx.app 访问即抛错。 */
  app?: FastifyInstance;
  register: RegisterFn;
  get: GetFn;
  tryGet: <K extends ServiceKey>(key: K) => ServiceMap[K] | undefined;
  events: AgentRunEventBus;
  /** kernel dispose 时 LIFO 执行的 disposer 收集器（ctx.effect 落点）。 */
  addDisposer: (disposer: () => void | Promise<void>) => void;
}

export function createPluginContext(
  options: KernelContextOptions,
): PluginContext {
  const { env, events, addDisposer } = options;
  const appInstance: FastifyInstance | undefined = options.app;

  const context: PluginContext = {
    register: (key, factory) => options.register(key, factory),
    get: (key) => options.get(key),
    tryGet: (key) => options.tryGet(key),
    effect: (fn) => {
      const disposer = fn();
      if (typeof disposer === "function") {
        addDisposer(disposer);
      }
    },
    on: <E extends AgentRunEvent>(event: E, listener: ListenerOf<E>) =>
      events.on(event, listener),
    get app() {
      if (!appInstance) {
        throw new Error(
          "[kernel] ctx.app 在本进程不可用（composePlugins 未传入 Fastify 实例）。",
        );
      }
      return appInstance;
    },
    env,
  };
  return context;
}

export function createKernelEvents(events: AgentRunEventBus): KernelEvents {
  return {
    emitPreStep: (payload) => events.emitWaterfall("pre-step", payload),
    emitToolPreExecute: (payload) =>
      events.emitWaterfall("tool-pre-execute", payload),
    emitTurnStopping: (payload) => events.emitSerial("turn-stopping", payload),
  };
}
