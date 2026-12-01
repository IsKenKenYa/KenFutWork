import type { PermissionTier } from "@kenfutwork/shared";
import { registerPermissionRoutes } from "../../http/permissions.js";
import type { KernelEvents, PluginDefinition } from "../../kernel/types.js";
import type { ApprovalReviewer } from "./approval-types.js";
import { createPermissionAuditStore } from "./audit-store.js";
import {
  commandArgument,
  createPermissionService,
  type PermissionService,
} from "./permission-service.js";
import type { PermissionSettings } from "./tier-store.js";
import { createPermissionSettingsStore } from "./tier-store.js";

/**
 * permissions 插件（DEC-4，P6）：
 * - `permissions` ctx key：三档策略 + 审批记忆；
 * - 订阅 tool-pre-execute 事件做拦截（deny 等 审批），这是策略缝的消费点；
 * - Kernel 工具在 `tool-pre-execute` 中按 payload 路径处理：有 `permissionInvocation` 时调用
 *   `service.admit`，否则按工具名与属主声明的效果调用 `service.evaluate`。
 * - DeepAgents 原生工具不经过此事件，由 agent-runs 的工具权限检查控制。
 */
/**
 * 这次调用实际生效的档位：自动化任务（目标/循环）用 `automationTier`，其余用 `tier`。
 *
 * 审查开关与「要不要审」都按这个档位判：自动化任务选了「自动审查」而常规档不是时，
 * 仍要请求审查模型；反过来常规档是自动审查也不该替自动化任务决定。
 */
export function invocationTier(
  settings: PermissionSettings,
  goalId: string | undefined,
): PermissionTier {
  return goalId ? settings.automationTier : settings.tier;
}

/**
 * AI 安全防护的「审批模型审查」是否开启。
 *
 * 两种启用方式：
 * - 权限档「自动审查」：这是该档位的本体能力，选档即生效（不需要再打开安全防护开关）；
 * - 安全防护里的 `approvalReview`：旧的按属主声明审查高风险调用的开关，默认关闭。
 * 旧数据里字段缺席时 `permissionPolicySchema` 的缺省值补成 `false`，行为与「未开启」一致。
 */
export function approvalReviewEnabled(
  settings: PermissionSettings,
  tier: PermissionTier,
): boolean {
  return (
    tier === "auto-review" || settings.policy.aiSafety.approvalReview === true
  );
}

/**
 * 这次调用要不要交给审批模型审（用户口径的「命令执行前审查」三档）。
 *
 * - `off`：一律不审，审批交给人工；
 * - `strict`：**每条**命令都审（含只读命令）；
 * - `auto`：只有命令前缀命中用户的高危字典时才审——其余命令照常走档位，
 *   不额外消耗一次模型调用。
 *
 * 与 `aiSafety.approvalReview` 的关系：命令审查是三档里的「要不要审」，
 * 而 `approvalReview` 是这条审阅链路的总开关。两者都开才真的会请求模型；
 * 命令审查为 `off` 时即便总开关开着也跳过（用户明确说了不审）。
 *
 * 例外是「自动审查」档：该档位的定义就是所有进入人审的调用先由模型审一遍，
 * 因此跳过旧的前缀字典与命令审查三档（用户选档就是表达了要审）。
 */
export function shouldReviewInvocation(
  settings: PermissionSettings,
  tier: PermissionTier,
  command: string | null | undefined,
): boolean {
  if (tier === "auto-review") return true;
  const mode = settings.policy.commandReview ?? "auto";
  if (mode === "off") return false;
  if (mode === "strict") return true;
  const patterns = settings.policy.commandReviewPatterns ?? [];
  if (!command) {
    // 没有命令参数的调用（读写文件之外的工具）不在「命令审查」范围内：
    // 它们由 `aiSafety.approvalReview` 的属主声明（reviewKind）决定。
    return true;
  }
  return patterns.some((prefix) => prefix && command.startsWith(prefix));
}

