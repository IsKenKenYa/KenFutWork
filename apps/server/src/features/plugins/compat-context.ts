import type { PluginUiSlot } from "@kenfutwork/shared";
import {
  createResourceDisposer,
  type ResourceDisposer,
} from "../../kernel/disposal.js";

import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolRegistry,
} from "../../kernel/types.js";
import { EVENT_ALIASES, partitionCapabilities } from "./capability-binding.js";
import type { PluginCommandHandler } from "./plugin-contributions.js";

/**
 * 兼容上下文门面（互操作缝的 Service Provider 侧的适配层）。
 *
 * 作用：把 dsh 形状的插件（`export name / inject / apply(ctx)`）接到本项目内核上，
 * 而**不打开** `ServiceMap`（ctx key 仍是封闭联合）。做法是给插件一个受控门面：
 * 只有能力绑定表判定为支持的能力才会出现在门面上，其余一律不存在——插件拿不到
 * 未支持的能力面，也就不会出现「装上了但行为不确定」。
 *
 * 边界（有意为之）：
 * - 插件仍在进程内执行，本门面是**兼容性**适配，不是安全沙箱。
 * - 支持面见 `capability-binding.ts`（当前为 `tools`），改那里一处即改全局面。
 */

/** dsh 形状的工具定义（`output` 仅用于模型侧渲染，本项目忽略）。 */
export interface CompatToolDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  output?: unknown;
  /**
   * 执行效果声明：只读工具（如设备/实体查询）声明 `read`——默认档下不进审批；
   * `write`（改设备状态、落盘）与 `execute`（跑任意命令/代码）进默认档审批。
   * 不声明按 `execute` 处理（未知效果按执行策略做人审，与 MCP 工具同口径）。
   */
  access?: "read" | "write" | "execute";
  execute?: (args: unknown, exec: unknown) => unknown | Promise<unknown>;
}

/** 插件贡献的提示段（追加进 system prompt——插件的「行为/工作模式」就是这么给的）。 */
export interface CompatPromptFragment {
  id?: string;
  text: string;
}

/** 插件自带的 HTTP 路由（挂在 `/api/plugins/<id>/…`）。 */
export interface CompatRouteSpec {
  method?: "GET" | "POST";
  /** 插件内路径（不含插件前缀），如 `panel` 或 `data/list`。 */
  path: string;
  /** 默认false需本机接入；public仅用于不读取实例私有数据的页面或资源。 */
  public?: boolean;
  handler: (request: {
    method: string;
    path: string;
    query: Record<string, string>;
    body: unknown;
    headers: Record<string, string | undefined>;
    /** 客户端断连时触发中止，供长连接/流式响应及时释放底层资源。 */
    signal?: AbortSignal | undefined;
    /**
     * 已验证LocalActor的稳定实例；公共路由没有此上下文时为undefined。
     * ctx.storage需要显式实例，内核不代选默认值。
     */
    instanceId?: string | undefined;
  }) => unknown | Promise<unknown>;
}

/** 插件贡献的 UI 面板入口（按 `slot` 出现在侧栏 / 对话 / 画布 / 设置页四处之一）。 */
export interface CompatUiEntry {
  id: string;
  title: string;
  slot?: PluginUiSlot;
  url: string;
  /** 入口图标（相对插件根的资源路径，如 `assets/icon.svg`）；缺省用宿主通用图标。 */
  icon?: string | null;
  /** 面板有自己的配置视图（宿主标题栏「配置」按钮，postMessage 通知切换）。 */
  configurable?: boolean;
}

/** UI 入口注册面（`ctx.ui` 与别名 `ctx.uiPanels` 共用）。 */
export interface CompatUiMembers {
  register(entry: CompatUiEntry): () => void;
}

