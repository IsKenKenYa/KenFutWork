import type { RunStopReason } from "@kenfutwork/shared";
import type { PersistenceService } from "../persistence/types.js";
import type { AgentTurnBoundaries, AgentTurnBoundary } from "./types.js";

export type AgentRunRecord = {
  id: string;
  model: string | null;
  session_id: string;
  status: string;
  thread_id: string;
};

export type NewAgentRun = {
  model?: string | null | undefined;
  runId: string;
  sessionId: string;
  status: string;
  threadId: string;
};

/** 最近一轮 run 的终态（失败原因要给界面看服务端原文）。 */
export type AgentRunTerminal = {
  status: string;
  stopReason?: RunStopReason | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
};

/**
 * agent-runs 聚合的数据访问（`agent_runs`）。
 *
 * `agent_runs` **没有 `instance_id` 列**，其隔离边界是 `session_id → canvas →
 * project → workspace` 这条链；本聚合的写入是运行生命周期的元数据（run id 由
 * 服务端生成、随本次运行传递），故按 id 走根客户端——调用方是已鉴权的 runtime，
 * run id 不是外部输入。若将来需要按工作区列出运行历史，应经会话链加谓词。
 */
export interface AgentRunRepository {
  recordTurnBoundary(input: AgentTurnBoundary): Promise<boolean>;
  getTurnBoundaries(input: {
    instanceId: string;
    projectId: string;
    taskId: string;
    taskKind: "code" | "design";
    runId: string;
    threadId: string;
  }): Promise<AgentTurnBoundaries>;
  rebindRunThread(input: {
    instanceId: string;
    runId: string;
    sessionId: string;
    expectedThreadId: string;
    targetThreadId: string;
  }): Promise<boolean>;
  insert(input: NewAgentRun): Promise<void>;
  updateById(runId: string, patch: Record<string, unknown>): Promise<number>;
  /**
   * 孤儿对账：把**本进程启动前**遗留的非终态 run 收敛成 `failed` 终态。
   *
   * 为什么需要：run 的行只在本进程的内存里推进——进程被重启/杀掉时没人写终态，
   * 行就永远停在 `running`，客户端于是永远显示「生成中」（实测复现过一次）。
   * 进程刚起来时它必然没在跑任何 run，故「启动前的非终态行」一定是孤儿。
   *
   * 边界：只碰 `created_at < before` 的行——本进程启动后起的 run 绝不会被误杀。
   * 多副本拓扑下这条会误伤同伴在飞的 run（本仓当前部署是单 API 实例：Docker 一份
   * api、桌面单进程），故不引入心跳/租约那套机制。
   */
  reconcileInterrupted(before: Date, message: string): Promise<number>;
  /**
   * 工作区在给定时间窗内的 agent 运行次数与**累计运行时长**
   * （参考图 Git 弹层的「智能体 26 秒 · 4 运行」）。**口径定义在这里**：
   * - 时间范围 = 近 7 天（`since` 由服务层算好传入）；
   * - **范围 = 整个工作区**：不按会话/画布切。实测两条「更细」的路都不可靠——
   *   客户端任务 id 与服务端会话 id 不保证一致（同一轮对话两边 id 不同），
   *   run 挂的又是会话的载体画布而非项目画布（按项目画布查恒为 0）；
   * - 时长 = 各轮 `completed_at - created_at` 求和；仍在跑的按「到现在」计
   *   （`coalesce(completed_at, now())`），数字不会在运行中冻住；
   * - 隔离：`agent_runs` 无 instance_id，谓词走 `chat_sessions → canvases → projects`
   *   父链（与 chat 仓储同一条链）。
   */
  workspaceActivity(input: {
    instanceId: string;
    since: Date;
  }): Promise<{ runs: number; totalSeconds: number }>;
  /**
   * 会话最近一轮 run 的终态：界面要显示失败轮的**服务端原文原因**
   * （客户端本地仓只记收到的事件，断线/重启会让原因丢失）。
   *
   * 隔离与 `workspaceActivity` 同一条链（`agent_runs` 无 workspace_id）：
   * `session → canvas → project`，按调用方工作区过滤——会话不属于该工作区时
   * 返回 `null`，不泄漏别的租户的运行状态。
   */
  latestForSession(input: {
    sessionId: string;
    instanceId: string;
  }): Promise<AgentRunTerminal | null>;
}