export function createPermissionsPlugin(_deps: {
  events?: KernelEvents;
}): PluginDefinition {
  return {
    name: "permissions",
    inject: ["localAccess", "persistence", "approvalReview"],
    apply(ctx) {
      /**
       * AI 安全防护（模型行为智能审查 + AI 智能审批）的裁决点。
       *
       * 开关打开时交给审批模型（`approvalReview`）：常规且有界的自动放行，可疑的
       * 交回人工。关掉后一律返回 `manual`——不经模型，人自己看。
       * 「命令执行前审查」为 `off` 时不请求模型（用户明确说了不审）。
       */
      const reviewIfEnabled: ApprovalReviewer = (input, signal) => {
        const settings = service.getSettings();
        // 自动化任务按 `automationTier` 判，交互式任务按 `tier` 判。
        const tier = invocationTier(settings, input.goalId);
        if (!approvalReviewEnabled(settings, tier)) {
          return Promise.resolve("manual");
        }
        if (
          !shouldReviewInvocation(settings, tier, commandArgument(input.args))
        ) {
          return Promise.resolve("manual");
        }
        // 自动审查档把档位事实传给审查服务：未配独立审查模型时回退当前会话模型。
        return ctx
          .get("approvalReview")
          .review(
            tier === "auto-review" ? { ...input, autoReviewTier: true } : input,
            signal,
          );
      };
      // 先声明再赋值：上面的闭包要读 `service` 自己的设置（惰性调用，赋值已完成）。
      let service: PermissionService;
      service = createPermissionService({ review: reviewIfEnabled });
      ctx.register("permissions", () => service);

      // Code 在此等待真实人审；所有 waterfall 消费方放行后才由 kernel claim。
      ctx.on("tool-pre-execute", async (payload, next) => {
        if (payload.decision === "deny") return next(payload);
        // 工具策略（禁用清单 / 三态「拒绝」/ 路径与命令规则）先于一切：
        // 命中禁用或「拒绝」即硬拒绝，不给审批机会；命中「允许」直接放行。
        const policy = service.checkToolPolicy(payload.toolName, payload.args);
        if (policy?.blocked) {
          return next({
            ...payload,
            decision: "deny",
            denyReason: policy.reason,
          });
        }
        if (policy?.decision === "allow") {
          return next({ ...payload, decision: "allow" });
        }
        // 「询问」落在这里：继续走审批链路，让人来点（策略本身不替人做决定）。
        const decision = payload.permissionInvocation
          ? await service.admit(payload.permissionInvocation)
          : service.evaluate({
              toolName: payload.toolName,
              scenario: payload.goalId ? "automation" : "interactive",
              ...(payload.threadId ? { threadId: payload.threadId } : {}),
              // 属主声明的效果随事件带来：插件写工具靠它进默认档审批（名表不认识它们）。
              ...(payload.access ? { access: payload.access } : {}),
              // 路径/命令规则要按这次实际操作的路径与命令判。
              args: payload.args,
            });
        return next({
          ...payload,
          ...(decision.decision === "deny"
            ? { decision: "deny", denyReason: decision.reason }
            : {}),
        });
      });
    },
    mounted(ctx) {
      const service = ctx.get("permissions");
      const tierStore = createPermissionSettingsStore(ctx.get("persistence"));
      const auditStore = createPermissionAuditStore(ctx.get("persistence"));
      // 审计流水接在 service 的判定旁路：只记结论与命中的规则，不记工具参数。
      service.setAuditSink((record) => {
        void auditStore.record(record).catch(() => {
          // 流水写失败不影响判定；这里只吞掉，避免未处理的 rejection 打断进程
        });
      });
      void tierStore
        .load()
        .then((settings) => {
          service.applySettings(settings);
          console.log(
            `[permissions] 已读回持久化权限设置：常规=${settings.tier} 自动化=${settings.automationTier}` +
              ` 自定义规则=${settings.rules.allow.length}+${settings.rules.deny.length}` +
              ` 浏览器控制=${settings.browserControlEnabled ? "on" : "off"}`,
          );
        })
        .catch((error: unknown) => {
          console.warn(
            "[permissions] 权限设置读回失败（使用默认 default）：",
            error instanceof Error ? error.message : String(error),
          );
        });
      void registerPermissionRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        permissions: service,
        tierStore,
        auditStore,
      });
    },
  };
}
