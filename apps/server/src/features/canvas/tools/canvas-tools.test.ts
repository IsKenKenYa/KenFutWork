import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { canvasContentSchema } from "@kenfutwork/shared";
import { describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "../../../kernel/types.js";
import { ConnectionManager } from "../../../ws/connection-manager.js";
import { createExecutionScopes } from "../../execution/scope-service.js";
import { createLocalInstanceService } from "../../local-instance/service.js";
import type { LocalActor } from "../../local-instance/types.js";
import type { ProjectFileWrite } from "../../project-files/types.js";
import type { CanvasDocumentAccess } from "../document-access.js";
import type { CanvasRow } from "../repository.js";
import { createCanvasRpcGrantRegistry } from "../rpc-grant.js";
import { createInspectCanvasToolDefinition } from "./inspect-canvas.js";
import { createManipulateCanvasToolDefinition } from "./manipulate-canvas.js";
import {
  createGetNodeToolsToolDefinition,
  createInvokeNodeToolDefinition,
} from "./node-tools.js";
import { createScreenshotCanvasToolDefinition } from "./screenshot-canvas.js";

const CANVAS_ID = "canvas-1";
const INSTANCE_ID = "00000000-0000-4000-8000-000000000001";
const PROJECT_ID = "00000000-0000-4000-8000-000000000002";
const TASK_ID = "00000000-0000-4000-8000-000000000003";
const ACTOR = { instanceId: INSTANCE_ID, accessClientId: "client-1" };
const localInstance = createLocalInstanceService({
  repository: { ensure: async () => INSTANCE_ID },
  dataDir: "/tmp/canvas-tool-test",
});
const scope = {
  instanceId: INSTANCE_ID,
  projectId: PROJECT_ID,
  taskId: TASK_ID,
  generation: 1,
  rootDirectory: realpathSync(tmpdir()),
  additionalDirectories: [],
  sandboxMode: "workspace-write" as const,
};
const scopes = createExecutionScopes({
  localInstance,
  repository: {
    load: async () => ({
      preset: "design",
      scope,
      state: "ready",
      branchGeneration: 1,
    }),
  },
});
const documentAccess: Pick<CanvasDocumentAccess, "authorize"> = {
  authorize: async (context, canvasId, operation) => {
    if (!context.scopeHandle || !context.runId) throw new Error("缺少真实Task");
    if (
      context.canvasId !== context.workContext?.canvasId ||
      context.runId !== "run-1" ||
      (canvasId && canvasId !== CANVAS_ID)
    )
      throw new Error("画布与冻结Run不匹配");
    if (
      operation === "write" &&
      ["explore", "review"].includes(context.scopeHandle.role)
    )
      throw new Error("只读");
    return ACTOR;
  },
};

function canvasRow(nodes: unknown[], edges: unknown[] = []): CanvasRow {
  return {
    id: CANVAS_ID,
    name: "画布",
    project_id: PROJECT_ID,
    content: {
      schemaVersion: 1,
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes,
      edges,
    },
  };
}

function rect(id: string, x: number, y: number, w = 100, h = 50) {
  return {
    id,
    type: "text",
    position: { x, y },
    size: { width: w, height: h },
    data: { label: id, params: { text: id } },
  };
}

function videoEl(id: string) {
  return {
    id,
    type: "video",
    position: { x: 0, y: 0 },
    size: { width: 320, height: 180 },
    data: {
      outputs: {
        primary: {
          id: "primary",
          kind: "video",
          durationSeconds: 5,
          mimeType: "video/mp4",
          url: "https://cdn.test/v.mp4",
        },
      },
    },
  };
}

type TestRepository = {
  findById(instanceId: string, canvasId: string): Promise<CanvasRow | null>;
  saveContent(
    instanceId: string,
    canvasId: string,
    content: unknown,
  ): Promise<number>;
};
function canvasService(repository: TestRepository) {
  return {
    getCanvas: async (actor: LocalActor, id: string) => {
      const row = await repository.findById(actor.instanceId, id);
      return row
        ? {
            id: row.id,
            name: row.name,
            projectId: row.project_id,
            content: canvasContentSchema.parse(row.content),
            revision: "0".repeat(64),
          }
        : (null as never);
    },
    saveCanvasContent: async (
      actor: LocalActor,
      id: string,
      content: unknown,
    ) => {
      if (!(await repository.saveContent(actor.instanceId, id, content)))
        throw new Error("write_failed");
      return { revision: "1".repeat(64), fileReferences: {} };
    },
  };
}

type RepoOptions = {
  findById?: TestRepository["findById"];
  saveContent?: TestRepository["saveContent"];
};

function repo(overrides: RepoOptions = {}): TestRepository {
  return {
    findById: async () => null,
    saveContent: async () => 1,
    ...overrides,
  };
}

async function invokeInspect(
  repository: TestRepository | undefined,
  execCtx: ToolExecutionContext,
  input: Record<string, unknown> = {},
) {
  const definition = createInspectCanvasToolDefinition({
    localInstance,
    documentAccess,
    ...(repository ? { canvasService: canvasService(repository) } : {}),
  });
  const result = await definition.execute(input, {
    actor: ACTOR,
    instanceId: INSTANCE_ID,
    scopeHandle: await scopes.openTask(ACTOR, TASK_ID),
    runId: "run-1",
    workContext: { preset: "design", canvasId: CANVAS_ID },
    ...execCtx,
  });
  return JSON.parse(result as string);
}

async function invokeManipulate(
  repository: TestRepository | undefined,
  input: Record<string, unknown>,
) {
  const definition = createManipulateCanvasToolDefinition({
    localInstance,
    documentAccess,
    ...(repository ? { canvasService: canvasService(repository) } : {}),
  });
  const result = await definition.execute(input, {
    actor: ACTOR,
    instanceId: INSTANCE_ID,
    canvasId: CANVAS_ID,
    scopeHandle: await scopes.openTask(ACTOR, TASK_ID),
    runId: "run-1",
    workContext: { preset: "design", canvasId: CANVAS_ID },
  });
  return JSON.parse(result as string);
}

describe("inspect_canvas：内容读取经 canvas repository（不再直连 SDK）", () => {
  it("缺真实Task、借用其他画布或迟到Run时拒绝，不读取素材", async () => {
    const findById = vi.fn();
    const definition = createInspectCanvasToolDefinition({
      localInstance,
      documentAccess,
      canvasService: canvasService(repo({ findById })),
    });
    await expect(
      definition.execute(
        {},
        {
          actor: ACTOR,
          instanceId: INSTANCE_ID,
          canvasId: CANVAS_ID,
          runId: "run-1",
          workContext: { preset: "design", canvasId: CANVAS_ID },
        },
      ),
    ).rejects.toThrow("真实Task");
    await expect(
      invokeInspect(repo({ findById }), { canvasId: "other-canvas" }),
    ).rejects.toThrow("不匹配");
    await expect(
      invokeInspect(repo({ findById }), {
        canvasId: CANVAS_ID,
        runId: "late-run",
      }),
    ).rejects.toThrow("不匹配");
    expect(findById).not.toHaveBeenCalled();
  });
  it("未知画布上下文 → no_canvas_context（不发任何查询）", async () => {
    const findById = vi.fn();
    const output = await invokeInspect(repo({ findById }), {});

    expect(output.error).toBe("no_canvas_context");
    expect(findById).not.toHaveBeenCalled();
  });

  it("数据访问未接线 → 说清原因，不伪装成画布不存在", async () => {
    const output = await invokeInspect(undefined, { canvasId: CANVAS_ID });

    expect(output.error).toBe("canvas_context_unavailable");
  });

  it("经 projects 父链解析实例后再取内容（回归锁：实例必须传进 findById）", async () => {
    const seen: Array<[string, string]> = [];
    const output = await invokeInspect(
      repo({
        findById: async (instanceId, canvasId) => {
          seen.push([instanceId, canvasId]);
          return canvasRow([rect("r1", 10, 20)]);
        },
      }),
      { canvasId: CANVAS_ID, instanceId: INSTANCE_ID, actor: ACTOR },
    );

    expect(seen).toEqual([[INSTANCE_ID, CANVAS_ID]]);
    expect(output.canvasId).toBe(CANVAS_ID);
    expect(output.nodeCount).toBe(1);
    expect(output.viewport).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(output.nodes).toEqual([
      {
        id: "r1",
        type: "text",
        x: 10,
        y: 20,
        width: 100,
        height: 50,
        label: "r1",
        text: "r1",
      },
    ]);
  });

  it("画布不属本实例（findById 回 null）→ canvas_not_found", async () => {
    const output = await invokeInspect(repo({ findById: async () => null }), {
      canvasId: CANVAS_ID,
    });

    expect(output.error).toBe("canvas_not_found");
  });

  it("存储故障原样传播，不伪装成资源不存在", async () => {
    const failure = new Error("db down");
    await expect(
      invokeInspect(
        repo({
          findById: async () => {
            throw failure;
          },
        }),
        { canvasId: CANVAS_ID },
      ),
    ).rejects.toBe(failure);
  });

  it("已隐藏节点不进统计，但保留在原始计数之外（nodeCount = 可见数）", async () => {
    const output = await invokeInspect(
      repo({
        findById: async () =>
          canvasRow([
            rect("alive", 0, 0),
            { ...rect("dead", 0, 0), hidden: true },
          ]),
      }),
      { canvasId: CANVAS_ID, instanceId: INSTANCE_ID, actor: ACTOR },
    );

    expect(output.nodeCount).toBe(1);
    expect(output.nodes.map((e: { id: string }) => e.id)).toEqual(["alive"]);
  });

  it("node_id 命中给单个节点；未命中给 node_not_found", async () => {
    const hit = await invokeInspect(
      repo({ findById: async () => canvasRow([rect("r1", 1, 2)]) }),
      { canvasId: CANVAS_ID },
      { node_id: "r1" },
    );
    const miss = await invokeInspect(
      repo({ findById: async () => canvasRow([rect("r1", 1, 2)]) }),
      { canvasId: CANVAS_ID },
      { node_id: "nope" },
    );

    expect(hit.id).toBe("r1");
    expect(miss.error).toBe("node_not_found");
  });

  it("filter_type 按节点类型匹配 video 节点", async () => {
    const output = await invokeInspect(
      repo({
        findById: async () => canvasRow([rect("r1", 0, 0), videoEl("v1")]),
      }),
      { canvasId: CANVAS_ID },
      { filter_type: ["video"] },
    );

    expect(output.matchedCount).toBe(1);
    expect(output.nodes[0].type).toBe("video");
    expect(output.nodes[0].outputs[0].kind).toBe("video");
  });

  it("filter_region 只留与区域相交的节点", async () => {
    const output = await invokeInspect(
      repo({
        findById: async () =>
          canvasRow([rect("inside", 10, 10), rect("outside", 900, 900)]),
      }),
      { canvasId: CANVAS_ID },
      {
        filter_region: { min_x: 0, min_y: 0, max_x: 200, max_y: 200 },
      },
    );

    expect(output.nodes.map((e: { id: string }) => e.id)).toEqual(["inside"]);
  });
});

describe("manipulate_canvas：读写经 canvas repository", () => {
  it("创建成果回执包含已保存节点，不把原有节点计入创建", async () => {
    const saved: Array<{
      nodes: Array<{ id: string; data: Record<string, unknown> }>;
    }> = [];
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow([rect("existing", 0, 0)]),
        saveContent: async (_instance, _canvas, content) => {
          saved.push(canvasContentSchema.parse(content));
          return 1;
        },
      }),
      {
        operations: [
          {
            action: "add_node",
            node_type: "text",
            x: 10,
            y: 20,
            label: "Goal成果",
            text: "Goal文本内容",
          },
        ],
      },
    );
    const created = saved[0]!.nodes.find(
      (node) => node.id === output.createdIds.op_0,
    )!;
    expect(output).toMatchObject({
      success: true,
      applied: 1,
      canvasId: CANVAS_ID,
      revision: "1".repeat(64),
    });
    expect(output.createdNodes).toEqual([
      { id: created.id, version: expect.stringMatching(/^[a-f0-9]{64}$/u) },
    ]);
    expect(output.createdElements).toEqual(output.createdNodes);
    expect(created.data.label).toBe("Goal成果");
  });

  it("移动节点后按解析出的实例覆盖写，不回退直连客户端", async () => {
    const saved: Array<[string, string, unknown]> = [];
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow([rect("r1", 0, 0)]),
        saveContent: async (instanceId, canvasId, content) => {
          saved.push([instanceId, canvasId, content]);
          return 1;
        },
      }),
      { operations: [{ action: "move", node_id: "r1", x: 33, y: 44 }] },
    );

    expect(output.success).toBe(true);
    expect(output.applied).toBe(1);
    expect(saved).toHaveLength(1);
    const [instanceId, canvasId, content] = saved.at(0) ?? [];
    expect(instanceId).toBe(INSTANCE_ID);
    expect(canvasId).toBe(CANVAS_ID);
    // 写回内容保留原 viewport，仅更新节点位置
    expect(content).toMatchObject({
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: [{ id: "r1", position: { x: 33, y: 44 } }],
    });
  });

  it("未知画布上下文 → no_canvas_context（不读写）", async () => {
    const saveContent = vi.fn();
    const definition = createManipulateCanvasToolDefinition({
      localInstance,
      documentAccess,
      canvasService: canvasService(repo({ saveContent: saveContent as never })),
    });

    const result = await definition.execute(
      { operations: [{ action: "move", element_id: "r1", x: 1, y: 1 }] },
      {},
    );

    expect(JSON.parse(result as string).error).toBe("no_canvas_context");
    expect(saveContent).not.toHaveBeenCalled();
  });

  it("画布不可见 → canvas_not_found，且不发起写入", async () => {
    const saveContent = vi.fn();
    const output = await invokeManipulate(
      repo({ findById: async () => null, saveContent: saveContent as never }),
      { operations: [{ action: "move", element_id: "r1", x: 1, y: 1 }] },
    );

    expect(output.error).toBe("canvas_not_found");
    expect(saveContent).not.toHaveBeenCalled();
  });

  it("失败操作进 errors、不阻断其余操作（部分成功仍写回）", async () => {
    const saved: unknown[] = [];
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow([rect("r1", 0, 0)]),
        saveContent: async (_w, _c, content) => {
          saved.push(content);
          return 1;
        },
      }),
      {
        operations: [
          { action: "move", element_id: "missing", x: 1, y: 1 },
          { action: "move", element_id: "r1", x: 5, y: 6 },
        ],
      },
    );

    expect(output.applied).toBe(1);
    expect(output.errors).toEqual(["[skip] node missing not found"]);
    expect(saved).toHaveLength(1);
  });

  it("写入影响 0 行 → write_failed（不谎报成功）", async () => {
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow([rect("r1", 0, 0)]),
        saveContent: async () => 0,
      }),
      { operations: [{ action: "move", element_id: "r1", x: 7, y: 8 }] },
    );

    expect(output.error).toBe("write_failed");
  });
});