export function createAgentRunRepository(
  persistence: PersistenceService,
): AgentRunRepository {
  return {
    async recordTurnBoundary(input) {
      const taskKind = input.taskKind ?? "code";
      if (taskKind !== "code") return false;
      const rows = await persistence.forInstance(input.instanceId).query(
        `insert into public.agent_turn_boundaries (run_id,phase,instance_id,project_id,task_id,task_kind,boundary)
         select r.id,$2,:instance,o.project_id,o.task_id,$7,$5::jsonb
           from public.agent_runs r
           join public.execution_task_owners o on o.instance_id=:instance
             and o.task_id=$3 and o.project_id=$4 and o.task_kind=$7
           join public.chat_sessions c on c.id=r.session_id and c.id=o.task_id
             and c.instance_id=o.instance_id and c.project_id=o.project_id
           join public.projects p on p.id=o.project_id and p.instance_id=o.instance_id
           left join public.code_ui_sessions code_task on o.task_kind='code'
             and code_task.id=o.task_id and code_task.instance_id=o.instance_id
             and code_task.project_id=o.project_id and code_task.parent_session_id is null
          where r.id=$1 and r.thread_id=$6 and r.session_id=o.task_id
            and c.thread_id=$6 and c.mode=$7 and p.archived_at is null
            and p.kind in ('code','design') and p.enabled_modes && array['code','design']::text[]
            and o.task_kind='code' and code_task.deleted_at is null
            and code_task.archived=false and code_task.execution_state='ready'
            and code_task.scope_generation=($5::jsonb->>'scopeGeneration')::bigint
            and ((($5::jsonb->'branchGeneration')='null'::jsonb)
              or code_task.branch_generation=($5::jsonb->>'branchGeneration')::bigint)
         on conflict (run_id,phase) do update
           set boundary=agent_turn_boundaries.boundary
           where agent_turn_boundaries.instance_id=excluded.instance_id
             and agent_turn_boundaries.project_id=excluded.project_id
             and agent_turn_boundaries.task_id=excluded.task_id
             and agent_turn_boundaries.task_kind=excluded.task_kind
             and agent_turn_boundaries.boundary=excluded.boundary
         returning run_id`,
        [
          input.runId,
          input.phase,
          input.taskId,
          input.projectId,
          JSON.stringify(input),
          input.threadId,
          taskKind,
        ],
      );
      return rows.length === 1;
    },
    async getTurnBoundaries(input) {
      const rows = await persistence
        .forInstance(input.instanceId)
        .query<{ boundary: AgentTurnBoundary }>(
          `select b.boundary from public.agent_turn_boundaries b
           join public.agent_runs r on r.id=b.run_id
           join public.execution_task_owners o on o.instance_id=b.instance_id
             and o.task_id=b.task_id and o.task_kind=b.task_kind
           join public.chat_sessions c on c.id=r.session_id and c.id=b.task_id
             and c.instance_id=b.instance_id and c.project_id=o.project_id
           join public.projects p on p.id=o.project_id and p.instance_id=b.instance_id
           left join public.code_ui_sessions code_task on b.task_kind='code'
             and code_task.id=b.task_id and code_task.instance_id=b.instance_id
             and code_task.project_id=o.project_id and code_task.parent_session_id is null
           left join public.design_task_executions design_task on b.task_kind='design'
             and design_task.task_id=b.task_id and design_task.instance_id=b.instance_id
             and design_task.project_id=o.project_id
          where b.instance_id=:instance and o.project_id=$1 and b.task_id=$2 and b.run_id=$3
            and b.task_kind=$5
            and r.thread_id=$4 and c.thread_id=$4 and c.instance_id=:instance
            and c.project_id=$1 and c.mode=$5 and p.archived_at is null
            and p.kind in ('code','design') and p.enabled_modes && array['code','design']::text[]
            and ((b.task_kind='code' and code_task.deleted_at is null
                  and code_task.archived=false and code_task.parent_session_id is null)
              or (b.task_kind='design' and design_task.task_id is not null))`,
          [
            input.projectId,
            input.taskId,
            input.runId,
            input.threadId,
            input.taskKind,
          ],
        );
      return {
        pre: rows.find((row) => row.boundary.phase === "pre")?.boundary ?? null,
        post:
          rows.find((row) => row.boundary.phase === "post")?.boundary ?? null,
      };
    },
    async rebindRunThread(input) {
      if (input.expectedThreadId === input.targetThreadId) return true;
      const rows = await persistence.forInstance(input.instanceId).query<{
        id: string;
      }>(
        `with target_check as (
           select c.id
             from public.chat_sessions c
             join public.agent_runs r on r.session_id = c.id
            where c.instance_id = :instance
              and c.id = $2
              and r.id = $1
              and r.thread_id = $3
              and c.thread_id = $3
              and not exists (
                select 1
                  from public.chat_sessions other
                 where other.thread_id = $4
                   and other.id <> c.id
              )
         ), updated_session as (
           update public.chat_sessions c
              set thread_id = $4
             from target_check t
            where c.instance_id = :instance
              and c.id = t.id
            returning c.id
         )
         update public.agent_runs r
            set thread_id = $4
           from updated_session u
          where r.id = $1
            and r.session_id = u.id
            and r.thread_id = $3
         returning r.id`,
        [
          input.runId,
          input.sessionId,
          input.expectedThreadId,
          input.targetThreadId,
        ],
      );
      return rows.length === 1;
    },
    async insert(input) {
      await persistence.query(
        `insert into public.agent_runs (id, model, session_id, status, thread_id)
         values ($1, $2, $3, $4, $5)`,
        [
          input.runId,
          input.model ?? null,
          input.sessionId,
          input.status,
          input.threadId,
        ],
      );
    },

    async updateById(runId, patch) {
      const assignments: string[] = [];
      const values: unknown[] = [runId];

      for (const [column, value] of Object.entries(patch)) {
        if (value === undefined) {
          continue;
        }
        values.push(value);
        assignments.push(`${column} = $${values.length}`);
      }

      if (assignments.length === 0) {
        return 0;
      }

      return persistence.execute(
        `update public.agent_runs
            set ${assignments.join(", ")}
          where id = $1`,
        values,
      );
    },

    async workspaceActivity(input) {
      const rows = await persistence
        .forInstance(input.instanceId)
        .query<{ seconds: string | number | null; runs: string | number }>(
          `select count(*)::int as runs,
                  coalesce(sum(extract(epoch from (coalesce(r.completed_at, now()) - r.created_at))), 0) as seconds
             from public.agent_runs r
             join public.chat_sessions s on s.id = r.session_id
             join public.canvases c on c.id = s.canvas_id
             join public.projects p on p.id = c.project_id
            where p.instance_id = :instance
              and r.created_at >= $1`,
          [input.since.toISOString()],
        );
      const runs = Number(rows[0]?.runs ?? 0);
      const seconds = Number(rows[0]?.seconds ?? 0);
      return {
        runs: Number.isFinite(runs) && runs > 0 ? runs : 0,
        totalSeconds:
          Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0,
      };
    },

    async reconcileInterrupted(before, message) {
      return persistence.execute(
        `update public.agent_runs
            set status = 'failed',
                completed_at = now(),
                error_code = 'run_failed',
                error_message = $1
          where status in ('accepted', 'running')
            and created_at < $2`,
        [message, before.toISOString()],
      );
    },

    async latestForSession(input) {
      const rows = await persistence.forInstance(input.instanceId).query<{
        status: string;
        stop_reason: RunStopReason | null;
        error_code: string | null;
        error_message: string | null;
        created_at: string | Date;
        completed_at: string | Date | null;
      }>(
        `select r.status, r.stop_reason, r.error_code, r.error_message,
                  r.created_at, r.completed_at
             from public.agent_runs r
             join public.chat_sessions s on s.id = r.session_id
            where r.session_id = $1
              and s.instance_id = :instance
            order by r.created_at desc
            limit 1`,
        [input.sessionId],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        status: row.status,
        stopReason: row.stop_reason ?? null,
        errorCode: row.error_code,
        errorMessage: row.error_message,
        startedAt: new Date(row.created_at).toISOString(),
        completedAt: row.completed_at
          ? new Date(row.completed_at).toISOString()
          : null,
      };
    },
  };
}
