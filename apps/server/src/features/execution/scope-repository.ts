import { createHash } from "node:crypto";
import { resolve } from "node:path";
import {
  type AdditionalDirectory,
  type CodeExecutionScope,
  codeExecutionScopeSchema,
  type SandboxMode,
} from "@kenfutwork/shared";
import type { PersistenceService, SqlRow } from "../persistence/types.js";
import { retainedScope } from "./scope-service.js";

export function executionHostId(checkpointRoot?: string) {
  return createHash("sha256")
    .update(resolve(checkpointRoot ?? "data/checkpoints"))
    .digest("hex");
}

export type ScopeState = "ready" | "revoking" | "failed";
export type StoredExecutionScope = {
  preset: "code" | "design";
  scope: CodeExecutionScope;
  state: ScopeState;
  branchGeneration: number;
  changingMode?: SandboxMode;
};
export type TaskScopePatch = {
  additionalDirectories?: AdditionalDirectory[] | undefined;
  sandboxMode?: SandboxMode | undefined;
  /** 仅由根会话权限菜单传入，按会话绑定原交互所属的运行。 */
  interactionOwners?: {
    branchGeneration: number;
    activeRuns: ReadonlyMap<string, string>;
  };
};
/** 仅新输入的权限效果使用；与原Task/Run/输入身份同一CAS校验。 */
export type TaskScopeInputFence = {
  scopeGeneration: number;
  branchGeneration: number;
  runId: string;
  sourceCommandId: string;
};
export interface ScopeRepository {
  isProjectOpen?(scope: CodeExecutionScope): Promise<boolean>;
  load(
    instanceId: string,
    taskId: string,
  ): Promise<StoredExecutionScope | null>;
  beginUpdate?(
    scope: CodeExecutionScope,
    patch: TaskScopePatch,
    inputFence?: TaskScopeInputFence,
  ): Promise<StoredExecutionScope | null>;
  finishUpdate?(
    scope: CodeExecutionScope,
    state: "ready" | "failed",
  ): Promise<boolean>;
}

type ScopeRow = SqlRow & {
  id: string;
  project_id: string;
  instance_id: string;
  root_directory: string;
  additional_directories: AdditionalDirectory[];
  sandbox_mode: SandboxMode;
  scope_generation: number | string;
  branch_generation: number | string;
  execution_state: ScopeState;
  changing_mode?: SandboxMode | null;
};

function fromRow(
  row: ScopeRow,
  preset: "code" | "design" = "code",
): StoredExecutionScope {
  return {
    preset,
    branchGeneration: Number(row.branch_generation),
    state: row.execution_state,
    ...(row.changing_mode ? { changingMode: row.changing_mode } : {}),
    scope: codeExecutionScopeSchema.parse({
      instanceId: row.instance_id,
      projectId: row.project_id,
      taskId: row.id,
      generation: Number(row.scope_generation),
      rootDirectory: row.root_directory,
      additionalDirectories: row.additional_directories,
      sandboxMode: row.sandbox_mode,
    }),
  };
}

