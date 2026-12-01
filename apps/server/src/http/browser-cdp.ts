import type { FastifyInstance, RouteHandlerMethod } from "fastify";

/**
 * 浏览器 CDP 调试浏览器探测与标签附着路由注册。
 *
 * 契约校验与业务逻辑由 `features/browser/plugin.ts` 提供，路由注册集中在本文件
 * 以便 OpenAPI 门禁对账源码端点。
 */
export function registerBrowserCdpAttachRoutes(
  app: FastifyInstance,
  handlers: {
    getTargets: RouteHandlerMethod;
    attachTarget: RouteHandlerMethod;
  },
): void {
  app.get("/api/browser/cdp/targets", handlers.getTargets);
  app.post("/api/browser/cdp/attach", handlers.attachTarget);
}