export interface CompatContext {
  readonly tools: {
    register(definition: CompatToolDefinition): () => void;
    get(name: string): ToolDefinition | undefined;
    list(): ToolDefinition[];
  };
  /** 提示段贡献（能力名 `systemPrompt`）。 */
  readonly promptFragments: {
    register(fragment: CompatPromptFragment): () => void;
  };
  /** 路由贡献（能力名 `routes`）。 */
  readonly routes: {
    register(spec: CompatRouteSpec): () => void;
  };
  /** UI 入口贡献（能力名 `ui`；清单里声明亦可）。 */
  readonly ui: CompatUiMembers;
  /**
   * `ui` 的生态别名：部分上游插件写 `ctx.uiPanels.register(...)`，
   * 门禁已归一为 `ui` 能力（见 `bundle-manifest.ts` 的别名表），运行期必须同面可用。
   */
  readonly uiPanels: CompatUiMembers;
  /**
   * 存储贡献（能力名storage）：按实例隔离，值在本机明文持久保存，HTTP不回显。
   *
   * 实例由宿主显式传入：路由handler从request.instanceId取，
   * 工具从执行上下文（`exec.instanceId`）取。加载期没有该上下文，故不设默认值——
   * 缺实例时内核直接报错，不静默选择默认归属。
   */
  readonly storage: {
    get(instanceId: string, key: string): Promise<string | null>;
    set(instanceId: string, key: string, value: string): Promise<void>;
    remove(instanceId: string, key: string): Promise<boolean>;
    keys(instanceId: string): Promise<string[]>;
  };
  effect(fn: () => undefined | ResourceDisposer): void;
  on(
    event: string,
    listener: (payload: unknown, next?: unknown) => unknown,
  ): () => void;
  inject(capabilities: readonly string[], fn: () => void): void;
  readonly logger: {
    debug(message: unknown, ...rest: unknown[]): void;
    info(message: unknown, ...rest: unknown[]): void;
    warn(message: unknown, ...rest: unknown[]): void;
    error(message: unknown, ...rest: unknown[]): void;
  };
}

export type CompatLoadFailure =
  | "not_a_plugin"
  | "capability_unsupported"
  | "event_unsupported"
  | "tool_invalid"
  | "command_unsupported"
  | "command_invalid"
  | "apply_failed";

export class CompatLoadError extends Error {
  constructor(
    message: string,
    readonly reason: CompatLoadFailure,
  ) {
    super(message);
    this.name = "CompatLoadError";
  }
}

export interface CompatHostDeps {
  tools: ToolRegistry;
  /**
   * 订阅我方 agent-run 事件（kernel 的 `ctx.on`）。
   *
   * 监听器按内核原形状传给您；`tool-pre-execute` 额外支持两套上游返回值：
   * - dsh：`{ kind: "deny", reason }`（本适配层翻译成内核的 deny 载荷）；
   * - Pi：`{ block: true, reason }`（同理，由 `pi-compat-adapter.ts` 使用）。
   */
  subscribe: (
    event: string,
    listener: (payload: unknown, next?: unknown) => unknown,
  ) => () => void;
  /** 提示段 sink（返回注销函数）。 */
  promptFragments: (fragment: CompatPromptFragment) => () => void;
  /** 路由 sink（返回注销函数）。 */
  routes: (spec: CompatRouteSpec) => () => void;
  /** UI 入口 sink（返回注销函数）。 */
  ui: (entry: CompatUiEntry) => () => void;
  /**
   * 存储sink绑定插件id；实例由宿主调用上下文显式持有。
   * 与其它 sink 不同，这里返回的是**数据通道**而不是注销函数——存储归插件生命周期管，
   * 由 registry 在卸载时 purge。
   */
  storage: {
    get(instanceId: string, key: string): Promise<string | null>;
    set(instanceId: string, key: string, value: string): Promise<void>;
    remove(instanceId: string, key: string): Promise<boolean>;
    keys(instanceId: string): Promise<string[]>;
  };
  /** 插件标识，用于日志前缀与错误信息。 */
  label: string;
  /** 斜杠命令贡献（Pi 扩展 `registerCommand` 用；dsh 形状插件不消费）。 */
  commands?: (command: CompatCommandContribution) => () => void;
}

export interface CompatLoadResult {
  pluginName: string;
  /** 本插件注册的工具名（卸载与展示用）。 */
  toolNames: string[];
  dispose(): Promise<void>;
}

/**
 * 插件贡献的斜杠命令（提示词命令；与 `commands/*.md` 同一产物）。
 *
 * Pi 扩展还可带真实代码处理器（`handler`）：声明加载期登记，`/name 参数`
 * 触发时由宿主调用 `executePluginCommand` 执行，卸载即注销。
 */
export interface CompatCommandContribution {
  name: string;
  description: string;
  prompt: string;
  execute?: PluginCommandHandler;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

interface ToolDecisionLike {
  kind?: string;
  reason?: string;
  block?: boolean;
}

function asToolDecision(value: unknown): ToolDecisionLike | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  if (typeof record.kind === "string") return record as ToolDecisionLike;
  if (typeof record.block === "boolean") return record as ToolDecisionLike;
  return undefined;
}

