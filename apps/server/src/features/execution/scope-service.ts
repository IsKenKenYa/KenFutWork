import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { lstat, realpath, stat } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import {
  type CodeExecutionScope,
  codeExecutionScopeSchema,
} from "@kenfutwork/shared";
import type { FileLimits } from "../code-tools/file-types.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import type {
  ScopeRepository,
  StoredExecutionScope,
  TaskScopeInputFence,
  TaskScopePatch,
} from "./scope-repository.js";
import {
  createScopedBackend,
  type ScopedBackend,
} from "./scoped-filesystem.js";

export type ExecutionRole = "main" | "explore" | "review" | "worker";
export type ExecutionPreset = "code" | "design";
export interface ExecutionScopeHandle {
  readonly preset: ExecutionPreset;
  readonly branchGeneration: number;
  describe(): CodeExecutionScope;
  readonly role: ExecutionRole;
  readonly agentId: string;
  derive(role: ExecutionRole, agentId?: string): ExecutionScopeHandle;
  /** 仅收窄本次执行的文件权限；保留同一 Task、代际、角色与 agent 身份。 */
  restrictReadOnly(): ExecutionScopeHandle;
  resolvePath(path: string, operation: "read" | "write"): Promise<string>;
  readonly backend: ScopedBackend;
}
export type ScopeRevocation = {
  previous: CodeExecutionScope;
  next: CodeExecutionScope;
  grantsFullAccess: boolean;
} & Pick<TaskScopePatch, "interactionOwners">;
export interface ExecutionScopes {
  openTask(actor: LocalActor, taskId: string): Promise<ExecutionScopeHandle>;
  openTaskPreview(
    actor: LocalActor,
    taskId: string,
  ): Promise<Pick<ExecutionScopeHandle, "resolvePath" | "describe">>;
  /** 人工选择文件只查询目录，不签发执行权限。 */
  openTaskFileSearch(
    actor: LocalActor,
    taskId: string,
    rootPath: string,
  ): Promise<{
    resolvePath(path: string): Promise<string>;
    verify(): Promise<void>;
  }>;
  /** 仅系统恢复 consumer；普通 HTTP/Run 不得调用此权限入口。 */
  openRestoringTask(
    actor: LocalActor,
    taskId: string,
    expectedGeneration: number,
  ): Promise<ExecutionScopeHandle>;
  updateTask(
    actor: LocalActor,
    taskId: string,
    patch: TaskScopePatch,
    inputFence?: TaskScopeInputFence,
  ): Promise<CodeExecutionScope>;
  onRevoke(listener: (event: ScopeRevocation) => Promise<void>): () => void;
  onUpdated(listener: (event: ScopeRevocation) => Promise<void>): () => void;
}

export class ExecutionScopeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 403,
  ) {
    super(message);
    this.name = "ExecutionScopeError";
  }
}

export function isStopUnconfirmedError(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "stop_unconfirmed"
  );
}