export function createScopeRepository(
  persistence: PersistenceService,
  checkpointRoot?: string,
): ScopeRepository {
  const hostId = executionHostId(checkpointRoot);
  return {
    async load(instanceId, taskId) {
      const row = await persistence.forInstance(instanceId).queryOne<ScopeRow>(
        `select s.id, s.project_id, s.instance_id, s.root_directory,
                s.additional_directories, s.sandbox_mode, s.scope_generation, s.execution_state, s.branch_generation,
                case when s.execution_state = 'revoking'
                  then s.state #>> '{scopeUpdate,sandboxMode}' end as changing_mode
           from public.code_ui_sessions s
           join public.projects p on p.id = s.project_id and p.instance_id = s.instance_id
           join public.chat_sessions c on c.id = s.chat_session_id and c.project_id = p.id
          where s.instance_id = :instance and s.id = $1
            and c.instance_id = :instance and p.kind in ('code','design') and p.enabled_modes && array['code','design']::text[]
            and p.archived_at is null and s.deleted_at is null and s.archived = false
            and s.parent_session_id is null`,
        [taskId],
      );
      return row ? fromRow(row) : null;
    },
    async isProjectOpen(scope) {
      const project = await persistence
        .forInstance(scope.instanceId)
        .queryOne<SqlRow & { id: string }>(
          `select p.id from public.projects p join public.code_ui_sessions s
           on s.project_id=p.id and s.instance_id=p.instance_id
         where p.instance_id=:instance and s.id=$1 and p.id=$2
           and p.archived_at is null and p.kind in ('code','design') and p.enabled_modes && array['code','design']::text[]
           and s.parent_session_id is null and s.deleted_at is null and s.archived=false`,
          [scope.taskId, scope.projectId],
        );
      return project?.id === scope.projectId;
    },
    async beginUpdate(scope, patch, inputFence) {
      const retained = retainedScope(scope, patch);
      const row = await persistence
        .forInstance(scope.instanceId)
        .queryOne<ScopeRow>(
          `update public.code_ui_sessions s
            set additional_directories = $3::jsonb, sandbox_mode = $4,
                state = jsonb_set(s.state, '{scopeUpdate}', jsonb_build_object(
                  'hostId', $8::text, 'generation', s.scope_generation + 1,
                  'sandboxMode', case when s.execution_state = 'ready' then $9::text end)),
                scope_generation = scope_generation + 1, execution_state = 'revoking'
           from public.projects p
          where s.instance_id = :instance and p.instance_id = :instance
            and p.id = s.project_id and p.kind in ('code','design') and p.enabled_modes && array['code','design']::text[] and p.archived_at is null
            and p.archive_state = 'open' and not s.archived
            and s.id = $1 and s.scope_generation = $2 and s.deleted_at is null
            and s.parent_session_id is null and s.execution_state <> 'revoking'
            and ($5::bigint is null or (
              s.branch_generation = $5 and s.active_run_id = $6::uuid
              and s.state->'inputs' @> $7::jsonb
              and not exists (
                select 1 from jsonb_array_elements(s.state->'inputs') input
                where input->>'status' = 'reserved'
              )
            ))
          returning s.*`,
          [
            scope.taskId,
            scope.generation,
            JSON.stringify(retained.additionalDirectories),
            retained.sandboxMode,
            inputFence?.branchGeneration ?? null,
            inputFence?.runId ?? null,
            inputFence
              ? JSON.stringify([
                  {
                    runId: inputFence.runId,
                    status: "active",
                    scopeGeneration: inputFence.scopeGeneration,
                    branchGeneration: inputFence.branchGeneration,
                    pendingScopeSelection: patch.sandboxMode,
                    intent: {
                      sourceCommandId: inputFence.sourceCommandId,
                    },
                  },
                ])
              : null,
            hostId,
            patch.additionalDirectories === undefined
              ? patch.sandboxMode
              : null,
          ],
        );
      if (!row) return null;
      const pending = fromRow(row);
      pending.scope.additionalDirectories =
        patch.additionalDirectories ?? scope.additionalDirectories;
      pending.scope.sandboxMode = patch.sandboxMode ?? scope.sandboxMode;
      return pending;
    },
    async finishUpdate(scope, state) {
      return (
        (await persistence.forInstance(scope.instanceId).execute(
          `update public.code_ui_sessions set execution_state = $3,
            state = state - 'scopeUpdate',
            additional_directories = coalesce($4::jsonb, additional_directories),
            sandbox_mode = coalesce($5::text, sandbox_mode)
          where instance_id = :instance and id = $1 and scope_generation = $2
            and execution_state = 'revoking' and deleted_at is null`,
          [
            scope.taskId,
            scope.generation,
            state,
            state === "ready"
              ? JSON.stringify(scope.additionalDirectories)
              : null,
            state === "ready" ? scope.sandboxMode : null,
          ],
        )) === 1
      );
    },
  };
}