/**
 * 上游工具前置决策 → 内核 `tool-pre-execute` 载荷。
 *
 * dsh 是 `{ kind: "allow" | "deny" | "cancel" | "ask" }`，Pi 是 `{ block, reason }`；
 * 两者都在这一个缝里翻译，下游监听器只看见内核的 `decision/denyReason`。
 */
function toolDenialOf(
  value: ToolDecisionLike,
): { deny: true; reason: string } | undefined {
  if (value.kind === "deny" || value.kind === "cancel") {
    return {
      deny: true,
      reason:
        value.reason ??
        (value.kind === "cancel"
          ? "插件取消了该工具调用。"
          : "插件拒绝该工具调用。"),
    };
  }
  if (value.block === true) {
    return { deny: true, reason: value.reason ?? "插件拒绝该工具调用。" };
  }
  return undefined;
}

function decisionFromPayload(payload: unknown): ToolDecisionLike {
  const record = asRecord(payload);
  if (record?.decision === "deny") {
    return {
      kind: "deny",
      reason: typeof record.denyReason === "string" ? record.denyReason : "",
    };
  }
  return { kind: "allow" };
}

/**
 * 把 `tool-pre-execute` 监听器包成上游可读形状：
 * 插件拿到 dsh `ToolExecution` 投影（`{ callId, name, arguments }`），`next()` 返回决策；
 * 返回值按 dsh/Pi 两种决策翻译。监听器若直接返回内核载荷则原样透传（本项目插件用法）。
 */
function adaptToolPreListener(
  listener: (payload: unknown, next?: unknown) => unknown,
): (payload: unknown, next: unknown) => Promise<unknown> {
  return async (payload, next) => {
    const record = asRecord(payload);
    // 已有监听器（如权限裁决）已拒绝：不再交给插件，避免返回 allow 覆盖已有拒绝。
    if (record?.decision === "deny") {
      return payload;
    }
    if (!record || typeof record.toolName !== "string") {
      return listener(payload, next);
    }
    const kernelNext =
      typeof next === "function"
        ? (next as (updated: unknown) => Promise<unknown>)
        : undefined;
    let chained = false;
    let downstream: unknown;
    const pluginNext = async () => {
      chained = true;
      downstream = kernelNext ? await kernelNext(payload) : payload;
      return decisionFromPayload(downstream);
    };
    const result = await listener(
      {
        callId: record.runId,
        name: record.toolName,
        arguments: record.args,
        signal: undefined,
      },
      pluginNext,
    );
    const decision = asToolDecision(result);
    if (decision) {
      const denial = toolDenialOf(decision);
      if (denial) {
        return {
          ...record,
          decision: "deny",
          denyReason: denial.reason,
        };
      }
      // 允许/要求审批：继续走下游链（审批由权限监听器独立裁决）。
      if (chained) return downstream;
      await pluginNext();
      return downstream;
    }
    // 监听器直接返回内核载荷（本仓插件写法）：原样透传。
    if (
      asRecord(result) &&
      typeof (result as Record<string, unknown>).decision === "string"
    ) {
      return result;
    }
    return chained ? downstream : payload;
  };
}

/** 提取 dsh ContentBlock 数组里的文本（只认 text 块，其余忽略）。 */
function extractText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map((block) => {
      const record = asRecord(block);
      return record && record.type === "text" && typeof record.text === "string"
        ? record.text
        : "";
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * dsh 工具结果 → 本项目工具返回值。
 * dsh 用 `{ content: ContentBlock[], structuredContent?, isError? }`；本项目直接把值交给
 * LangChain，故优先取 `structuredContent`，否则取文本；`isError` 转为抛错（让运行时标记失败）。
 */
export function normalizeToolResult(value: unknown): unknown {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.content)) {
    return value;
  }
  const text = extractText(record.content);
  if (record.isError === true) {
    throw new Error(text || "插件工具执行失败。");
  }
  if (record.structuredContent !== undefined) {
    return record.structuredContent;
  }
  return text;
}

/** 本项目执行上下文 → dsh 形状的 `ToolExecution`（插件可能读 `signal` / `callId`）。 */
function buildExecutionShim(
  execCtx: ToolExecutionContext,
): Record<string, unknown> {
  const instanceId = execCtx.actor?.instanceId ?? execCtx.instanceId;
  if (
    execCtx.actor &&
    execCtx.instanceId &&
    execCtx.actor.instanceId !== execCtx.instanceId
  ) {
    throw new Error("插件工具的调用者与执行作用域不属于同一本地实例。");
  }
  return {
    signal: execCtx.signal,
    callId: execCtx.runId,
    runId: execCtx.runId,
    instanceId,
  };
}

