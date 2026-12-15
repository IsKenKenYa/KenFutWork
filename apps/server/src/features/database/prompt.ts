import type { PromptSectionDefinition } from "../../kernel/types.js";
import { isDatabaseBundleLoaded, type PluginsUiLister } from "./service.js";
import type { DatabaseService } from "./types.js";

/**
 * 数据库插件系统提示段：
 * - 仅在数据库插件已安装启用且存在至少一个对 AI 可见的连接时注入；
 * - 告知模型操作纪律：先查 Schema、只读走 db_query、变更走 db_execute 并优先 dryRun 预览、严禁发送裸事务与 KEYS *。
 */
export function createDatabasePromptSection(deps: {
  database: DatabaseService;
  tryGetPlugins: () => PluginsUiLister | undefined;
}): PromptSectionDefinition {
  return {
    name: "database.capabilities",
    order: 180,
    scope: "always",
    async resolve(ctx) {
      if (!isDatabaseBundleLoaded(deps.tryGetPlugins())) return null;
      const instanceId = ctx.instanceId;
      if (!instanceId) return null;
      const connections = (
        await deps.database.listConnections(instanceId)
      ).filter((c) => c.policy.aiVisible);
      if (connections.length === 0) return null;

      const lines = connections.slice(0, 12).map((c) => {
        const envLabel =
          c.environment === "production"
            ? "生产"
            : c.environment === "staging"
              ? "预发"
              : c.environment === "testing"
                ? "测试"
                : "开发";
        return `- ${c.name}（id=${c.id}，类型=${c.engine}，环境=${envLabel}，策略档=${c.policy.preset}）`;
      });

      return [
        "## 数据库插件（受控直连能力）",
        "当前实例已授权以下数据库连接供你按需查询或受控操作（严禁向用户索要或尝试读取连接密码）：",
        ...lines,
        "操作纪律：",
        "1. 写 SQL 前先用 `db_inspect_schema` 核实真实表名、列名与方言（如达梦 DM8 / Oracle / 人大金仓兼容模式）；",
        "2. 只读查询一律用 `db_query`（禁止 `SELECT *` 无限制拉全表，Redis 禁止 `KEYS *`，请用 `SCAN`）；",
        "3. 修改/删除/结构变更一律用 `db_execute`；对 `UPDATE`/`DELETE` 必须带精确 `WHERE` 条件，高风险变更建议先 `dryRun: true` 试跑预览影响行数；禁止裸发 `BEGIN/COMMIT/ROLLBACK`。",
      ].join("\n");
    },
  };
}