describe("画布截图的真实 Task 文件发布", () => {
  async function fixture() {
    const upload = vi.fn(async () => {});
    const prepareWrite = vi.fn(
      async (_actor: LocalActor, input: ProjectFileWrite) => ({
        assetId: input.assetId,
        bucket: "project-assets" as const,
        objectPath: "task-file",
        relativePath: input.relativePath,
      }),
    );
    const connectionManager = new ConnectionManager();
    const rpc = vi.spyOn(connectionManager, "rpcCanvas").mockResolvedValue({
      url: "data:image/png;base64,aW1hZ2U=",
      width: 10,
      height: 20,
    });
    let activeRunId = "run-1";
    const definition = createScreenshotCanvasToolDefinition({
      localInstance,
      documentAccess: {
        authorize: async (context, canvasId, operation) => {
          if (context.runId !== activeRunId)
            throw new Error("画布任务或运行授权已改变，请重新提交。");
          return documentAccess.authorize(context, canvasId, operation);
        },
      },
      connectionManager,
      projectFiles: { prepareWrite },
      blob: {
        registerNamespace: () => {},
        resolveNamespace: () => null,
        bucket: () => ({
          upload,
          resolveUrl: async () => "https://local.test/image.png",
          isPublic: async () => false,
          getPublicUrl: () => "",
          createSignedUrl: async () => "",
          createSignedUrls: async () => [],
          download: async () => new Uint8Array(),
          copy: async () => {},
          remove: async () => {},
        }),
      },
    });
    const context: ToolExecutionContext = {
      actor: ACTOR,
      instanceId: INSTANCE_ID,
      canvasId: CANVAS_ID,
      scopeHandle: await scopes.openTask(ACTOR, TASK_ID),
      runId: "run-1",
      workContext: { preset: "design", canvasId: CANVAS_ID },
    };
    return {
      upload,
      prepareWrite,
      rpc,
      revoke: () => {
        activeRunId = "other-run";
      },
      execute: () => definition.execute({ mode: "full" }, context),
    };
  }
  it("拒绝布尔回执且不登记或写入文件", async () => {
    const f = await fixture();
    f.rpc.mockResolvedValue(true);
    await expect(f.execute()).rejects.toThrow("画布截图失败");
    expect(f.prepareWrite).not.toHaveBeenCalled();
    expect(f.upload).not.toHaveBeenCalled();
  });
  it("登记真实 Task 并返回短文件引用，不返回 dataURL", async () => {
    const f = await fixture();
    const result = JSON.parse(String(await f.execute()));
    expect(f.prepareWrite).toHaveBeenCalledWith(
      ACTOR,
      expect.objectContaining({
        target: { kind: "task", taskId: TASK_ID },
        mimeType: "image/png",
        writeFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
    expect(result).toMatchObject({
      screenshotUrl: "https://local.test/image.png",
      width: 10,
      height: 20,
    });
    expect(JSON.stringify(result)).not.toContain("data:image");
  });
  it("存储失败不能返回截图成功", async () => {
    const f = await fixture();
    f.upload.mockRejectedValue(new Error("disk unavailable"));
    await expect(f.execute()).rejects.toThrow("disk unavailable");
  });
  it("RPC 等待中更换 Run 后不发布文件", async () => {
    const f = await fixture();
    f.rpc.mockImplementation(async () => {
      f.revoke();
      return { url: "data:image/png;base64,aW1hZ2U=", width: 10, height: 20 };
    });
    await expect(f.execute()).rejects.toThrow(
      "画布截图失败：画布任务或运行授权已改变",
    );
    expect(f.prepareWrite).not.toHaveBeenCalled();
    expect(f.upload).not.toHaveBeenCalled();
  });
});

describe("connect 端口校验、nodeTools 与 trigger_node", () => {
  it("inspect_canvas 返回内置节点端口规范", async () => {
    const output = await invokeInspect(
      repo({ findById: async () => canvasRow([rect("t1", 0, 0)]) }),
      { canvasId: CANVAS_ID },
    );
    expect(output.nodePorts.text.outputs[0].id).toBe("text");
  });

  it("connect 自动推导合法句柄并拦截端口不存在、类型不兼容与单边占用", async () => {
    const savedDocs: Array<{ edges: Array<Record<string, unknown>> }> = [];
    const nodes = [
      rect("txt1", 0, 0),
      rect("txt2", 0, 120),
      {
        id: "aud1",
        type: "audio",
        position: { x: 0, y: 240 },
        data: {},
      },
      {
        id: "igen1",
        type: "image-gen",
        position: { x: 320, y: 0 },
        data: {},
      },
    ];
    const row = canvasRow(nodes);
    const output = await invokeManipulate(
      repo({
        findById: async () => row,
        saveContent: async (_i, _c, content) => {
          savedDocs.push(
            canvasContentSchema.parse(content) as unknown as {
              edges: Array<Record<string, unknown>>;
            },
          );
          return 1;
        },
      }),
      {
        operations: [
          // 省略句柄时自动推导 text:text -> image-gen:prompt
          { action: "connect", source: "txt1", target: "igen1" },
          // 单输入口 prompt 已被占用 → SINGLE_INPUT_OCCUPIED
          {
            action: "connect",
            source: "txt2",
            source_handle: "text",
            target: "igen1",
            target_handle: "prompt",
          },
          // 不存在的端口名 → 拒绝
          {
            action: "connect",
            source: "txt1",
            source_handle: "nonexistent",
            target: "igen1",
            target_handle: "refs",
          },
          // 不兼容类型 audio -> image-gen:refs → 拒绝
          {
            action: "connect",
            source: "aud1",
            source_handle: "audio",
            target: "igen1",
            target_handle: "refs",
          },
        ],
      },
    );

    expect(output.applied).toBe(1);
    expect(output.errors).toHaveLength(3);
    expect(output.errors[0]).toContain("SINGLE_INPUT_OCCUPIED");
    expect(output.errors[1]).toContain('output port "nonexistent" not found');
    expect(output.errors[2]).toContain("incompatible port types");
    expect(savedDocs[0]?.edges).toHaveLength(1);
    expect(savedDocs[0]?.edges[0]).toMatchObject({
      source: "txt1",
      sourceHandle: "text",
      target: "igen1",
      targetHandle: "prompt",
      dataType: "text",
    });
  });

  it("trigger_node 未连接画布时立即 fail-fast 且不写入 queued 死状态", async () => {
    const saveContent = vi.fn(async () => 1);
    const connectionManager = new ConnectionManager();
    const definition = createManipulateCanvasToolDefinition({
      localInstance,
      documentAccess,
      connectionManager,
      canvasService: canvasService(
        repo({
          findById: async () =>
            canvasRow([
              {
                id: "igen1",
                type: "image-gen",
                position: { x: 0, y: 0 },
                data: { status: "idle" },
              },
            ]),
          saveContent,
        }),
      ),
    });

    const raw = await definition.execute(
      {
        operations: [
          { action: "trigger_node", node_id: "igen1", prompt: "cyberpunk" },
        ],
      },
      {
        actor: ACTOR,
        instanceId: INSTANCE_ID,
        canvasId: CANVAS_ID,
        scopeHandle: await scopes.openTask(ACTOR, TASK_ID),
        runId: "run-1",
        workContext: { preset: "design", canvasId: CANVAS_ID },
      },
    );
    const parsed = JSON.parse(String(raw));
    expect(parsed.error).toBe("trigger_failed");
    expect(parsed.message).toContain("目标画布未连接");
    expect(saveContent).not.toHaveBeenCalled();
  });

  it("trigger_node 连接存在时通过 canvas.invoke_node_tool 真实派发执行", async () => {
    const connectionManager = new ConnectionManager();
    const rpc = vi.spyOn(connectionManager, "rpcCanvas").mockResolvedValue({
      ok: true,
      nodeId: "igen1",
      nodeType: "image-gen",
      toolName: "generate",
      result: { jobId: "job-99" },
    });
    const definition = createManipulateCanvasToolDefinition({
      localInstance,
      documentAccess,
      connectionManager,
      canvasService: canvasService(
        repo({
          findById: async () =>
            canvasRow([
              {
                id: "igen1",
                type: "image-gen",
                position: { x: 0, y: 0 },
                data: { status: "idle" },
              },
            ]),
        }),
      ),
    });

    const raw = await definition.execute(
      {
        operations: [
          { action: "trigger_node", node_id: "igen1", prompt: "cyberpunk" },
        ],
      },
      {
        actor: ACTOR,
        instanceId: INSTANCE_ID,
        canvasId: CANVAS_ID,
        scopeHandle: await scopes.openTask(ACTOR, TASK_ID),
        runId: "run-1",
        workContext: { preset: "design", canvasId: CANVAS_ID },
      },
    );
    const parsed = JSON.parse(String(raw));
    expect(parsed.success).toBe(true);
    expect(rpc).toHaveBeenCalledWith(
      INSTANCE_ID,
      CANVAS_ID,
      "canvas.invoke_node_tool",
      {
        nodeId: "igen1",
        toolName: "generate",
        taskId: TASK_ID,
        expectedRevision: "0".repeat(64),
        enqueueOnly: true,
        args: { prompt: "cyberpunk", enqueueOnly: true },
      },
      30_000,
    );
    expect(parsed.triggerResults).toHaveLength(1);
  });

  it("trigger_node 在同批修改画布后透传保存后的 expectedRevision 与 taskId", async () => {
    const connectionManager = new ConnectionManager();
    const rpc = vi.spyOn(connectionManager, "rpcCanvas").mockResolvedValue({
      ok: true,
      nodeId: "igen1",
      nodeType: "image-gen",
      toolName: "generate",
      result: { jobId: "job-100" },
    });
    const definition = createManipulateCanvasToolDefinition({
      localInstance,
      documentAccess,
      connectionManager,
      canvasService: canvasService(
        repo({
          findById: async () =>
            canvasRow([
              {
                id: "igen1",
                type: "image-gen",
                position: { x: 0, y: 0 },
                data: { status: "idle" },
              },
            ]),
        }),
      ),
    });

    const raw = await definition.execute(
      {
        operations: [
          { action: "update_node", element_id: "igen1", prompt: "updated" },
          { action: "trigger_node", node_id: "igen1" },
        ],
      },
      {
        actor: ACTOR,
        instanceId: INSTANCE_ID,
        canvasId: CANVAS_ID,
        scopeHandle: await scopes.openTask(ACTOR, TASK_ID),
        runId: "run-1",
        workContext: { preset: "design", canvasId: CANVAS_ID },
      },
    );
    const parsed = JSON.parse(String(raw));
    expect(parsed.success).toBe(true);
    expect(rpc).toHaveBeenCalledWith(
      INSTANCE_ID,
      CANVAS_ID,
      "canvas.invoke_node_tool",
      {
        nodeId: "igen1",
        toolName: "generate",
        taskId: TASK_ID,
        expectedRevision: "1".repeat(64),
        enqueueOnly: true,
        args: { enqueueOnly: true },
      },
      30_000,
    );
  });

  it("trigger_node 对 previs3d 节点默认派发 render_storyboard_frames 工具", async () => {
    const connectionManager = new ConnectionManager();
    const rpc = vi.spyOn(connectionManager, "rpcCanvas").mockResolvedValue({
      ok: true,
      nodeId: "p3d-1",
      nodeType: "previs3d",
      toolName: "render_storyboard_frames",
      result: { frames: [] },
    });
    const definition = createManipulateCanvasToolDefinition({
      localInstance,
      documentAccess,
      connectionManager,
      canvasService: canvasService(
        repo({
          findById: async () =>
            canvasRow([
              {
                id: "p3d-1",
                type: "previs3d",
                position: { x: 0, y: 0 },
                data: { status: "idle" },
              },
            ]),
        }),
      ),
    });

    const raw = await definition.execute(
      {
        operations: [{ action: "trigger_node", node_id: "p3d-1" }],
      },
      {
        actor: ACTOR,
        instanceId: INSTANCE_ID,
        canvasId: CANVAS_ID,
        scopeHandle: await scopes.openTask(ACTOR, TASK_ID),
        runId: "run-1",
        workContext: { preset: "design", canvasId: CANVAS_ID },
      },
    );
    const parsed = JSON.parse(String(raw));
    expect(parsed.success).toBe(true);
    expect(rpc).toHaveBeenCalledWith(
      INSTANCE_ID,
      CANVAS_ID,
      "canvas.invoke_node_tool",
      {
        nodeId: "p3d-1",
        toolName: "render_storyboard_frames",
        taskId: TASK_ID,
        expectedRevision: "0".repeat(64),
        enqueueOnly: true,
      },
      30_000,
    );
  });

  it("image 节点包含 annotated 输出端口并可连接到 image-gen.refs", async () => {
    const output = await invokeManipulate(
      repo({
        findById: async () =>
          canvasRow([
            {
              id: "img1",
              type: "image",
              position: { x: 0, y: 0 },
              data: { label: "参考图" },
            },
            {
              id: "igen1",
              type: "image-gen",
              position: { x: 400, y: 0 },
              data: { label: "生图" },
            },
          ]),
      }),
      {
        operations: [
          {
            action: "connect",
            source: "img1",
            target: "igen1",
            source_handle: "annotated",
            target_handle: "refs",
          },
        ],
      },
    );
    expect(output.success).toBe(true);
    expect(output.applied).toBe(1);
    expect(output.errors).toBeUndefined();
  });

  it("get_node_tools 与 invoke_node_tool 通过 WS RPC 桥接画布节点工具", async () => {
    const connectionManager = new ConnectionManager();
    const rpc = vi
      .spyOn(connectionManager, "rpcCanvas")
      .mockResolvedValueOnce({
        tools: [{ nodeType: "image-gen", name: "generate" }],
      })
      .mockResolvedValueOnce({
        ok: true,
        nodeId: "igen1",
        nodeType: "image-gen",
        toolName: "generate",
        result: { jobId: "job-1" },
      });

    const getTool = createGetNodeToolsToolDefinition({
      connectionManager,
      localInstance,
      documentAccess,
    });
    const invokeTool = createInvokeNodeToolDefinition({
      connectionManager,
      localInstance,
      documentAccess,
    });
    const execCtx: ToolExecutionContext = {
      actor: ACTOR,
      instanceId: INSTANCE_ID,
      canvasId: CANVAS_ID,
      scopeHandle: await scopes.openTask(ACTOR, TASK_ID),
      runId: "run-1",
      workContext: { preset: "design", canvasId: CANVAS_ID },
    };

    const listRes = JSON.parse(
      String(await getTool.execute({ node_type: "image-gen" }, execCtx)),
    );
    expect(listRes.tools).toHaveLength(1);
    expect(rpc).toHaveBeenNthCalledWith(
      1,
      INSTANCE_ID,
      CANVAS_ID,
      "canvas.get_node_tools",
      { nodeType: "image-gen" },
      30_000,
    );

    const invokeRes = JSON.parse(
      String(
        await invokeTool.execute(
          {
            node_id: "igen1",
            tool_name: "generate",
            args: { prompt: "sunset" },
          },
          execCtx,
        ),
      ),
    );
    expect(invokeRes.ok).toBe(true);
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      INSTANCE_ID,
      CANVAS_ID,
      "canvas.invoke_node_tool",
      {
        nodeId: "igen1",
        toolName: "generate",
        taskId: TASK_ID,
        enqueueOnly: true,
        args: { prompt: "sunset", enqueueOnly: true },
      },
      30_000,
    );
  });

  it("invoke_node_tool 签发短生命期 rpcGrantId 并在 RPC 完成后立即撤销且不回流到模型输出", async () => {
    const connectionManager = new ConnectionManager();
    const rpcGrantRegistry = createCanvasRpcGrantRegistry({
      executionScopes: scopes,
    });
    let observedGrantInsideRpc: string | undefined;
    vi.spyOn(connectionManager, "rpcCanvas").mockImplementation(
      async (_instanceId, _canvasId, _method, params) => {
        const typed = params as { rpcGrantId?: string };
        observedGrantInsideRpc = typed.rpcGrantId;
        expect(typeof observedGrantInsideRpc).toBe("string");
        const verified = await rpcGrantRegistry.verify(
          observedGrantInsideRpc as string,
          INSTANCE_ID,
        );
        expect(verified.taskId).toBe(TASK_ID);
        expect(verified.runId).toBe("run-1");
        expect(verified.expectedScopeGeneration).toBe(1);
        return { ok: true, result: { jobId: "job-grant-1" } };
      },
    );

    const invokeTool = createInvokeNodeToolDefinition({
      connectionManager,
      localInstance,
      documentAccess,
      rpcGrantRegistry,
    });

    const raw = String(
      await invokeTool.execute(
        { node_id: "igen1", tool_name: "generate", args: { prompt: "grant" } },
        {
          actor: ACTOR,
          instanceId: INSTANCE_ID,
          canvasId: CANVAS_ID,
          scopeHandle: await scopes.openTask(ACTOR, TASK_ID),
          runId: "run-1",
          workContext: { preset: "design", canvasId: CANVAS_ID },
        },
      ),
    );

    expect(observedGrantInsideRpc).toBeDefined();
    expect(raw).not.toContain(observedGrantInsideRpc as string);
    await expect(
      rpcGrantRegistry.verify(observedGrantInsideRpc as string, INSTANCE_ID),
    ).rejects.toThrow("授权不存在或已失效");
  });
});

describe("批量创作编排：ref_id、reorder_refs、局部 auto_layout 与 inspect_canvas 增强", () => {
  it("ref_id 同批创建并互连、更新、分组并返还 refMap，重复 ref_id 被拦截", async () => {
    const savedDocs: Array<ReturnType<typeof canvasContentSchema.parse>> = [];
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow([]),
        saveContent: async (_i, _c, content) => {
          savedDocs.push(canvasContentSchema.parse(content));
          return 1;
        },
      }),
      {
        operations: [
          {
            action: "add_node",
            ref_id: "script",
            node_type: "text",
            label: "剧本",
            text: "第1集开场",
            params: { textType: "script" },
          },
          {
            action: "add_node",
            ref_id: "hero",
            node_type: "image",
            label: "主角资产",
          },
          {
            action: "add_node",
            ref_id: "shot1",
            node_type: "image-gen",
            label: "镜头1",
          },
          {
            action: "connect",
            source: "script",
            target: "shot1",
          },
          {
            action: "connect",
            source: "hero",
            target: "shot1",
          },
          {
            action: "update_node",
            node_id: "shot1",
            prompt: "{{ref 1}} 特写镜头",
          },
          {
            action: "group",
            ref_id: "scene_group",
            node_ids: ["script", "hero", "shot1"],
            label: "场景1",
          },
          {
            action: "add_node",
            ref_id: "hero",
            node_type: "image",
            label: "重复引用",
          },
        ],
      },
    );

    expect(output.success).toBe(true);
    expect(output.errors).toEqual(['[skip] duplicate ref_id "hero"']);
    expect(output.refMap).toEqual({
      script: output.createdIds.op_0,
      hero: output.createdIds.op_1,
      shot1: output.createdIds.op_2,
      scene_group: output.createdIds.op_6,
    });

    const doc = savedDocs[0];
    expect(doc).toBeDefined();
    expect(doc?.nodes).toHaveLength(4);
    expect(doc?.edges).toHaveLength(2);
    expect(doc?.edges[0]).toMatchObject({
      source: output.refMap.script,
      target: output.refMap.shot1,
      sourceHandle: "text",
      targetHandle: "prompt",
    });
    expect(doc?.edges[1]).toMatchObject({
      source: output.refMap.hero,
      target: output.refMap.shot1,
      sourceHandle: "image",
      targetHandle: "refs",
    });
    const shotNode = doc?.nodes.find((n) => n.id === output.refMap.shot1);
    expect(shotNode?.data.params?.prompt).toBe("{{ref 1}} 特写镜头");
    expect(shotNode?.parentId).toBe(output.refMap.scene_group);
  });

  it("reorder_refs 按 edge_ids 重排入边 order，未列出入边保持原相对顺序", async () => {
    const savedDocs: Array<ReturnType<typeof canvasContentSchema.parse>> = [];
    const nodes = [
      { id: "img1", type: "image", position: { x: 0, y: 0 }, data: {} },
      { id: "img2", type: "image", position: { x: 0, y: 100 }, data: {} },
      { id: "img3", type: "image", position: { x: 0, y: 200 }, data: {} },
      { id: "igen", type: "image-gen", position: { x: 400, y: 0 }, data: {} },
    ];
    const edges = [
      {
        id: "e1",
        source: "img1",
        sourceHandle: "image",
        target: "igen",
        targetHandle: "refs",
        order: 0,
        kind: "data",
      },
      {
        id: "e2",
        source: "img2",
        sourceHandle: "image",
        target: "igen",
        targetHandle: "refs",
        order: 1,
        kind: "data",
      },
      {
        id: "e3",
        source: "img3",
        sourceHandle: "image",
        target: "igen",
        targetHandle: "refs",
        order: 2,
        kind: "data",
      },
    ];
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow(nodes, edges),
        saveContent: async (_i, _c, content) => {
          savedDocs.push(canvasContentSchema.parse(content));
          return 1;
        },
      }),
      {
        operations: [
          {
            action: "reorder_refs",
            target_id: "missing-node",
            edge_ids: ["e3"],
          },
          {
            action: "reorder_refs",
            target_id: "igen",
            edge_ids: ["e3", "e1"],
          },
        ],
      },
    );

    expect(output.success).toBe(true);
    expect(output.applied).toBe(1);
    expect(output.errors).toEqual(["[skip] node missing-node not found"]);
    const orderById = Object.fromEntries(
      (savedDocs[0]?.edges ?? []).map((e) => [e.id, e.order]),
    );
    expect(orderById).toEqual({ e3: 0, e1: 1, e2: 2 });
  });

  it("auto_layout 支持按 group_id 排布组内子节点而不影响组外节点", async () => {
    const savedDocs: Array<ReturnType<typeof canvasContentSchema.parse>> = [];
    const nodes = [
      {
        id: "grp1",
        type: "group",
        position: { x: 100, y: 100 },
        size: { width: 400, height: 300 },
        data: { label: "组1" },
      },
      {
        id: "c1",
        type: "text",
        parentId: "grp1",
        extent: "parent",
        position: { x: 300, y: 200 },
        size: { width: 120, height: 80 },
        data: {},
      },
      {
        id: "c2",
        type: "image-gen",
        parentId: "grp1",
        extent: "parent",
        position: { x: 10, y: 10 },
        size: { width: 140, height: 100 },
        data: {},
      },
      {
        id: "outside",
        type: "text",
        position: { x: 999, y: 888 },
        size: { width: 100, height: 60 },
        data: {},
      },
    ];
    const edges = [
      {
        id: "e1",
        source: "c1",
        sourceHandle: "text",
        target: "c2",
        targetHandle: "prompt",
        order: 0,
        kind: "data",
      },
    ];
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow(nodes, edges),
        saveContent: async (_i, _c, content) => {
          savedDocs.push(canvasContentSchema.parse(content));
          return 1;
        },
      }),
      { operations: [{ action: "auto_layout", group_id: "grp1" }] },
    );

    expect(output.success).toBe(true);
    const byId = new Map((savedDocs[0]?.nodes ?? []).map((n) => [n.id, n]));
    expect(byId.get("c1")?.position).toEqual({ x: 40, y: 40 });
    expect(byId.get("c2")?.position).toEqual({ x: 240, y: 40 });
    expect(byId.get("outside")?.position).toEqual({ x: 999, y: 888 });
    expect(byId.get("grp1")?.size?.width).toBeGreaterThanOrEqual(420);
  });

  it("auto_layout 支持按 node_ids 排布指定子集并保留子集起点", async () => {
    const savedDocs: Array<ReturnType<typeof canvasContentSchema.parse>> = [];
    const nodes = [
      {
        id: "n1",
        type: "text",
        position: { x: 500, y: 300 },
        size: { width: 100, height: 60 },
        data: {},
      },
      {
        id: "n2",
        type: "image-gen",
        position: { x: 200, y: 150 },
        size: { width: 120, height: 80 },
        data: {},
      },
      {
        id: "other",
        type: "text",
        position: { x: 20, y: 30 },
        size: { width: 100, height: 60 },
        data: {},
      },
    ];
    const edges = [
      {
        id: "e1",
        source: "n1",
        sourceHandle: "text",
        target: "n2",
        targetHandle: "prompt",
        order: 0,
        kind: "data",
      },
    ];
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow(nodes, edges),
        saveContent: async (_i, _c, content) => {
          savedDocs.push(canvasContentSchema.parse(content));
          return 1;
        },
      }),
      { operations: [{ action: "auto_layout", node_ids: ["n1", "n2"] }] },
    );

    expect(output.success).toBe(true);
    const byId = new Map((savedDocs[0]?.nodes ?? []).map((n) => [n.id, n]));
    expect(byId.get("n1")?.position).toEqual({ x: 200, y: 150 });
    expect(byId.get("n2")?.position).toEqual({ x: 380, y: 150 });
    expect(byId.get("other")?.position).toEqual({ x: 20, y: 30 });
  });

  it("inspect_canvas 输出按 order 排序的 referenceBindings 与 assetInventory 分类统计", async () => {
    const nodes = [
      {
        id: "script1",
        type: "text",
        position: { x: 0, y: 0 },
        data: { label: "分集剧本" },
      },
      {
        id: "img1",
        type: "image",
        position: { x: 0, y: 100 },
        data: { label: "角色A" },
      },
      {
        id: "img2",
        type: "image",
        position: { x: 0, y: 200 },
        data: { label: "场景B" },
      },
      {
        id: "vid1",
        type: "video",
        position: { x: 0, y: 300 },
        data: { label: "片段1" },
      },
      {
        id: "aud1",
        type: "audio",
        position: { x: 0, y: 400 },
        data: { label: "旁白1" },
      },
      {
        id: "igen1",
        type: "image-gen",
        position: { x: 300, y: 100 },
        data: { label: "镜头1" },
      },
      {
        id: "hidden-img",
        type: "image",
        hidden: true,
        position: { x: 0, y: 500 },
        data: { label: "已隐藏" },
      },
    ];
    const edges = [
      {
        id: "e-scene",
        source: "img2",
        sourceHandle: "image",
        target: "igen1",
        targetHandle: "refs",
        order: 2,
        kind: "data",
      },
      {
        id: "e-char",
        source: "img1",
        sourceHandle: "image",
        target: "igen1",
        targetHandle: "refs",
        order: 0,
        kind: "data",
      },
    ];
    const output = await invokeInspect(
      repo({ findById: async () => canvasRow(nodes, edges) }),
      { canvasId: CANVAS_ID },
    );

    expect(output.assetInventory).toEqual({
      scripts: {
        count: 1,
        items: [{ id: "script1", type: "text", label: "分集剧本" }],
      },
      images: {
        count: 2,
        items: [
          { id: "img1", type: "image", label: "角色A" },
          { id: "img2", type: "image", label: "场景B" },
        ],
      },
      videos: {
        count: 1,
        items: [{ id: "vid1", type: "video", label: "片段1" }],
      },
      audios: {
        count: 1,
        items: [{ id: "aud1", type: "audio", label: "旁白1" }],
      },
      generators: {
        count: 1,
        items: [{ id: "igen1", type: "image-gen", label: "镜头1" }],
      },
      categorized: {
        roles: [],
        scenes: [],
        items: [],
        styles: [],
      },
    });

    const igenSummary = output.nodes.find(
      (n: { id: string }) => n.id === "igen1",
    );
    expect(igenSummary.referenceBindings).toEqual([
      {
        ref: "{{ref 1}}",
        order: 0,
        edgeId: "e-char",
        sourceId: "img1",
        sourceLabel: "角色A",
        sourceType: "image",
      },
      {
        ref: "{{ref 2}}",
        order: 2,
        edgeId: "e-scene",
        sourceId: "img2",
        sourceLabel: "场景B",
        sourceType: "image",
      },
    ]);
  });

  it("inspect_canvas 支持长文本 text_offset / text_limit 无损分段续读", async () => {
    const longScript = `${"A".repeat(800)}${"B".repeat(800)}${"C".repeat(250)}`;
    const node = {
      id: "long-script",
      type: "text",
      position: { x: 0, y: 0 },
      data: { label: "长剧本", params: { text: longScript } },
    };

    const page1 = await invokeInspect(
      repo({ findById: async () => canvasRow([node]) }),
      { canvasId: CANVAS_ID },
      { node_id: "long-script", detail_level: "full" },
    );
    expect(page1.data.params.text).toBe(longScript.slice(0, 800));
    expect(page1.textPagination).toEqual({
      offset: 0,
      limit: 800,
      totalLength: 1850,
      hasMore: true,
      nextOffset: 800,
    });

    const page2 = await invokeInspect(
      repo({ findById: async () => canvasRow([node]) }),
      { canvasId: CANVAS_ID },
      {
        node_id: "long-script",
        text_offset: page1.textPagination.nextOffset,
        text_limit: 800,
      },
    );
    expect(page2.text).toBe(longScript.slice(800, 1600));
    expect(page2.textPagination).toEqual({
      offset: 800,
      limit: 800,
      totalLength: 1850,
      hasMore: true,
      nextOffset: 1600,
    });

    const page3 = await invokeInspect(
      repo({ findById: async () => canvasRow([node]) }),
      { canvasId: CANVAS_ID },
      {
        node_id: "long-script",
        text_offset: page2.textPagination.nextOffset,
        text_limit: 800,
      },
    );
    expect(page3.text).toBe(longScript.slice(1600));
    expect(page3.textPagination).toEqual({
      offset: 1600,
      limit: 800,
      totalLength: 1850,
      hasMore: false,
      nextOffset: null,
    });
    expect(page1.data.params.text + page2.text + page3.text).toBe(longScript);
  });

  it("auto_layout 显式传空 node_ids 时跳过，不触发全画布排版", async () => {
    const savedDocs: Array<{
      nodes: Array<{ id: string; position: { x: number; y: number } }>;
    }> = [];
    const nodes = [rect("a", 50, 80), rect("b", 400, 300)];
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow(nodes, []),
        saveContent: async (_i, _c, content) => {
          savedDocs.push(canvasContentSchema.parse(content));
          return 1;
        },
      }),
      { operations: [{ action: "auto_layout", node_ids: [] }] },
    );

    expect(output.errors).toEqual(["[skip] auto_layout: empty node_ids"]);
    expect(output.applied).toBe(0);
    const byId = new Map((savedDocs[0]?.nodes ?? []).map((n) => [n.id, n]));
    expect(byId.get("a")?.position).toEqual({ x: 50, y: 80 });
    expect(byId.get("b")?.position).toEqual({ x: 400, y: 300 });
  });

  it("auto_layout 拒绝混合不同 parentId 的 node_ids", async () => {
    const savedDocs: Array<{
      nodes: Array<{ id: string; position: { x: number; y: number } }>;
    }> = [];
    const nodes = [
      {
        id: "g1",
        type: "group",
        position: { x: 0, y: 0 },
        size: { width: 400, height: 300 },
        data: { label: "分组1" },
      },
      { ...rect("child", 20, 30), parentId: "g1" },
      rect("root", 500, 200),
    ];
    const output = await invokeManipulate(
      repo({
        findById: async () => canvasRow(nodes, []),
        saveContent: async (_i, _c, content) => {
          savedDocs.push(canvasContentSchema.parse(content));
          return 1;
        },
      }),
      { operations: [{ action: "auto_layout", node_ids: ["child", "root"] }] },
    );

    expect(output.errors).toEqual([
      "[skip] auto_layout: node_ids must share the same parentId",
    ]);
    expect(output.applied).toBe(0);
    const byId = new Map((savedDocs[0]?.nodes ?? []).map((n) => [n.id, n]));
    expect(byId.get("child")?.position).toEqual({ x: 20, y: 30 });
    expect(byId.get("root")?.position).toEqual({ x: 500, y: 200 });
  });

  it("reorder_refs 校验所有边属于目标节点且未列出的入边按 id 稳定排序", async () => {
    const savedDocs: Array<{
      edges: Array<{ id: string; order: number }>;
    }> = [];
    const nodes = [
      rect("s1", 0, 0),
      rect("s2", 0, 100),
      rect("s3", 0, 200),
      {
        id: "t1",
        type: "image-gen",
        position: { x: 300, y: 0 },
        data: { label: "目标" },
      },
      {
        id: "t2",
        type: "image-gen",
        position: { x: 300, y: 300 },
        data: { label: "其他目标" },
      },
    ];
    const edges = [
      {
        id: "e-b",
        source: "s1",
        sourceHandle: "text",
        target: "t1",
        targetHandle: "refs",
        order: 1,
        kind: "data",
      },
      {
        id: "e-a",
        source: "s2",
        sourceHandle: "text",
        target: "t1",
        targetHandle: "refs",
        order: 1,
        kind: "data",
      },
      {
        id: "e-c",
        source: "s3",
        sourceHandle: "text",
        target: "t1",
        targetHandle: "refs",
        order: 0,
        kind: "data",
      },
      {
        id: "e-foreign",
        source: "s1",
        sourceHandle: "text",
        target: "t2",
        targetHandle: "refs",
        order: 0,
        kind: "data",
      },
    ];

    // 传入不属于 t1 的边，应整条跳过且不做任何部分修改。
    const rejected = await invokeManipulate(
      repo({
        findById: async () => canvasRow(nodes, edges),
        saveContent: async (_i, _c, content) => {
          savedDocs.push(canvasContentSchema.parse(content));
          return 1;
        },
      }),
      {
        operations: [
          {
            action: "reorder_refs",
            target_id: "t1",
            edge_ids: ["e-c", "e-foreign"],
          },
        ],
      },
    );
    expect(rejected.errors).toEqual([
      "[skip] reorder_refs: edge not found on target (e-foreign)",
    ]);
    expect(rejected.applied).toBe(0);
    const rejectedOrders = Object.fromEntries(
      (savedDocs[0]?.edges ?? []).map((e) => [e.id, e.order]),
    );
    expect(rejectedOrders).toEqual({
      "e-b": 1,
      "e-a": 1,
      "e-c": 0,
      "e-foreign": 0,
    });

    // 合法重排时，未列出的同 order 入边按 edge.id localeCompare 稳定排序（e-a 在 e-b 前）。
    const reordered = await invokeManipulate(
      repo({
        findById: async () => canvasRow(nodes, edges),
        saveContent: async (_i, _c, content) => {
          savedDocs.push(canvasContentSchema.parse(content));
          return 1;
        },
      }),
      {
        operations: [
          {
            action: "reorder_refs",
            target_id: "t1",
            edge_ids: ["e-c"],
          },
        ],
      },
    );
    expect(reordered.applied).toBe(1);
    const reorderedOrders = Object.fromEntries(
      (savedDocs[1]?.edges ?? []).map((e) => [e.id, e.order]),
    );
    expect(reorderedOrders).toEqual({
      "e-c": 0,
      "e-a": 1,
      "e-b": 2,
      "e-foreign": 0,
    });
  });

  it("inspect_canvas 与画布入边排序一致，且 full 模式对 data.outputs.text.text 同步分页", async () => {
    const longScript = `${"甲".repeat(800)}${"乙".repeat(300)}`;
    const nodes = [
      rect("s1", 0, 0),
      rect("s2", 0, 100),
      {
        id: "t1",
        type: "text",
        position: { x: 300, y: 0 },
        data: {
          label: "剧本节点",
          params: { text: longScript },
          outputs: {
            text: { id: "t1:text", kind: "text", text: longScript },
          },
        },
      },
    ];
    const edges = [
      {
        id: "e-z",
        source: "s1",
        sourceHandle: "text",
        target: "t1",
        targetHandle: "in",
        order: 1,
        kind: "data",
      },
      {
        id: "e-a",
        source: "s2",
        sourceHandle: "text",
        target: "t1",
        targetHandle: "in",
        order: 1,
        kind: "data",
      },
    ];

    const inspected = await invokeInspect(
      repo({ findById: async () => canvasRow(nodes, edges) }),
      { canvasId: CANVAS_ID },
      { node_id: "t1", detail_level: "full", text_offset: 0, text_limit: 800 },
    );

    expect(
      inspected.referenceBindings.map((b: { edgeId: string }) => b.edgeId),
    ).toEqual(["e-a", "e-z"]);
    expect(inspected.incomingEdges.map((e: { id: string }) => e.id)).toEqual([
      "e-a",
      "e-z",
    ]);
    expect(inspected.data.params.text).toBe(longScript.slice(0, 800));
    expect(inspected.data.outputs.text.text).toBe(longScript.slice(0, 800));
    expect(inspected.textPagination).toEqual({
      offset: 0,
      limit: 800,
      totalLength: 1100,
      hasMore: true,
      nextOffset: 800,
    });
  });

  it("inspect_canvas assetInventory.categorized 按 role/scene/item/style 归类节点并忽略未分类与隐藏节点", async () => {
    const nodes = [
      {
        id: "char-1",
        type: "image",
        position: { x: 0, y: 0 },
        data: { label: "主角立绘", params: { assetCategory: "role" } },
      },
      {
        id: "scene-1",
        type: "image",
        position: { x: 300, y: 0 },
        data: { label: "雨夜巷口", params: { assetCategory: "scene" } },
      },
      {
        id: "item-1",
        type: "image",
        position: { x: 600, y: 0 },
        data: { label: "怀表道具", params: { assetCategory: "item" } },
      },
      {
        id: "style-1",
        type: "image",
        position: { x: 900, y: 0 },
        data: { label: "胶片色板", params: { assetCategory: "style" } },
      },
      {
        id: "media-1",
        type: "video",
        position: { x: 0, y: 300 },
        data: { label: "普通视频", params: { assetCategory: "media" } },
      },
      {
        id: "untagged-1",
        type: "image",
        position: { x: 300, y: 300 },
        data: { label: "未分类图" },
      },
      {
        id: "hidden-role",
        type: "image",
        hidden: true,
        position: { x: 600, y: 300 },
        data: { label: "隐藏角色", params: { assetCategory: "role" } },
      },
    ];

    const inspected = await invokeInspect(
      repo({ findById: async () => canvasRow(nodes, []) }),
      { canvasId: CANVAS_ID },
    );

    expect(inspected.assetInventory.categorized).toEqual({
      roles: [{ id: "char-1", type: "image", label: "主角立绘" }],
      scenes: [{ id: "scene-1", type: "image", label: "雨夜巷口" }],
      items: [{ id: "item-1", type: "image", label: "怀表道具" }],
      styles: [{ id: "style-1", type: "image", label: "胶片色板" }],
    });
  });

  it("manipulate_canvas 支持创建 motion 节点并与 text / image-gen 合法连线", async () => {
    const savedDocs: Array<{
      nodes: Array<{ id: string; type: string }>;
      edges: Array<{
        source: string;
        sourceHandle: string;
        target: string;
        targetHandle: string;
        dataType?: string;
      }>;
    }> = [];
    const output = await invokeManipulate(
      repo({
        findById: async () =>
          canvasRow([
            rect("brief-1", 0, 0),
            {
              id: "igen-1",
              type: "image-gen",
              position: { x: 260, y: 0 },
              data: { label: "主视觉" },
            },
          ]),
        saveContent: async (_i, _c, content) => {
          savedDocs.push(
            canvasContentSchema.parse(
              content,
            ) as unknown as (typeof savedDocs)[number],
          );
          return 1;
        },
      }),
      {
        operations: [
          {
            action: "add_node",
            ref_id: "m1",
            node_type: "motion",
            x: 620,
            y: 0,
            label: "片头动效",
            params: { templateId: "product-launch", durationSec: 5 },
          },
          {
            action: "connect",
            source: "brief-1",
            source_handle: "text",
            target: "m1",
            target_handle: "text",
          },
          {
            action: "connect",
            source: "igen-1",
            source_handle: "image",
            target: "m1",
            target_handle: "refs",
          },
          {
            action: "connect",
            source: "m1",
            source_handle: "image",
            target: "igen-1",
            target_handle: "refs",
          },
        ],
      },
    );

    expect(output.success).toBe(true);
    // 第 4 条边构成环路（igen-1 -> m1 -> igen-1），应被拦截；前 3 步全部成功。
    expect(output.applied).toBe(3);
    expect(output.errors).toHaveLength(1);
    expect(output.errors[0]).toContain("would create cycle");
    const saved = savedDocs[0];
    if (!saved) throw new Error("expected saved canvas doc");
    const motionNode = saved.nodes.find((n) => n.type === "motion");
    if (!motionNode) throw new Error("expected motion node");
    expect(saved.edges).toEqual([
      expect.objectContaining({
        source: "brief-1",
        sourceHandle: "text",
        target: motionNode.id,
        targetHandle: "text",
        dataType: "text",
      }),
      expect.objectContaining({
        source: "igen-1",
        sourceHandle: "image",
        target: motionNode.id,
        targetHandle: "refs",
        dataType: "image",
      }),
    ]);

    const inspected = await invokeInspect(
      repo({ findById: async () => canvasRow(saved.nodes, saved.edges) }),
      { canvasId: CANVAS_ID },
    );
    expect(inspected.nodePorts.motion).toEqual({
      type: "motion",
      inputs: [
        { id: "text", label: "文案输入", dataType: "text", multiple: false },
        { id: "refs", label: "视觉素材", dataType: "image", multiple: true },
      ],
      outputs: [
        { id: "image", label: "静帧快照", dataType: "image" },
        { id: "text", label: "Motion.md 配方", dataType: "text" },
      ],
      defaultTriggerTool: "export_motion_recipe",
    });
  });

  it("manipulate_canvas set_style_lock 支持写入与清除，且 inspect_canvas 透出 styleLock", async () => {
    let persisted = canvasRow([rect("ref-style", 0, 0)]);
    const repository = repo({
      findById: async () => persisted,
      saveContent: async (_i, _c, content) => {
        persisted = {
          ...persisted,
          content: canvasContentSchema.parse(content),
        };
        return 1;
      },
    });

    const initialInspect = await invokeInspect(repository, {
      canvasId: CANVAS_ID,
    });
    expect(initialInspect.styleLock).toBeNull();

    const setResult = await invokeManipulate(repository, {
      operations: [
        {
          action: "set_style_lock",
          style_lock: {
            presetName: "赛博霓虹电影",
            stylePrompt: "Cyberpunk neon cinema anamorphic lens",
            negativePrompt: "low detail watermark",
            aspectRatio: "16:9",
            referenceNodeId: "ref-style",
          },
        },
      ],
    });
    expect(setResult.success).toBe(true);
    expect(setResult.applied).toBe(1);

    const lockedInspect = await invokeInspect(repository, {
      canvasId: CANVAS_ID,
    });
    expect(lockedInspect.styleLock).toEqual({
      presetName: "赛博霓虹电影",
      stylePrompt: "Cyberpunk neon cinema anamorphic lens",
      negativePrompt: "low detail watermark",
      aspectRatio: "16:9",
      referenceNodeId: "ref-style",
    });

    const skipResult = await invokeManipulate(repository, {
      operations: [{ action: "set_style_lock" }],
    });
    expect(skipResult.errors).toEqual([
      "[skip] set_style_lock requires style_lock",
    ]);

    const clearResult = await invokeManipulate(repository, {
      operations: [{ action: "set_style_lock", style_lock: null }],
    });
    expect(clearResult.success).toBe(true);
    expect(clearResult.applied).toBe(1);

    const clearedInspect = await invokeInspect(repository, {
      canvasId: CANVAS_ID,
    });
    expect(clearedInspect.styleLock).toBeNull();
  });
});
