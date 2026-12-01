import { registerSessionQueryRoutes } from "../../http/session-query.js";
import type { PluginDefinition } from "../../kernel/types.js";
import {
  createSessionQueryRepository,
  createSessionQueryService,
} from "./service.js";
import type { SessionQueryService } from "./types.js";

/**
 * 跨会话全文搜索与对话导出插件：
 * 仅在当前本地实例作用域内查询 `agent_session_events` 与关联会话标题。
 */
export function createSessionQueryPlugin(): PluginDefinition {
  let sessionQuery: SessionQueryService | undefined;
  return {
    name: "session-query",
    inject: ["localAccess", "persistence"],
    apply(ctx) {
      sessionQuery = createSessionQueryService({
        repository: createSessionQueryRepository(ctx.get("persistence")),
      });
    },
    mounted(ctx) {
      if (!sessionQuery) return;
      void registerSessionQueryRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        sessionQuery,
      });
    },
  };
}
