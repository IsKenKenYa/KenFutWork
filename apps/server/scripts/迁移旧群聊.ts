// 指定开发库 KENFUTWORK_DATABASE_URL 后，在仓库根目录执行：
// pnpm --filter @kenfutwork/server exec tsx scripts/迁移旧群聊.ts
import { buildInitialGroupChatState } from "../src/features/local-agents/group-chat-service.js";
import { createPostgresPersistence } from "../src/features/persistence/providers/postgres.js";

const databaseUrl = process.env.KENFUTWORK_DATABASE_URL?.trim();
if (!databaseUrl) throw new Error("请用 KENFUTWORK_DATABASE_URL 指定开发库。");
const database = createPostgresPersistence({ databaseUrl });
try {
  const count = await database.transaction(async (tx) => {
    const instance = await tx.queryOne<{ id: string }>(
      "select id from public.local_instances where singleton",
    );
    if (!instance) throw new Error("开发库尚未初始化本地实例。");
    const sql = tx.forInstance(instance.id);
    // 旧版建群只保存标题和空快照。严格匹配该格式，保留其他版本的会话内容。
    const groups = await sql.query<{
      id: string;
      project_id: string;
      root_directory: string;
      title: string;
    }>(
      `select id, project_id, root_directory, state->>'title' as title
         from public.code_ui_sessions
        where instance_id = :instance and conversation_kind = 'group'
          and id = root_session_id and parent_session_id is null
          and deleted_at is null and active_run_id is null
          and root_directory is not null and jsonb_typeof(state->'title') = 'string'
          and state = jsonb_build_object('title', state->'title', 'snapshots', '[]'::jsonb)
        order by id for update`,
    );
    for (const group of groups) {
      const state = buildInitialGroupChatState({
        sessionId: group.id,
        workspacePath: group.root_directory,
        projectId: group.project_id,
        title: group.title,
      });
      await sql.execute(
        `update public.code_ui_sessions set state = $2::jsonb, revision = revision + 1
         where instance_id = :instance and id = $1`,
        [group.id, JSON.stringify(state)],
      );
    }
    return groups.length;
  });
  console.log(`已迁移 ${count} 个群聊`);
} finally {
  await database.close();
}