function inside(root: string, path: string): boolean {
  const tail = relative(root, path);
  return (
    tail === "" ||
    (!isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`))
  );
}

export function accessAt(
  scope: Pick<
    CodeExecutionScope,
    "rootDirectory" | "additionalDirectories" | "sandboxMode"
  >,
  path: string,
): "read-only" | "read-write" | null {
  if (scope.sandboxMode === "danger-full-access") return "read-write";
  const roots = [
    { path: scope.rootDirectory, access: "read-write" as const },
    ...scope.additionalDirectories,
  ]
    .filter((root) => inside(root.path, path))
    .sort(
      (a, b) =>
        b.path.length - a.path.length || (a.access === "read-only" ? -1 : 1),
    );
  if (!roots[0]) return null;
  return scope.sandboxMode === "read-only" ? "read-only" : roots[0].access;
}

async function canonicalDirectory(path: string): Promise<string> {
  if (!isAbsolute(path))
    throw new ExecutionScopeError(
      "invalid_scope",
      "授权目录必须是绝对路径。",
      400,
    );
  const canonical = await realpath(path).catch((error: unknown) => {
    if (
      error instanceof Error &&
      "code" in error &&
      ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(String(error.code))
    )
      throw new ExecutionScopeError(
        "scope_directory_unavailable",
        "无法打开授权目录，请检查目录位置和访问权限。",
        409,
      );
    throw error;
  });
  if (!(await stat(canonical)).isDirectory())
    throw new ExecutionScopeError(
      "invalid_scope",
      `授权目录不是文件夹：${path}`,
      400,
    );
  return canonical;
}

async function canonicalScope(
  input: CodeExecutionScope,
): Promise<CodeExecutionScope> {
  const scope = codeExecutionScopeSchema.parse(input);
  return {
    ...scope,
    rootDirectory: await canonicalDirectory(scope.rootDirectory),
    additionalDirectories: await Promise.all(
      scope.additionalDirectories.map(async (directory) => ({
        ...directory,
        path: await canonicalDirectory(directory.path),
      })),
    ),
  };
}

/** 新文件沿最近存在的父目录解析；失效 symlink 不能伪装成新文件。 */
async function canonicalTarget(path: string): Promise<string> {
  let cursor = path;
  const suffix: string[] = [];
  while (true) {
    try {
      return resolve(await realpath(cursor), ...suffix);
    } catch (error) {
      if (
        !(
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        )
      )
        throw error;
      const existing = await lstat(cursor).catch((failure: unknown) => {
        if (
          failure &&
          typeof failure === "object" &&
          "code" in failure &&
          failure.code === "ENOENT"
        )
          return null;
        throw failure;
      });
      if (existing)
        throw new ExecutionScopeError(
          "invalid_path",
          "路径的符号链接目标不存在，不能作为新文件写入。",
        );
      const parent = dirname(cursor);
      if (parent === cursor) throw error;
      suffix.unshift(basename(cursor));
      cursor = parent;
    }
  }
}

async function canonicalStoredScope(
  input: CodeExecutionScope,
  previewPath?: string,
): Promise<CodeExecutionScope> {
  const scope = codeExecutionScopeSchema.parse(input);
  const rootDirectory = await canonicalDirectory(scope.rootDirectory);
  if (rootDirectory !== scope.rootDirectory)
    throw new ExecutionScopeError(
      "scope_changed",
      "任务主目录已更改，请重新关联目录。",
      409,
    );
  // 预览只核对本次访问经过的目录。执行和权限变更仍核对全部授权。
  const requested =
    previewPath === undefined ? undefined : resolve(rootDirectory, previewPath);
  for (const directory of scope.additionalDirectories) {
    if (requested !== undefined && !inside(directory.path, requested)) continue;
    const actual = await canonicalTarget(directory.path);
    if (actual !== directory.path)
      throw new ExecutionScopeError(
        "scope_changed",
        "附加目录已更改，请重新选择目录。",
        409,
      );
    // 缺失引用可移除；不存在的只读根仍保留其路径限制，不借父目录扩权。
    const metadata = await stat(actual).catch((error: unknown) => {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      )
        return null;
      throw error;
    });
    if (metadata && !metadata.isDirectory())
      throw new ExecutionScopeError(
        "invalid_scope",
        "附加目录已不再是文件夹，请更新目录授权。",
        409,
      );
  }
  return scope;
}

/** 项目已保存目录的真实路径。只核对本次预览使用的目录，不能沿新链接扩大范围。 */
export async function resolveReadOnlyProjectPath(
  grants: Pick<CodeExecutionScope, "rootDirectory" | "additionalDirectories">,
  path: string,
): Promise<string> {
  const { root, target } = await resolveReadOnlyPath(grants, path);
  if ((await canonicalDirectory(root)) !== root)
    throw new ExecutionScopeError(
      "scope_changed",
      "项目目录已改变，请重新选择目录。",
      409,
    );
  return target;
}

async function resolveReadOnlyPath(
  {
    rootDirectory,
    additionalDirectories,
  }: Pick<CodeExecutionScope, "rootDirectory" | "additionalDirectories">,
  path: string,
) {
  const target = await canonicalTarget(resolve(rootDirectory, path));
  const root = inside(rootDirectory, target)
    ? rootDirectory
    : additionalDirectories.find((entry) => inside(entry.path, target))?.path;
  if (!root)
    throw new ExecutionScopeError(
      "path_denied",
      "文件不属于已选项目的只读预览目录。",
    );
  return { root, target };
}

function intersect(
  current: CodeExecutionScope,
  ceiling: CodeExecutionScope,
  readOnly: boolean,
): CodeExecutionScope {
  if (current.rootDirectory !== ceiling.rootDirectory)
    throw new ExecutionScopeError(
      "scope_changed",
      "任务主目录已更改，请重新打开任务。",
      409,
    );
  const paths = new Set(
    [...current.additionalDirectories, ...ceiling.additionalDirectories].map(
      (root) => root.path,
    ),
  );
  const additionalDirectories = [...paths].flatMap((path) => {
    const live = accessAt(current, path);
    const limit = accessAt(ceiling, path);
    return live && limit
      ? [
          {
            path,
            access:
              readOnly || live === "read-only" || limit === "read-only"
                ? ("read-only" as const)
                : ("read-write" as const),
          },
        ]
      : [];
  });
  return {
    ...current,
    additionalDirectories,
    sandboxMode:
      readOnly ||
      current.sandboxMode === "read-only" ||
      ceiling.sandboxMode === "read-only"
        ? "read-only"
        : current.sandboxMode === "danger-full-access" &&
            ceiling.sandboxMode === "danger-full-access"
          ? "danger-full-access"
          : "workspace-write",
  };
}

/** 更新期间立即收回旧授权。新增目录和写权限在旧操作停止后才生效。 */
export function retainedScope(
  previous: CodeExecutionScope,
  patch: TaskScopePatch,
) {
  const mode = patch.sandboxMode ?? previous.sandboxMode;
  const sandboxMode =
    mode === "read-only" || previous.sandboxMode === "read-only"
      ? "read-only"
      : mode === previous.sandboxMode
        ? mode
        : "workspace-write";
  if (!patch.additionalDirectories)
    return {
      sandboxMode,
      additionalDirectories: previous.additionalDirectories,
    };
  // 目录授权独立于完全访问，比较目录时使用各自的授权范围。
  const current = { ...previous, sandboxMode: "workspace-write" as const };
  const { additionalDirectories } = intersect(
    { ...current, additionalDirectories: patch.additionalDirectories },
    current,
    false,
  );
  return { sandboxMode, additionalDirectories };
}

// 文件工具按运行共享同一个后端。只把本次调用获准的权限传给它，不能影响并行的旧审批。
const toolAccess = new AsyncLocalStorage<{
  handle: ExecutionScopeHandle;
  scope: CodeExecutionScope;
  fullAccess: boolean;
}>();

export function withToolScope<T>(
  handle: ExecutionScopeHandle,
  scope: CodeExecutionScope,
  fullAccess: boolean,
  execute: () => T,
): T {
  return toolAccess.run({ handle, scope, fullAccess }, execute);
}

class ScopeHandle implements ExecutionScopeHandle {
  readonly backend: ScopedBackend;
  private live: CodeExecutionScope;
  constructor(
    private readonly load: (path?: string) => Promise<CodeExecutionScope>,
    private readonly ceiling: CodeExecutionScope,
    readonly preset: ExecutionPreset,
    readonly branchGeneration: number,
    readonly role: ExecutionRole,
    readonly agentId: string,
    private readonly readOnly: boolean,
    private readonly limits?: FileLimits,
    private readonly unrestrictedRead = ceiling.sandboxMode ===
      "danger-full-access",
  ) {
    this.live = ceiling;
    this.backend = createScopedBackend(this, limits ? { limits } : {});
  }
  private get callCeiling() {
    const access = toolAccess.getStore();
    if (access?.handle !== this || this.role !== "main" || this.readOnly)
      return this.ceiling;
    if (
      access.fullAccess &&
      access.scope.generation === this.live.generation &&
      access.scope.sandboxMode === "workspace-write" &&
      this.live.sandboxMode === "danger-full-access"
    )
      return this.live;
    return access.scope;
  }
  private get current() {
    return intersect(this.live, this.callCeiling, this.readOnly);
  }
  private get unrestrictedReadActive() {
    return (
      this.live.sandboxMode === "danger-full-access" &&
      (this.readOnly
        ? this.unrestrictedRead
        : this.callCeiling.sandboxMode === "danger-full-access")
    );
  }
  describe(): CodeExecutionScope {
    return structuredClone(this.current);
  }
  derive(role: ExecutionRole, agentId = randomUUID()): ExecutionScopeHandle {
    return new ScopeHandle(
      this.load,
      this.current,
      this.preset,
      this.branchGeneration,
      role,
      agentId,
      this.readOnly || role === "explore" || role === "review",
      this.limits,
      this.unrestrictedReadActive,
    );
  }
  restrictReadOnly(): ExecutionScopeHandle {
    return new ScopeHandle(
      this.load,
      this.current,
      this.preset,
      this.branchGeneration,
      this.role,
      this.agentId,
      true,
      this.limits,
      this.unrestrictedReadActive,
    );
  }
  async resolvePath(
    path: string,
    operation: "read" | "write",
  ): Promise<string> {
    if (!path.trim() || path.includes("\0"))
      throw new ExecutionScopeError(
        "invalid_path",
        "路径不能为空或包含空字符。",
        400,
      );
    this.live = await this.load(path);
    const target = await canonicalTarget(
      resolve(this.current.rootDirectory, path),
    );
    // realpath 等待期间发生撤销时，本操作也必须拒绝。
    this.live = await this.load(target);
    if (this.unrestrictedReadActive) {
      if (
        operation === "read" ||
        (!this.readOnly && this.current.sandboxMode === "danger-full-access")
      )
        return target;
      throw new ExecutionScopeError(
        "read_only",
        "当前角色或执行方式只允许读取文件。",
      );
    }
    const access = accessAt(this.current, target);
    if (!access)
      throw new ExecutionScopeError(
        "path_denied",
        "文件不在授权目录内，请检查路径。",
      );
    if (operation === "write" && access !== "read-write")
      throw new ExecutionScopeError(
        "read_only",
        "当前角色或目录为只读，不能修改文件。",
      );
    return target;
  }
}

type ScopeOptions = {
  repository: ScopeRepository;
  localInstance: Pick<LocalInstanceService, "resolve">;
  resolveFileLimits?: (
    actor: LocalActor,
    scope: CodeExecutionScope,
  ) => Promise<FileLimits>;
};

async function requireStored(
  repository: ScopeRepository,
  instanceId: string,
  taskId: string,
): Promise<StoredExecutionScope> {
  const stored = await repository.load(instanceId, taskId);
  if (
    !stored ||
    stored.scope.instanceId !== instanceId ||
    stored.scope.taskId !== taskId
  ) {
    throw new ExecutionScopeError(
      "task_not_found",
      "找不到这个任务，请刷新任务列表。",
      404,
    );
  }
  return stored;
}

// 只切换权限时，数据库保留的目录仍可预览。恢复文件或变更目录时只预览主目录。
function previewScope(stored: StoredExecutionScope): CodeExecutionScope {
  return stored.state === "ready" || stored.changingMode
    ? stored.scope
    : { ...stored.scope, sandboxMode: "read-only", additionalDirectories: [] };
}

export function createExecutionScopes(options: ScopeOptions): ExecutionScopes {
  const revokers = new Set<(event: ScopeRevocation) => Promise<void>>();
  const updatedListeners = new Set<(event: ScopeRevocation) => Promise<void>>();
  const open = async (
    actor: LocalActor,
    taskId: string,
    purpose?: "preview" | { restoringGeneration: number },
  ): Promise<ExecutionScopeHandle> => {
    const restoringGeneration =
      purpose === "preview" ? undefined : purpose?.restoringGeneration;
    const workspace = await options.localInstance.resolve(actor);
    const opened = await requireStored(
      options.repository,
      workspace.instanceId,
      taskId,
    );
    const branchGeneration = opened.branchGeneration;
    const preset = opened.preset;
    if (preset !== "code" && preset !== "design")
      throw new ExecutionScopeError(
        "invalid_scope",
        "无法确认工作方式，请重新打开任务。",
        409,
      );
    if (!Number.isSafeInteger(branchGeneration) || branchGeneration < 1)
      throw new ExecutionScopeError(
        "invalid_scope",
        "无法确认当前分支，请重新打开会话。",
        409,
      );
    if (
      restoringGeneration !== undefined &&
      (!Number.isSafeInteger(restoringGeneration) ||
        restoringGeneration < 1 ||
        opened.scope.generation !== restoringGeneration ||
        opened.state !== "revoking")
    )
      throw new ExecutionScopeError(
        "scope_unavailable",
        "文件恢复状态已更改，请刷新会话。",
        409,
      );
    const load = async (path?: string) => {
      const stored = await requireStored(
        options.repository,
        workspace.instanceId,
        taskId,
      );
      if (stored.preset !== preset)
        throw new ExecutionScopeError(
          "scope_changed",
          "工作方式已更改，请重新打开任务。",
          409,
        );
      if (stored.branchGeneration !== branchGeneration)
        throw new ExecutionScopeError(
          "branch_changed",
          "会话分支已更改，请重新打开会话。",
          409,
        );
      if (purpose === "preview")
        return canonicalStoredScope(previewScope(stored), path ?? ".");
      const restoring = restoringGeneration !== undefined;
      // 原文件操作仍按库中保留的权限检查每个路径。新任务和文件恢复沿用各自的检查。
      if (
        !restoring &&
        path !== undefined &&
        stored.changingMode === "danger-full-access" &&
        stored.scope.sandboxMode === "workspace-write"
      )
        return canonicalStoredScope(stored.scope);
      if (
        restoring
          ? stored.state !== "revoking" ||
            stored.scope.generation !== restoringGeneration
          : stored.state !== "ready"
      )
        throw new ExecutionScopeError(
          "scope_unavailable",
          restoring
            ? "文件恢复已结束，请刷新会话。"
            : stored.state === "revoking"
              ? "正在更新任务权限，请稍后重试。"
              : "上次权限更新未完成，请重新发送消息。",
          409,
        );
      return canonicalStoredScope(stored.scope);
    };
    const scope = await load();
    const limits = await options.resolveFileLimits?.(actor, scope);
    return new ScopeHandle(
      load,
      scope,
      preset,
      branchGeneration,
      "main",
      restoringGeneration === undefined
        ? "main"
        : `checkpoint-restore:${restoringGeneration}`,
      purpose === "preview",
      limits,
    );
  };
  return {
    openTask: (actor, taskId) => open(actor, taskId),
    openTaskPreview: (actor, taskId) => open(actor, taskId, "preview"),
    async openTaskFileSearch(actor, taskId, rootPath) {
      const { instanceId } = await options.localInstance.resolve(actor);
      const load = async () => {
        const stored = await requireStored(
          options.repository,
          instanceId,
          taskId,
        );
        const scope = await canonicalStoredScope(
          { ...previewScope(stored), sandboxMode: "read-only" },
          rootPath,
        );
        return { scope, branchGeneration: stored.branchGeneration };
      };
      const initial = await load();
      const { target } = await resolveReadOnlyPath(initial.scope, rootPath);
      const before = await stat(target);
      const search = { rootDirectory: target, additionalDirectories: [] };
      return {
        async resolvePath(path) {
          const entry = resolve(initial.scope.rootDirectory, path);
          return (await resolveReadOnlyPath(search, entry)).target;
        },
        async verify() {
          const current = await load();
          const after =
            accessAt(current.scope, target) && (await lstat(target));
          if (
            current.branchGeneration !== initial.branchGeneration ||
            current.scope.projectId !== initial.scope.projectId ||
            current.scope.rootDirectory !== initial.scope.rootDirectory ||
            !after ||
            before.dev !== after.dev ||
            before.ino !== after.ino
          )
            throw new ExecutionScopeError(
              "scope_changed",
              "目录授权已改变，请重新搜索文件。",
              409,
            );
        },
      };
    },
    openRestoringTask: (actor, taskId, expectedGeneration) =>
      open(actor, taskId, { restoringGeneration: expectedGeneration }),
    async updateTask(actor, taskId, patch, inputFence) {
      const workspace = await options.localInstance.resolve(actor);
      const stored = await requireStored(
        options.repository,
        workspace.instanceId,
        taskId,
      );
      if (stored.state === "revoking")
        throw new ExecutionScopeError(
          "scope_revoking",
          "正在更新任务权限，请稍后重试。",
          409,
        );
      const previous = codeExecutionScopeSchema.parse(stored.scope);
      if (
        inputFence &&
        (inputFence.scopeGeneration !== previous.generation ||
          inputFence.branchGeneration !== stored.branchGeneration ||
          patch.sandboxMode === undefined)
      )
        throw new ExecutionScopeError(
          "scope_conflict",
          "任务权限已更改，请确认后重新发送。",
          409,
        );
      if (stored.preset === "design") {
        if (!options.repository.isProjectOpen)
          throw new ExecutionScopeError(
            "revoker_unavailable",
            "无法检查项目权限，请重启服务后重试。",
            503,
          );
        if (!(await options.repository.isProjectOpen(previous)))
          throw new ExecutionScopeError(
            "scope_project_closed",
            "项目正在关闭或关闭失败，请重试归档。",
            409,
          );
      }

      if (
        (await canonicalDirectory(previous.rootDirectory)) !==
        previous.rootDirectory
      )
        throw new ExecutionScopeError(
          "scope_changed",
          "任务主目录已更改，请重新关联目录。",
          409,
        );
      const candidate = {
        ...previous,
        additionalDirectories:
          patch.additionalDirectories ?? previous.additionalDirectories,
        sandboxMode: patch.sandboxMode ?? previous.sandboxMode,
      };
      const next =
        patch.additionalDirectories !== undefined
          ? await canonicalScope(candidate)
          : await canonicalStoredScope(candidate);
      if (
        stored.state === "ready" &&
        JSON.stringify(previous) === JSON.stringify(next)
      )
        return previous;
      if (
        !options.repository.beginUpdate ||
        !options.repository.finishUpdate ||
        revokers.size === 0
      ) {
        throw new ExecutionScopeError(
          "revoker_unavailable",
          "无法更新任务权限，请重启服务后重试。",
          503,
        );
      }
      const normalizedPatch: TaskScopePatch = {
        ...(patch.additionalDirectories !== undefined
          ? { additionalDirectories: next.additionalDirectories }
          : {}),
        ...(patch.sandboxMode !== undefined
          ? { sandboxMode: next.sandboxMode }
          : {}),
      };
      const pending = await options.repository.beginUpdate(
        previous,
        normalizedPatch,
        inputFence,
      );
      if (!pending)
        throw new ExecutionScopeError(
          "scope_conflict",
          "任务权限已更改，请刷新会话后重试。",
          409,
        );
      const grantsFullAccess =
        stored.state === "ready" &&
        stored.branchGeneration === pending.branchGeneration &&
        patch.additionalDirectories === undefined &&
        previous.sandboxMode === "workspace-write" &&
        pending.scope.sandboxMode === "danger-full-access";
      let ready: CodeExecutionScope;
      try {
        const settled = await Promise.allSettled(
          [...revokers].map((revoke) =>
            revoke({
              previous,
              next: pending.scope,
              grantsFullAccess,
              ...(grantsFullAccess &&
              patch.interactionOwners?.branchGeneration ===
                pending.branchGeneration
                ? { interactionOwners: patch.interactionOwners }
                : {}),
            }),
          ),
        );
        const failed = settled.find((result) => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
        ready = await canonicalStoredScope(pending.scope);
        if (!(await options.repository.finishUpdate(pending.scope, "ready")))
          throw new ExecutionScopeError(
            "scope_conflict",
            "任务已删除或权限已更改，请刷新任务列表。",
            409,
          );
      } catch (error) {
        await options.repository.finishUpdate(pending.scope, "failed");
        if (isStopUnconfirmedError(error))
          throw new ExecutionScopeError(
            "stop_unconfirmed",
            "上个命令尚未停止，请等它结束后再发送消息。",
            409,
          );
        throw error;
      }
      const delivered = await Promise.allSettled(
        [...updatedListeners].map((listener) =>
          listener({ previous, next: ready, grantsFullAccess }),
        ),
      );
      for (const result of delivered) {
        if (result.status === "rejected")
          console.warn(
            "[execution-scopes] 授权已更新，后续通知失败",
            result.reason,
          );
      }
      return ready;
    },
    onRevoke(listener) {
      revokers.add(listener);
      return () => {
        revokers.delete(listener);
      };
    },
    onUpdated(listener) {
      updatedListeners.add(listener);
      return () => {
        updatedListeners.delete(listener);
      };
    },
  };
}
