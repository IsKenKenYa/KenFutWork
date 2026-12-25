import { registerWorkbenchBootstrapRoutes } from "../../http/workbench-bootstrap.js";
import type { PluginDefinition } from "../../kernel/types.js";

/**
 * 工作台首屏聚合启动插件：注册 `GET /api/workbench/bootstrap`，
 * 优先直接并行读取进程内核心领域服务，避免 8 路嵌套 `app.inject` 与重复鉴权。
 */
export function createWorkbenchBootstrapPlugin(): PluginDefinition {
  return {
    name: "workbench-bootstrap",
    inject: ["localAccess"],
    apply() {},
    mounted(ctx) {
      const localInstance = ctx.tryGet("localInstance");
      const settings = ctx.tryGet("settings");
      const plugins = ctx.tryGet("plugins");
      const codeUi = ctx.tryGet("codeUi");
      const voice = ctx.tryGet("voice");
      void registerWorkbenchBootstrapRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        direct: {
          ...(localInstance ? { localInstance } : {}),
          ...(settings ? { settings } : {}),
          ...(plugins ? { plugins } : {}),
          ...(codeUi ? { codeUi } : {}),
          ...(voice ? { voice } : {}),
        },
      });
    },
  };
}
