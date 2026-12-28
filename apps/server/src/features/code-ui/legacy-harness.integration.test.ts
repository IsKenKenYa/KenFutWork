import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "独立迁移保留原引擎并补齐旧队列、目标和分支，重复执行不改版本",
  async () => {
    const database = await createTaskWorkDatabase();
    try {
      const { taskId, projectId, rootDirectory } = database.context.scope;
      const sql = database.persistence.forInstance(database.instanceId);
      const sourceId = randomUUID();
      const runId = randomUUID();
      const source = {
        inputs: [
          { runId, status: "settled", harnessId: "pi-rpc" },
          { runId: randomUUID(), status: "queued" },
        ],
        goalModel: { goalId: randomUUID() },
      };
      await sql.execute(
        `insert into public.code_ui_sessions (
          id, instance_id, project_id, root_session_id, root_directory, additional_directories,
          sandbox_mode, scope_generation, branch_generation, agent_ref, state
        ) values ($1, :instance, $2, $1, $3, '[]'::jsonb, 'workspace-write', 1, 1, $4, $5::jsonb)`,
        [
          sourceId,
          projectId,
          rootDirectory,
          "codex:default",
          JSON.stringify(source),
        ],
      );
      const state = {
        inputs: [{ runId: randomUUID(), status: "queued" }],
        goalModel: { goalId: randomUUID(), harnessId: "pi-rpc" },
        inheritedHistory: [
          {
            source: { taskId: sourceId, runId },
            canonical: { intent: { text: "历史输入" } },
          },
          { source: { taskId: sourceId } },
        ],
        snapshots: [],
      };
      await sql.execute(
        `update public.code_ui_sessions set state = $2::jsonb
         where instance_id = :instance and id = $1`,
        [taskId, JSON.stringify(state)],
      );
      const read = () =>
        sql.query<{ id: string; state: unknown; revision: number }>(
          `select id, state, revision from public.code_ui_sessions
           where instance_id = :instance order by id`,
        );
      const migrate = (...args: string[]) =>
        promisify(execFile)(
          process.execPath,
          ["--import", "tsx", "scripts/迁移旧会话引擎.ts", ...args],
          {
            cwd: new URL("../../../", import.meta.url),
            env: {
              ...process.env,
              KENFUTWORK_DATABASE_URL: database.connectionString,
            },
          },
        );
      const before = await read();
      await expect(migrate()).rejects.toThrow("请指定旧版默认执行引擎");
      expect(await read()).toEqual(before);
      const results = await Promise.all([
        migrate("first-party"),
        migrate("first-party"),
      ]);
      expect(results.map(({ stdout }) => stdout.trim()).sort()).toEqual([
        "已迁移 0 个会话",
        "已迁移 2 个会话",
      ]);
      const after = await read();
      expect(after.find((row) => row.id === sourceId)?.state).toEqual({
        inputs: [
          source.inputs[0],
          { ...source.inputs[1], harnessId: "codex:default" },
        ],
        goalModel: { ...source.goalModel, harnessId: "codex:default" },
      });
      expect(after.find((row) => row.id === taskId)?.state).toEqual({
        ...state,
        inputs: [{ ...state.inputs[0], harnessId: "first-party" }],
        inheritedHistory: [
          {
            source: { taskId: sourceId, runId },
            canonical: { intent: { text: "历史输入" }, harnessId: "pi-rpc" },
          },
          state.inheritedHistory[1],
        ],
      });
      await migrate("pi-rpc");
      expect(await read()).toEqual(after);
    } finally {
      await database.close();
    }
  },
  120_000,
);