function normalizeToolDefinition(raw: unknown, label: string): ToolDefinition {
  const record = asRecord(raw);
  if (!record) {
    throw new CompatLoadError(
      `${label}：ctx.tools.register 的入参不是对象。`,
      "tool_invalid",
    );
  }
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!name) {
    throw new CompatLoadError(`${label}：工具定义缺少 name。`, "tool_invalid");
  }
  if (typeof record.execute !== "function") {
    throw new CompatLoadError(
      `${label}：工具 ${name} 缺少 execute 函数。`,
      "tool_invalid",
    );
  }
  const declaredAccess = record.access;
  if (
    declaredAccess !== undefined &&
    declaredAccess !== "read" &&
    declaredAccess !== "write" &&
    declaredAccess !== "execute"
  ) {
    throw new CompatLoadError(
      `${label}：工具 ${name} 的 access 只能是 read / write / execute（收到 ${String(declaredAccess)}）。`,
      "tool_invalid",
    );
  }
  const parameters = asRecord(record.parameters) ?? {
    type: "object",
    properties: {},
  };
  const description =
    typeof record.description === "string" && record.description
      ? record.description
      : name;

  const pluginExecute = record.execute as (
    args: unknown,
    exec: unknown,
  ) => unknown | Promise<unknown>;

  return {
    name,
    description,
    scope: "shared",
    exposure: "deferred",
    // 执行效果由插件属主声明：`read` 进只读角色且默认档不审批；`write`/`execute` 与
    // 未声明（未知效果）都按执行策略做人审——后者不能进 explore/review。
    access: declaredAccess ?? "execute",
    parameters,
    execute: async (args, execCtx) =>
      normalizeToolResult(
        await pluginExecute(args, buildExecutionShim(execCtx)),
      ),
  };
}

/**
 * 加载一个插件模块命名空间：校验能力/事件面后调用其 `apply(ctx)`。
 *
 * 能力面在**运行时二次校验**（门禁已静态校验过）：静态扫描可能漏判，
 * 这里是最后一道，拒绝比静默运行更安全。
 */
