import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { createCodeUiHttpFixture } from "../code-ui/code-ui-http.fixture.js";
import { createScopeRepository } from "../execution/scope-repository.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { createLocalInstanceRepository } from "../local-instance/repository.js";
import { createLocalInstanceService } from "../local-instance/service.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import {
  createGroupChatService,
  GroupChatError,
} from "./group-chat-service.js";

const MEMBERS = [
  {
    agentRef: "deepseek:default",
    displayName: "DeepSeek Harness",
    iconKind: "deepseek" as const,
    role: "admin" as const,
  },
  {
    agentRef: "opencode:default",
    displayName: "OpenCode",
    iconKind: "opencode" as const,
    role: "member" as const,
  },
];

describe.skipIf(process.env.RUN_LOCAL_AGENTS_INTEGRATION !== "1")(
  "group-chat-service 真实 Postgres 迁移与集成验证",
  () => {
    it("只由独立脚本转换旧群聊，重复执行保留正常会话和删除记录", {
      timeout: 120_000,
    }, async () => {
      const fixture = await createCodeUiHttpFixture();
      try {
        const { database, actor, client } = fixture;
        const { persistence, context, connectionString } = database;
        const sql = persistence.forInstance(actor.instanceId);
        const groups = createGroupChatService({ persistence });
        const create = (title: string) =>
          groups.createGroupChat(actor, {
            projectId: context.scope.projectId,
            title,
            members: MEMBERS,
            adminAgentRef: "deepseek:default",
          });
        const old = await create("旧群聊");
        const current = await create("当前群聊");
        const removed = await create("已删除群聊");
        await groups.deleteGroupChat(actor, removed.id);
        await sql.execute(
          `update public.code_ui_sessions set state = $2::jsonb, branch_generation = 3
           where instance_id = :instance and id = $1`,
          [old.id, JSON.stringify({ title: old.title, snapshots: [] })],
        );
        const row = (id: string) =>
          sql.queryOne(
            `select state, revision, updated_at, deleted_at from public.code_ui_sessions
             where instance_id = :instance and id = $1`,
            [id],
          );
        const before = await row(old.id);
        const unaffected = [current.id, removed.id, context.scope.taskId];
        const others = await Promise.all(unaffected.map(row));
        await expect(
          fixture.app.kernel.get("codeUi").getSnapshot(actor, old.id),
        ).rejects.toThrow("根快照缺失");
        expect(await row(old.id)).toEqual(before);

        const migrate = () =>
          promisify(execFile)(
            process.execPath,
            ["--import", "tsx", "scripts/迁移旧群聊.ts"],
            {
              cwd: new URL("../../../", import.meta.url),
              env: {
                ...process.env,
                KENFUTWORK_DATABASE_URL: connectionString,
              },
            },
          );
        const results = await Promise.all([migrate(), migrate()]);
        expect(results.map(({ stdout }) => stdout.trim()).sort()).toEqual([
          "已迁移 0 个群聊",
          "已迁移 1 个群聊",
        ]);
        const restored = await client.request(
          `/api/code-ui/sessions/${old.id}`,
        );
        expect(restored.status).toBe(200);
        expect(restored.body.snapshot).toMatchObject({
          sessionId: old.id,
          meta: { title: old.title, titleSource: "custom" },
          taskControl: {
            projectId: context.scope.projectId,
            branchGeneration: 3,
          },
        });
        const after = await row(old.id);
        expect((await migrate()).stdout.trim()).toBe("已迁移 0 个群聊");
        expect(await row(old.id)).toEqual(after);
        expect(await Promise.all(unaffected.map(row))).toEqual(others);
      } finally {
        await fixture.close();
      }
    });

    it("重放全部迁移后完整覆盖建群、作用域打开、空/非空切换、跨实例幂等与墓碑删除", {
      timeout: 120_000,
    }, async () => {
      const database = await createTaskWorkDatabase();
      try {
        expect(database.replayed).toHaveLength(database.expectedMigrations);
        expect(database.secondReplay).toHaveLength(0);

        const { actor, scope } = database.context;
        if (!actor) throw new Error("夹具缺少 LocalActor。");
        const persistence = database.persistence;
        const serviceA = createGroupChatService({ persistence });
        const serviceB = createGroupChatService({ persistence });

        // 1) 创建群聊：canvas_id 可空，并同步写入 chat_sessions。
        const group = await serviceA.createGroupChat(actor, {
          projectId: scope.projectId,
          title: "联调评审群",
          members: MEMBERS,
          adminAgentRef: "deepseek:default",
        });
        expect(group.conversationKind).toBe("group");
        expect(group.groupAdminAgentRef).toBe("deepseek:default");
        expect(group.groupMembers).toHaveLength(2);

        // 2) executionScopes.openTask 必须命中群聊根会话（校验 chat_sessions 联表）。
        const localInstance = createLocalInstanceService({
          repository: createLocalInstanceRepository(persistence),
          dataDir: database.directory,
        });
        const scopes = createExecutionScopes({
          repository: createScopeRepository(persistence),
          localInstance,
        });
        const handle = await scopes.openTask(actor, group.id);
        expect(handle.describe().taskId).toBe(group.id);
        expect(handle.describe().rootDirectory).toBe(scope.rootDirectory);

        // 3) listConversations 同时返回普通会话与群聊并按 updated_at 倒序。
        const listed = await serviceA.listConversations(actor);
        expect(listed.some((item) => item.id === group.id)).toBe(true);
        expect(listed.some((item) => item.id === scope.taskId)).toBe(true);

        // 4) 普通空白对话可绑定 agentRef；写入事件后禁止静默切换（409）。
        const singleBound = await serviceA.setSingleConversationAgent(
          actor,
          scope.taskId,
          "opencode:default",
        );
        expect(singleBound.agentRef).toBe("opencode:default");

        await persistence.forInstance(actor.instanceId).execute(
          `insert into public.code_ui_events (
               instance_id, root_session_id, seq, event_key, parameter_fingerprint, payload
             ) values (:instance, $1, 1, 'evt-1', 'fp-1', '{}'::jsonb)`,
          [scope.taskId],
        );
        await expect(
          serviceA.setSingleConversationAgent(
            actor,
            scope.taskId,
            "deepseek:default",
          ),
        ).rejects.toMatchObject({
          code: "conversation_not_empty",
          statusCode: 409,
        });

        // 5) 群聊消息路由与跨服务实例持久幂等：同一 sendId 重放返回同一 id，异参返回 409。
        const first = await serviceA.recordAndResolveGroupMessage(
          actor,
          group.id,
          {
            content: "请 @OpenCode 复核接口",
            sendId: "send-001",
          },
        );
        expect(first.replayed).toBe(false);
        expect(first.targets).toEqual(["opencode:default"]);

        const replayed = await serviceB.recordAndResolveGroupMessage(
          actor,
          group.id,
          {
            content: "请 @OpenCode 复核接口",
            sendId: "send-001",
          },
        );
        expect(replayed.replayed).toBe(true);
        expect(replayed.id).toBe(first.id);
        expect(replayed.targets).toEqual(["opencode:default"]);

        await expect(
          serviceB.recordAndResolveGroupMessage(actor, group.id, {
            content: "改为别的内容",
            sendId: "send-001",
          }),
        ).rejects.toBeInstanceOf(GroupChatError);

        // 未带 @ 时默认路由给管理员。
        const adminRoute = await serviceA.recordAndResolveGroupMessage(
          actor,
          group.id,
          { content: "请汇总分工方案", sendId: "send-002" },
        );
        expect(adminRoute.targets).toEqual(["deepseek:default"]);
        const quoted = await serviceA.recordAndResolveGroupMessage(
          actor,
          group.id,
          {
            content: "请检查下面的引用\n\n请 @OpenCode 复核接口",
            mentions: [],
            sendId: "send-003",
          },
        );
        expect(quoted.targets).toEqual(["deepseek:default"]);

        // 6) 删除群聊遵守墓碑约束并清理团队与幂等回执。
        const deleted = await serviceA.deleteGroupChat(actor, group.id);
        expect(deleted).toBe(true);
        expect(await serviceA.getConversation(actor, group.id)).toBeNull();

        const tombstone = await persistence
          .forInstance(actor.instanceId)
          .queryOne<{
            deleted_at: Date | null;
            state: unknown;
            agent_ref: string | null;
            group_admin_agent_ref: string | null;
            group_members: unknown;
          }>(
            `select deleted_at, state, agent_ref, group_admin_agent_ref, group_members
                 from public.code_ui_sessions
                where instance_id = :instance and id = $1`,
            [group.id],
          );
        expect(tombstone?.deleted_at).not.toBeNull();
        expect(tombstone?.state).toBeNull();
        expect(tombstone?.agent_ref).toBeNull();
        expect(tombstone?.group_admin_agent_ref).toBeNull();
        expect(tombstone?.group_members).toEqual([]);

        const receiptCount = await persistence
          .forInstance(actor.instanceId)
          .queryOne<{ count: string | number }>(
            `select count(*) as count from public.group_chat_dispatch_receipts where instance_id = :instance and conversation_id = $1`,
            [group.id],
          );
        expect(Number(receiptCount?.count ?? 0)).toBe(0);
      } finally {
        await database.close();
      }
    });
  },
);
