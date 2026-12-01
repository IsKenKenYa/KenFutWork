import type {
  InstanceSqlClient,
  PersistenceService,
} from "../persistence/types.js";
import {
  AGENT_TEAM_TASK_STATUSES,
  type AgentTeamMessage,
  type AgentTeamMessageInput,
  type AgentTeamOwnerGuard,
  type AgentTeamRepository,
  type AgentTeamScope,
  type AgentTeamTask,
  type AgentTeamTaskCreateInput,
  type AgentTeamTaskPatch,
  type AgentTeamTaskStatus,
} from "./types.js";

const TASK_COLUMNS = `id, title, description, status, owner_agent_id,
  depends_on, write_paths, result_summary, created_at, updated_at`;
const MESSAGE_COLUMNS = `id, from_agent_id, to_agent_id, kind, body, created_at`;

type TaskRow = {
  id: string;
  title: string;
  description: string;
  status: string;
  owner_agent_id: string | null;
  depends_on: unknown;
  write_paths: unknown;
  result_summary: string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type MessageRow = {
  id: string;
  from_agent_id: string;
  to_agent_id: string | null;
  kind: string;
  body: string;
  created_at: string | Date;
};

function toIso(value: string | Date): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function readStatus(value: string): AgentTeamTaskStatus {
  if ((AGENT_TEAM_TASK_STATUSES as readonly string[]).includes(value))
    return value as AgentTeamTaskStatus;
  throw new Error(`团队任务状态不在允许集合内：${value}`);
}

function mapTask(row: TaskRow): AgentTeamTask {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: readStatus(row.status),
    ownerAgentId: row.owner_agent_id,
    dependsOn: readStringArray(row.depends_on),
    writePaths: readStringArray(row.write_paths),
    resultSummary: row.result_summary,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapMessage(row: MessageRow): AgentTeamMessage {
  return {
    id: row.id,
    fromAgentId: row.from_agent_id,
    toAgentId: row.to_agent_id,
    kind: row.kind,
    body: row.body,
    createdAt: toIso(row.created_at),
  };
}

/**
 * 任务板与消息板的 Postgres Provider。
 *
 * 所有语句都经 `forInstance` 施加实例谓词（`FORM-9` 的应用层隔离）；
 * 认领用条件更新一次完成「检查状态 + 检查无主 + 写入新主」，
 * 并发调用只会有一个更新命中，不依赖先读后写的判断。
 */
export function createAgentTeamRepository(
  persistence: PersistenceService,
): AgentTeamRepository {
  const scoped = (scope: AgentTeamScope): InstanceSqlClient =>
    persistence.forInstance(scope.instanceId);

  return {
    async insertTask(scope, input: AgentTeamTaskCreateInput) {
      const row = await scoped(scope).queryOne<TaskRow>(
        `insert into public.agent_team_tasks
           (instance_id, root_task_id, title, description, depends_on, write_paths)
         values (:instance, $1, $2, $3, $4::jsonb, $5::jsonb)
         returning ${TASK_COLUMNS}`,
        [
          scope.rootTaskId,
          input.title,
          input.description ?? "",
          JSON.stringify(input.dependsOn ?? []),
          JSON.stringify(input.writePaths ?? []),
        ],
      );
      if (!row) throw new Error("团队任务创建未返回记录。");
      return mapTask(row);
    },

    async findTask(scope, taskId) {
      const row = await scoped(scope).queryOne<TaskRow>(
        `select ${TASK_COLUMNS}
           from public.agent_team_tasks
          where instance_id = :instance
            and root_task_id = $1
            and id = $2`,
        [scope.rootTaskId, taskId],
      );
      return row ? mapTask(row) : null;
    },

    async listTasks(scope) {
      const rows = await scoped(scope).query<TaskRow>(
        `select ${TASK_COLUMNS}
           from public.agent_team_tasks
          where instance_id = :instance
            and root_task_id = $1
          order by created_at asc, id asc`,
        [scope.rootTaskId],
      );
      return rows.map(mapTask);
    },

    async claimTask(scope, taskId, ownerAgentId) {
      const row = await scoped(scope).queryOne<TaskRow>(
        `update public.agent_team_tasks
            set status = 'in_progress',
                owner_agent_id = $3,
                updated_at = now()
          where instance_id = :instance
            and root_task_id = $1
            and id = $2
            and status in ('pending', 'blocked')
            and owner_agent_id is null
          returning ${TASK_COLUMNS}`,
        [scope.rootTaskId, taskId, ownerAgentId],
      );
      return row ? mapTask(row) : null;
    },

    async updateTask(
      scope,
      taskId,
      patch: AgentTeamTaskPatch,
      guard?: AgentTeamOwnerGuard,
    ) {
      const resultSummaryProvided = patch.resultSummary !== undefined;
      const writePathsProvided = patch.writePaths !== undefined;
      const row = await scoped(scope).queryOne<TaskRow>(
        `update public.agent_team_tasks
            set status = coalesce($2, status),
                description = coalesce($3, description),
                result_summary = case when $5::boolean then $4 else result_summary end,
                write_paths = case when $6::boolean then $7::jsonb else write_paths end,
                owner_agent_id = case when $2 = 'pending' then null else owner_agent_id end,
                updated_at = now()
          where instance_id = :instance
            and root_task_id = $1
            and id = $8
            and ($9::text is null or owner_agent_id = $9)
          returning ${TASK_COLUMNS}`,
        [
          scope.rootTaskId,
          patch.status ?? null,
          patch.description ?? null,
          patch.resultSummary ?? null,
          resultSummaryProvided,
          writePathsProvided,
          JSON.stringify(patch.writePaths ?? []),
          taskId,
          guard?.ownerAgentId ?? null,
        ],
      );
      return row ? mapTask(row) : null;
    },

    async insertMessage(scope, input: AgentTeamMessageInput) {
      const row = await scoped(scope).queryOne<MessageRow>(
        `insert into public.agent_team_messages
           (instance_id, root_task_id, from_agent_id, to_agent_id, kind, body)
         values (:instance, $1, $2, $3, $4, $5)
         returning ${MESSAGE_COLUMNS}`,
        [
          scope.rootTaskId,
          input.fromAgentId,
          input.toAgentId ?? null,
          input.kind ?? "note",
          input.body,
        ],
      );
      if (!row) throw new Error("团队消息写入未返回记录。");
      return mapMessage(row);
    },

    async listInbox(scope, agentId, limit) {
      const rows = await scoped(scope).query<MessageRow>(
        `select ${MESSAGE_COLUMNS}
           from public.agent_team_messages
          where instance_id = :instance
            and root_task_id = $1
            and (to_agent_id is null or to_agent_id = $2)
          order by created_at desc, id desc
          limit $3`,
        [scope.rootTaskId, agentId, limit],
      );
      return rows.reverse().map(mapMessage);
    },
  };
}
