import type { CanvasContent } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";

import {
  type CanvasContentStore,
  insertImageElement,
  insertVideoElement,
} from "./canvas-element-writer.js";

it("相同生成Job重复发布只创建一个节点，不复活用户删除或覆盖用户调整", async () => {
  let content: CanvasContent = {
    schemaVersion: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
  };
  let writes = 0;
  const store: CanvasContentStore = {
    readContent: async () => structuredClone(content),
    appendContent: async (_canvas, input) => {
      writes++;
      content = {
        ...content,
        nodes: [...content.nodes, ...(input.nodes ?? [])],
        edges: [...content.edges, ...(input.edges ?? [])],
      };
    },
  };
  const input = {
    canvasId: "canvas",
    insertionId: "job",
    objectPath: "file",
    width: 100,
    height: 200,
    mimeType: "image/png",
  };
  const first = await insertImageElement(store, input);
  const second = await insertImageElement(store, input);
  expect(second).toEqual(first);
  expect(writes).toBe(1);
  const node = content.nodes[0];
  if (!node) throw new Error("测试前置缺失");
  node.position.x = 999;
  node.hidden = true;
  expect(await insertImageElement(store, input)).toEqual(first);
  expect(writes).toBe(1);
  expect(content.nodes[0]).toMatchObject({
    position: { x: 999 },
    hidden: true,
  });
  await expect(
    insertImageElement(store, { ...input, objectPath: "different-source" }),
  ).rejects.toThrow("身份冲突");
});

it("同一视频Job的URL刷新不创建新节点，素材身份变化则拒绝", async () => {
  const content: CanvasContent = {
    schemaVersion: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
  };
  const store: CanvasContentStore = {
    readContent: async () => content,
    appendContent: async (_id, input) => {
      content.nodes.push(...(input.nodes ?? []));
    },
  };
  const input = {
    canvasId: "canvas",
    insertionId: "video-job",
    assetId: "asset",
    signedUrl: "http://file?sig=old",
    width: 640,
    height: 360,
    mimeType: "video/mp4",
  };
  const first = await insertVideoElement(store, input);
  expect(
    await insertVideoElement(store, {
      ...input,
      signedUrl: "http://file?sig=fresh",
    }),
  ).toEqual(first);
  expect(content.nodes).toHaveLength(1);
  await expect(
    insertVideoElement(store, { ...input, assetId: "other-asset" }),
  ).rejects.toThrow("身份冲突");
});

/**
 * 落画布必须走「原子追加」，不能「读-改-写」。
 * 回归锁：曾经是 read → append → writeContent(整份覆盖)，并发任务互相覆盖（丢节点）。
 */
function createRecordingStore(
  options: { content?: unknown; emptyContent?: boolean } = {},
) {
  const calls: Array<{ nodes: unknown[]; edges?: unknown[] }> = [];

  const store: CanvasContentStore = {
    async readContent() {
      if (options.emptyContent) {
        return null;
      }
      return (options.content ?? {
        schemaVersion: 1,
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          {
            id: "existing",
            type: "text",
            position: { x: 0, y: 0 },
            data: {},
          },
        ],
        edges: [],
      }) as CanvasContent;
    },
    async appendContent(_canvasId, input) {
      calls.push({
        nodes: [...(input.nodes ?? [])],
        ...(input.edges ? { edges: [...input.edges] } : {}),
      });
    },
  };

  return {
    calls,
    store,
  };
}

describe("画布节点写入器：原子追加", () => {
  it("图片：只追加新图片节点，不整份覆盖写", async () => {
    const recorder = createRecordingStore();

    const result = await insertImageElement(recorder.store, {
      canvasId: "canvas-1",
      height: 100,
      mimeType: "image/png",
      objectPath: "project-assets/canvas-1/a.png",
      width: 200,
    });

    expect(recorder.calls).toHaveLength(1);
    const appended = recorder.calls[0];
    if (!appended) {
      throw new Error("未记录到追加写调用");
    }
    expect(appended.nodes).toHaveLength(1);
    const createdNode = appended.nodes[0] as {
      id: string;
      type: string;
      data: { outputs?: { image?: { mimeType?: string; url?: string } } };
    };
    expect(createdNode.id).toBe(result.elementId);
    expect(createdNode.type).toBe("image");
    expect(createdNode.data.outputs?.image).toMatchObject({
      mimeType: "image/png",
      url: "oss://project-assets/project-assets/canvas-1/a.png",
    });
  });

  it("视频：只追加新视频节点，保留资源元信息", async () => {
    const recorder = createRecordingStore();

    await insertVideoElement(recorder.store, {
      canvasId: "canvas-1",
      height: 300,
      mimeType: "video/mp4",
      signedUrl: "http://127.0.0.1:3001/api/blobs/canvases/v.mp4?sig=x",
      width: 400,
      assetId: "video-asset",
      relativePath: "clips/video.mp4",
      assetVersion: "sha256-original",
    });

    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0]?.nodes).toHaveLength(1);
    expect(recorder.calls[0]?.edges).toBeUndefined();
    expect(recorder.calls[0]?.nodes[0]).toMatchObject({
      type: "video",
      data: {
        outputs: {
          video: {
            kind: "video",
            assetId: "video-asset",
            metadata: {
              assetId: "video-asset",
              relativePath: "clips/video.mp4",
              version: "sha256-original",
            },
          },
        },
      },
    });
  });

  it("显式位置优先于自动排布（两个并发落图里第二个可指定落点避免重叠）", async () => {
    const recorder = createRecordingStore();
    const placement = { height: 50, width: 60, x: 7, y: 9 };

    await insertVideoElement(
      recorder.store,
      {
        canvasId: "canvas-1",
        height: 300,
        mimeType: "video/mp4",
        signedUrl: "http://x/v.mp4",
        width: 400,
      },
      placement,
    );

    expect(recorder.calls[0]?.nodes[0]).toMatchObject({
      position: { x: 7, y: 9 },
    });
  });

  it("画布不存在时抛错且不写（读回 null 即中止）", async () => {
    const recorder = createRecordingStore({ emptyContent: true });
    // 读回 null → 写入器抛 Canvas not found
    await expect(
      insertImageElement(recorder.store, {
        canvasId: "missing",
        height: 10,
        mimeType: "image/png",
        objectPath: "x.png",
        width: 10,
      }),
    ).rejects.toThrow(/Canvas not found/);
    expect(recorder.calls).toHaveLength(0);
  });
});
