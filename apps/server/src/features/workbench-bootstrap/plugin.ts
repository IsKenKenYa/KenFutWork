import { registerWorkbenchBootstrapRoutes } from "../../http/workbench-bootstrap.js";
import type { PluginDefinition } from "../../kernel/types.js";

/**
 * 工作台首屏聚合启动插件：注册 `GET /api/workbench/bootstrap`，
 * 将冷启动并发只读元数据请求合并为单次服务端进程内并行汇聚。
 */
export function createWorkbenchBootstrapPlugin(): PluginDefinition {
  return {
    name: "workbench-bootstrap",
    inject: ["localAccess"],
    apply() {},
    mounted(ctx) {
      void registerWorkbenchBootstrapRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
      });
    },
  };
}
