/**
 * 多数据库插件（市场 bundle 壳，DEC-27）。
 *
 * 真实驱动、连接池、AST 权限防火墙与 AI 工具位于宿主内核（`apps/server/src/features/database/`）。
 * 本 bundle 负责安装开关与侧边栏「数据库」入口；宿主前端对 `database-sidebar` 以原生
 * React 工作台挂载并支持三态自由切换（弹窗可全屏 ↔ 右侧画布位 ↔ 占满整个右侧主区）。
 */

export const name = "kenfutwork-database";

export const inject = ["ui"];

export function apply(ctx) {
  ctx.ui.register({
    id: "database-sidebar",
    title: "数据库",
    slot: "sidebar",
    url: "assets/panel.html",
  });
}