export async function loadCompatPlugin(
  moduleExports: unknown,
  deps: CompatHostDeps,
): Promise<CompatLoadResult> {
  const namespace = asRecord(moduleExports);
  const apply = namespace?.apply;
  if (typeof apply !== "function") {
    throw new CompatLoadError(
      `${deps.label}：插件模块未导出 apply 函数。`,
      "not_a_plugin",
    );
  }

  const pluginName =
    typeof namespace?.name === "string" && namespace.name
      ? namespace.name
      : deps.label;

  const declaredInject = Array.isArray(namespace?.inject)
    ? namespace.inject.filter(
        (item): item is string => typeof item === "string",
      )
    : [];
  const { unsupported, unknown } = partitionCapabilities(declaredInject);
  if (unsupported.length > 0 || unknown.length > 0) {
    throw new CompatLoadError(
      `${deps.label}：插件声明了未支持的能力（${[...unsupported, ...unknown].join("、")}）。`,
      "capability_unsupported",
    );
  }

  const toolDisposers: Array<() => void> = [];
  const effectDisposers: ResourceDisposer[] = [];
  const contributionDisposers: Array<() => void> = [];
  const toolNames: string[] = [];
  /** 卸载后置真：插件继续持有 ctx 引用时的迟到注册一律拒绝，不进内核。 */
  let disposed = false;
  const ensureActive = (action: string) => {
    if (disposed) {
      throw new Error(`[plugin:${deps.label}] 插件已卸载，不能再${action}。`);
    }
  };

  const uiMembers: CompatUiMembers = {
    register(entry) {
      ensureActive("登记界面入口");
      const title = typeof entry?.title === "string" ? entry.title.trim() : "";
      const url = typeof entry?.url === "string" ? entry.url.trim() : "";
      if (!title || !url) {
        throw new CompatLoadError(
          `${deps.label}：ctx.ui.register 需要 title 与 url。`,
          "tool_invalid",
        );
      }
      const dispose = deps.ui({ ...entry, title, url });
      contributionDisposers.push(dispose);
      return dispose;
    },
  };

  const context: CompatContext = {
    tools: {
      register(definition) {
        ensureActive("注册工具");
        const normalized = normalizeToolDefinition(definition, deps.label);
        const dispose = deps.tools.register(normalized);
        toolDisposers.push(dispose);
        toolNames.push(normalized.name);
        return dispose;
      },
      get(name) {
        return deps.tools.get(name);
      },
      list() {
        return deps.tools.list();
      },
    },
    promptFragments: {
      register(fragment) {
        ensureActive("登记提示段");
        const text = typeof fragment?.text === "string" ? fragment.text : "";
        if (!text.trim()) {
          throw new CompatLoadError(
            `${deps.label}：ctx.promptFragments.register 需要非空 text。`,
            "tool_invalid",
          );
        }
        const dispose = deps.promptFragments({ ...fragment, text });
        contributionDisposers.push(dispose);
        return dispose;
      },
    },
    routes: {
      register(spec) {
        ensureActive("登记路由");
        const routePath =
          typeof spec?.path === "string" ? spec.path.trim() : "";
        if (!routePath || typeof spec?.handler !== "function") {
          throw new CompatLoadError(
            `${deps.label}：ctx.routes.register 需要 path 与 handler。`,
            "tool_invalid",
          );
        }
        const dispose = deps.routes({ ...spec, path: routePath });
        contributionDisposers.push(dispose);
        return dispose;
      },
    },
    ui: uiMembers,
    // 门禁把 ctx.uiPanels 归一为 ui 能力，装载期必须同面可用。
    uiPanels: uiMembers,
    storage: {
      get: (instanceId, key) => deps.storage.get(instanceId, key),
      set: (instanceId, key, value) => deps.storage.set(instanceId, key, value),
      remove: (instanceId, key) => deps.storage.remove(instanceId, key),
      keys: (instanceId) => deps.storage.keys(instanceId),
    },
    // 副作用由本适配层自己调用并登记：不能同时委托给 kernel 的 effect，
    // 否则 fn 会被执行两次（kernel 的 effect 也会调用它）。
    effect(fn) {
      ensureActive("登记副作用");
      const dispose = fn();
      if (typeof dispose === "function") {
        effectDisposers.push(dispose);
      }
    },
    on(event, listener) {
      ensureActive("订阅事件");
      const bridged = EVENT_ALIASES[event];
      if (!bridged) {
        throw new CompatLoadError(
          `${deps.label}：订阅了本内核不派发的事件 ${event}。`,
          "event_unsupported",
        );
      }
      // 工具前置拦截允许插件返回拒绝决策（dsh/Pi 两种形状），其余事件原样透传。
      const dispose = deps.subscribe(
        bridged,
        bridged === "tool-pre-execute"
          ? adaptToolPreListener(listener)
          : listener,
      );
      // 卸载时退订：监听器留在总线里，会让已停用的插件继续拦截后续 run。
      contributionDisposers.push(dispose);
      return dispose;
    },
    inject(capabilities, fn) {
      const { unsupported: missing, unknown: unknownCaps } =
        partitionCapabilities(capabilities);
      if (missing.length > 0 || unknownCaps.length > 0) {
        throw new CompatLoadError(
          `${deps.label}：ctx.inject 请求了未支持的能力（${[...missing, ...unknownCaps].join("、")}）。`,
          "capability_unsupported",
        );
      }
      fn();
    },
    logger: {
      debug: (message, ...rest) =>
        console.debug(`[plugin:${deps.label}]`, message, ...rest),
      info: (message, ...rest) =>
        console.log(`[plugin:${deps.label}]`, message, ...rest),
      warn: (message, ...rest) =>
        console.warn(`[plugin:${deps.label}]`, message, ...rest),
      error: (message, ...rest) =>
        console.error(`[plugin:${deps.label}]`, message, ...rest),
    },
  };

  // 保留组间注销次序；失败时真实资源仍可重试，不把异步close丢到后台。
  const disposeStack: ResourceDisposer[] = [];
  const drain = createResourceDisposer(disposeStack);
  let prepared = false;
  const rollback = (): Promise<void> => {
    disposed = true;
    if (!prepared) {
      prepared = true;
      disposeStack.push(
        ...contributionDisposers,
        ...effectDisposers,
        ...toolDisposers,
      );
    }
    return drain();
  };

  try {
    await (apply as (ctx: CompatContext) => unknown)(context);
  } catch (error) {
    // 装载失败必须整体回滚：否则实例只装了一半，注册表里留下孤儿工具，
    // 而插件又不在「已安装」列表里，无人能卸载它。
    await rollback();
    toolNames.length = 0;
    if (error instanceof CompatLoadError) throw error;
    throw new CompatLoadError(
      `${deps.label}：apply 执行失败：${error instanceof Error ? error.message : String(error)}`,
      "apply_failed",
    );
  }

  return {
    pluginName,
    toolNames,
    dispose: rollback,
  };
}
