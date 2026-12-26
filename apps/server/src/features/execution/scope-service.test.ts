import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CodeExecutionScope } from "@kenfutwork/shared";
import { expect, it } from "vitest";
import { createRuntimeTestInstance } from "../../agent/runtime-test-fixtures.js";
import type {
  ScopeRepository,
  StoredExecutionScope,
} from "./scope-repository.js";
import {
  createExecutionScopes,
  type ExecutionScopes,
  withToolScope,
} from "./scope-service.js";

it("Task 工作域拒绝越界和符号链接逃逸，只读角色不能提升父目录授权", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code-scope-")));
  const outside = await realpath(
    await mkdtemp(join(tmpdir(), "code-outside-")),
  );
  try {
    await mkdir(join(root, "reference"));
    await symlink(outside, join(root, "escape"));
    const snapshot: CodeExecutionScope = {
      instanceId: "2cdb5c27-a1f7-4109-9927-40e0b0822956",
      projectId: "c15b75a5-b7ef-46b5-8b0c-d543dd7769d5",
      taskId: "0432143f-e2b8-4ea6-adea-01f706f537d3",
      generation: 0,
      rootDirectory: root,
      additionalDirectories: [
        { path: join(root, "reference"), access: "read-only" },
      ],
      sandboxMode: "workspace-write",
    };
    const scopes = createExecutionScopes({
      repository: {
        load: async () => ({
          preset: "code" as const,
          scope: snapshot,
          state: "ready" as const,
          branchGeneration: 1,
        }),
      },
      localInstance: {
        resolve: async () => ({
          instanceId: snapshot.instanceId,
          dataDir: root,
        }),
      },
    });
    const main = await scopes.openTask(
      {
        instanceId: "2cdb5c27-a1f7-4109-9927-40e0b0822956",
        accessClientId: null,
      },
      snapshot.taskId,
    );
    expect(await main.resolvePath("new.txt", "write")).toBe(
      join(root, "new.txt"),
    );
    await expect(main.resolvePath("../outside.txt", "read")).rejects.toThrow(
      "授权目录",
    );
    await expect(
      main.resolvePath("escape/private.txt", "read"),
    ).rejects.toThrow("授权目录");
    await expect(
      main.resolvePath("reference/new.txt", "write"),
    ).rejects.toThrow("只读");
    const worker = main.derive("review", "reviewer").derive("worker", "child");
    await expect(worker.resolvePath("new.txt", "write")).rejects.toThrow(
      "只读",
    );
    expect(worker.describe()).not.toHaveProperty("accessToken");
    const restricted = main.restrictReadOnly();
    expect(restricted.describe()).toEqual({
      ...main.describe(),
      sandboxMode: "read-only",
    });
    expect(restricted.role).toBe(main.role);
    expect(restricted.agentId).toBe(main.agentId);
    expect(restricted.branchGeneration).toBe(main.branchGeneration);
    expect(await restricted.resolvePath("new.txt", "read")).toBe(
      join(root, "new.txt"),
    );
    await expect(restricted.resolvePath("new.txt", "write")).rejects.toThrow(
      "只读",
    );
    await expect(
      restricted.derive("worker", "descendant").resolvePath("new.txt", "write"),
    ).rejects.toThrow("只读");
    expect(await main.resolvePath("new.txt", "write")).toBe(
      join(root, "new.txt"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

const actor = {
  instanceId: "2cdb5c27-a1f7-4109-9927-40e0b0822956",
  accessClientId: null,
};

async function withTaskScope(
  run: (fixture: {
    scopes: ExecutionScopes;
    root: string;
    extra: string;
    taskId: string;
    changeBranch(): void;
    changePreset(): void;
  }) => Promise<void>,
  sandboxMode: CodeExecutionScope["sandboxMode"] = "workspace-write",
  preset: "code" | "design" = "code",
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code-policy-")));
  const extra = await realpath(await mkdtemp(join(tmpdir(), "code-extra-")));
  let current: StoredExecutionScope = {
    preset,
    state: "ready",
    branchGeneration: 1,
    scope: {
      instanceId: "2cdb5c27-a1f7-4109-9927-40e0b0822956",
      projectId: "c15b75a5-b7ef-46b5-8b0c-d543dd7769d5",
      taskId: "0432143f-e2b8-4ea6-adea-01f706f537d3",
      generation: 0,
      rootDirectory: root,
      additionalDirectories: [],
      sandboxMode,
    },
  };
  const repository: ScopeRepository = {
    async load(instanceId, taskId) {
      return instanceId === current.scope.instanceId &&
        taskId === current.scope.taskId
        ? structuredClone(current)
        : null;
    },
    async beginUpdate(scope, patch) {
      if (
        scope.generation !== current.scope.generation ||
        current.state === "revoking"
      )
        return null;
      current = {
        preset: current.preset,
        state: "revoking",
        branchGeneration: current.branchGeneration,
        scope: {
          ...current.scope,
          additionalDirectories:
            patch.additionalDirectories ?? current.scope.additionalDirectories,
          sandboxMode: patch.sandboxMode ?? current.scope.sandboxMode,
          generation: current.scope.generation + 1,
        },
      };
      return structuredClone(current);
    },
    async finishUpdate(scope, state) {
      if (
        scope.generation !== current.scope.generation ||
        current.state !== "revoking"
      )
        return false;
      current = { ...current, state };
      return true;
    },
  };
  const scopes = createExecutionScopes({
    repository,
    localInstance: {
      resolve: async (subject) => ({
        instanceId: subject.instanceId,
        dataDir: root,
      }),
    },
  });
  try {
    await run({
      scopes,
      root,
      extra,
      taskId: current.scope.taskId,
      changePreset: () => {
        current = {
          ...current,
          preset: current.preset === "code" ? "design" : "code",
        };
      },
      changeBranch: () => {
        current = {
          ...current,
          branchGeneration: current.branchGeneration + 1,
        };
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(extra, { recursive: true, force: true });
  }
}

it("来回切换完全访问后，旧审批仍限原目录，并行的新调用使用最新权限", async () => {
  await withTaskScope(async ({ scopes, taskId, extra }) => {
    scopes.onRevoke(async ({ previous, next }) => {
      expect(next.generation).toBe(previous.generation + 1);
    });
    const main = await scopes.openTask(actor, taskId);
    await scopes.updateTask(actor, taskId, { sandboxMode: "workspace-write" });
    await main.resolvePath(".", "read");
    const pending = main.describe();
    await scopes.updateTask(actor, taskId, {
      sandboxMode: "danger-full-access",
    });
    await main.resolvePath(".", "read");
    const next = main.describe();
    await Promise.all([
      withToolScope(main, pending, false, async () => {
        await expect(main.resolvePath(extra, "read")).rejects.toThrow(
          "授权目录",
        );
        await expect(main.resolvePath(extra, "write")).rejects.toThrow(
          "授权目录",
        );
      }),
      withToolScope(main, next, true, async () => {
        expect(await main.resolvePath(extra, "write")).toBe(extra);
      }),
    ]);
  }, "danger-full-access");
});

it("收紧授权先拒绝新操作，真实撤销完成后既有句柄保持只读", async () => {
  await withTaskScope(async ({ scopes, root, taskId }) => {
    const main = await scopes.openTask(actor, taskId);
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const exited = new Promise<void>((resolve) => {
      release = resolve;
    });
    scopes.onRevoke(async () => {
      entered();
      await exited;
    });
    const changed = scopes.updateTask(actor, taskId, {
      sandboxMode: "read-only",
    });
    await started;
    await expect(main.resolvePath("late.txt", "write")).rejects.toThrow(
      "正在更新任务权限",
    );
    release();
    expect((await changed).generation).toBe(1);
    await expect(main.resolvePath("late.txt", "write")).rejects.toThrow("只读");
    expect(await main.resolvePath("late.txt", "read")).toBe(
      join(root, "late.txt"),
    );
  });
});

it("撤销器停止失败时不报告ready，也不允许继续执行", async () => {
  await withTaskScope(async ({ scopes, taskId }) => {
    scopes.onRevoke(async () => {
      throw new Error("真实进程未退出");
    });
    await expect(
      scopes.updateTask(actor, taskId, { sandboxMode: "read-only" }),
    ).rejects.toThrow("真实进程未退出");
    await expect(scopes.openTask(actor, taskId)).rejects.toThrow(
      "请重新发送消息",
    );
  });
});

it("Task 扩权只影响新句柄，旧worker不能获得新增可写目录或沙箱写权限", async () => {
  await withTaskScope(async ({ scopes, root, extra, taskId }) => {
    const worker = (await scopes.openTask(actor, taskId)).derive(
      "worker",
      "existing-worker",
    );
    scopes.onRevoke(async () => {});
    await scopes.updateTask(actor, taskId, {
      sandboxMode: "workspace-write",
      additionalDirectories: [{ path: extra, access: "read-write" }],
    });
    await expect(worker.resolvePath("edit.txt", "write")).rejects.toThrow(
      "只读",
    );
    await expect(
      worker.resolvePath(join(extra, "edit.txt"), "read"),
    ).rejects.toThrow("授权目录");
    const current = await scopes.openTask(actor, taskId);
    expect(await current.resolvePath("edit.txt", "write")).toBe(
      join(root, "edit.txt"),
    );
    expect(await current.resolvePath(join(extra, "edit.txt"), "write")).toBe(
      join(extra, "edit.txt"),
    );
    expect(worker.describe().generation).toBe(1);
  }, "read-only");
});

it("撤销器未装配时拒绝授权变更，原Task授权不被静默替换", async () => {
  await withTaskScope(async ({ scopes, taskId }) => {
    await expect(
      scopes.updateTask(actor, taskId, { sandboxMode: "read-only" }),
    ).rejects.toMatchObject({
      code: "revoker_unavailable",
      statusCode: 503,
      message: "无法更新任务权限，请重启服务后重试。",
    });
    expect((await scopes.openTask(actor, taskId)).describe().sandboxMode).toBe(
      "workspace-write",
    );
  });
});

it("另一个实例的身份不能打开已知Task或变更其目录授权", async () => {
  await withTaskScope(async ({ scopes, taskId }) => {
    const foreign = {
      ...actor,
      instanceId: "951bd6ce-d728-4b7e-9035-4c0f1a315071",
    };
    await expect(scopes.openTask(foreign, taskId)).rejects.toMatchObject({
      code: "task_not_found",
      statusCode: 404,
      message: "找不到这个任务，请刷新任务列表。",
    });
    await expect(
      scopes.updateTask(foreign, taskId, { sandboxMode: "read-only" }),
    ).rejects.toMatchObject({ code: "task_not_found", statusCode: 404 });
  });
});

it("权限ready之后的通知监听失败不回滚已完成撤销，也不把Task标为failed", async () => {
  await withTaskScope(async ({ scopes, taskId }) => {
    scopes.onRevoke(async () => {});
    scopes.onUpdated(async () => {
      throw new Error("通知接收方暂不可用");
    });
    await expect(
      scopes.updateTask(actor, taskId, { sandboxMode: "read-only" }),
    ).resolves.toMatchObject({ sandboxMode: "read-only", generation: 1 });
    expect((await scopes.openTask(actor, taskId)).describe().sandboxMode).toBe(
      "read-only",
    );
  });
});

it("分支重绕后旧主/子句柄均不可写，新句柄才可在同一目录继续工作", async () => {
  await withTaskScope(async ({ scopes, root, taskId, changeBranch }) => {
    const main = await scopes.openTask(actor, taskId);
    const worker = main.derive("worker", "before-rewind");
    changeBranch();
    await expect(main.resolvePath("late.txt", "write")).rejects.toMatchObject({
      code: "branch_changed",
      message: "会话分支已更改，请重新打开会话。",
    });
    await expect(worker.resolvePath("late.txt", "write")).rejects.toMatchObject(
      { code: "branch_changed" },
    );
    expect(
      await (await scopes.openTask(actor, taskId)).resolvePath(
        "late.txt",
        "write",
      ),
    ).toBe(join(root, "late.txt"));
  });
});

it("恢复期间普通Run打不开工作域，私有恢复句柄仅在精确代际和revoking内有效", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code-restoring-")));
  const identity: CodeExecutionScope = {
    instanceId: "2cdb5c27-a1f7-4109-9927-40e0b0822956",
    projectId: "c15b75a5-b7ef-46b5-8b0c-d543dd7769d5",
    taskId: "0432143f-e2b8-4ea6-adea-01f706f537d3",
    generation: 2,
    rootDirectory: root,
    additionalDirectories: [],
    sandboxMode: "workspace-write",
  };
  let state: StoredExecutionScope["state"] = "revoking";
  const scopes = createExecutionScopes({
    repository: {
      load: async () => ({
        preset: "code",
        scope: identity,
        state,
        branchGeneration: 2,
      }),
    },
    localInstance: createRuntimeTestInstance(identity.instanceId),
  });
  try {
    await expect(scopes.openTask(actor, identity.taskId)).rejects.toMatchObject(
      { code: "scope_unavailable" },
    );
    await expect(
      scopes.openRestoringTask(actor, identity.taskId, 1),
    ).rejects.toMatchObject({
      code: "scope_unavailable",
      message: "文件恢复状态已更改，请刷新会话。",
    });
    const restoring = await scopes.openRestoringTask(actor, identity.taskId, 2);
    expect(await restoring.resolvePath("restored.txt", "write")).toBe(
      join(root, "restored.txt"),
    );
    state = "ready";
    await expect(
      restoring.resolvePath("late.txt", "write"),
    ).rejects.toMatchObject({ code: "scope_unavailable" });
    expect(
      await (await scopes.openTask(actor, identity.taskId)).resolvePath(
        "new.txt",
        "write",
      ),
    ).toBe(join(root, "new.txt"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("附加引用目录失效后仍可操作主目录，并可显式移除失效引用", async () => {
  await withTaskScope(async ({ scopes, root, extra, taskId }) => {
    scopes.onRevoke(async () => {});
    await scopes.updateTask(actor, taskId, {
      additionalDirectories: [{ path: extra, access: "read-only" }],
    });
    await rm(extra, { recursive: true, force: true });
    expect(
      await (await scopes.openTask(actor, taskId)).resolvePath(
        "main.txt",
        "write",
      ),
    ).toBe(join(root, "main.txt"));
    const next = await scopes.updateTask(actor, taskId, {
      additionalDirectories: [],
    });
    expect(next.additionalDirectories).toEqual([]);
    expect(next.generation).toBe(2);
  });
});

it("固定目录被symlink替换时新句柄不得静默跟随到未授权位置", async () => {
  await withTaskScope(async ({ scopes, root, extra, taskId }) => {
    const saved = `${root}-original`;
    await rename(root, saved);
    try {
      await symlink(extra, root);
      await expect(scopes.openTask(actor, taskId)).rejects.toMatchObject({
        code: "scope_changed",
        message: "任务主目录已更改，请重新关联目录。",
      });
    } finally {
      await rm(root, { force: true });
      await rename(saved, root);
    }
  });
});

it("Design可信preset来自持久Task，derive保留且既有句柄拒绝模式被改写", async () => {
  await withTaskScope(
    async ({ scopes, taskId, changePreset }) => {
      const handle = await scopes.openTask(actor, taskId);
      expect(handle.preset).toBe("design");
      const reader = handle.derive("review");
      expect(reader.preset).toBe("design");
      await expect(
        reader.resolvePath("read-only.txt", "write"),
      ).rejects.toThrow();
      changePreset();
      await expect(
        handle.resolvePath("late.txt", "read"),
      ).rejects.toMatchObject({
        code: "scope_changed",
        message: "工作方式已更改，请重新打开任务。",
      });
    },
    "workspace-write",
    "design",
  );
});
