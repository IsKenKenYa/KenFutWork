// 停止应用并备份开发库。指定 KENFUTWORK_DATABASE_URL，最后一个参数为旧版默认执行引擎。
// pnpm --filter @kenfutwork/server exec tsx scripts/迁移旧会话引擎.ts first-party
import { createPostgresPersistence } from "../src/features/persistence/providers/postgres.js";

type Target = { harnessId?: string };
type InheritedTurn = {
  source: { taskId: string; runId?: string };
  canonical?: Target;
};
type Session = {
  id: string;
  agent_ref: string | null;
  inputs: (Target & { runId: string })[] | null;
  goal_model: Target | null;
  goal_run: string | null;
  history: InheritedTurn[] | null;
};

const databaseUrl = process.env.KENFUTWORK_DATABASE_URL?.trim();
if (!databaseUrl) throw new Error("请用 KENFUTWORK_DATABASE_URL 指定开发库。");
const previousDefault = process.argv[2]?.trim();
if (!previousDefault) throw new Error("请指定旧版默认执行引擎。");
const database = createPostgresPersistence({ databaseUrl });
try {
  const count = await database.transaction(async (tx) => {
    const instance = await tx.queryOne<{ id: string }>(
      "select id from public.local_instances where singleton",
    );
    if (!instance) throw new Error("开发库尚未初始化本地实例。");
    const sql = tx.forInstance(instance.id);
    const sessions = await sql.query<Session>(
      `select id, agent_ref, state->'inputs' as inputs,
              state->'goalModel' as goal_model,
              state #>> '{goalRecord,runs,0,runId}' as goal_run,
              state->'inheritedHistory' as history
         from public.code_ui_sessions
        where instance_id = :instance and id = root_session_id and deleted_at is null
        order by id for update`,
    );
    const byId = new Map(sessions.map((row) => [row.id, row]));
    // 分支继承的是原任务的输入，不能使用新分支选择的智能体。
    const original = (taskId: string, runId?: string | null) => {
      const row = byId.get(taskId);
      const input = row?.inputs?.find((item) => item.runId === runId);
      return input?.harnessId ?? row?.agent_ref ?? previousDefault;
    };
    let changed = 0;
    for (const row of sessions) {
      const patch: Record<string, unknown> = {};
      for (const input of row.inputs ?? []) {
        if (input.harnessId) continue;
        input.harnessId = row.agent_ref ?? previousDefault;
        patch.inputs = row.inputs;
      }
      if (row.goal_model && !row.goal_model.harnessId) {
        row.goal_model.harnessId = original(row.id, row.goal_run);
        patch.goalModel = row.goal_model;
      }
      for (const { canonical, source } of row.history ?? []) {
        if (!canonical || canonical.harnessId) continue;
        canonical.harnessId = original(source.taskId, source.runId);
        patch.inheritedHistory = row.history;
      }
      if (!Object.keys(patch).length) continue;
      await sql.execute(
        `update public.code_ui_sessions set state = state || $2::jsonb, revision = revision + 1
          where instance_id = :instance and id = $1`,
        [row.id, JSON.stringify(patch)],
      );
      changed++;
    }
    return changed;
  });
  console.log(`已迁移 ${count} 个会话`);
} finally {
  await database.close();
}
