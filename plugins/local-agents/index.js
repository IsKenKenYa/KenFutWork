/**
 * 智能体团队插件（市场自带 bundle 入口）。
 *
 * 真实本机 CLI 驱动、Run 级回环 MCP 工具桥与群聊服务由宿主内核提供
 * （`apps/server/src/agent/harness/` 与 `apps/server/src/features/local-agents/`）。
 * 本 bundle 承担插件市场安装开关、侧边栏「智能体团队」配置面板入口与界面门控。
 */

export const name = "kenfutwork-local-agents";

export const inject = ["ui"];

export function apply(ctx) {
  ctx.ui.register({
    id: "local-agents",
    title: "智能体团队",
    slot: "sidebar",
    url: "assets/panel.html",
  });
}
