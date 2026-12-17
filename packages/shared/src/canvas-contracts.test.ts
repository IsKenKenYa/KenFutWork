import { describe, expect, it } from "vitest";
import {
  canvasContentSchema,
  canvasDocumentSchema,
  canvasNodeAssetUploadRequestSchema,
  createEmptyCanvasDocument,
} from "./canvas-contracts.js";

describe("canvas-contracts（KenFutCanvas 文档与节点资产契约）", () => {
  it("空文档与节点/连线默认字段解析正确", () => {
    const empty = createEmptyCanvasDocument({
      id: "canvas-1",
      title: "分镜板",
    });
    expect(canvasDocumentSchema.parse(empty)).toEqual({
      schemaVersion: 1,
      id: "canvas-1",
      title: "分镜板",
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: [],
      edges: [],
    });

    const parsed = canvasContentSchema.parse({
      schemaVersion: 1,
      viewport: { x: 10, y: -20, zoom: 1.25 },
      nodes: [
        {
          id: "n1",
          type: "image-gen",
          position: { x: 100, y: 200 },
        },
      ],
      edges: [
        {
          id: "e1",
          source: "n0",
          sourceHandle: "out",
          target: "n1",
          targetHandle: "ref",
        },
      ],
    });
    expect(parsed.nodes[0]?.data).toEqual({});
    expect(parsed.edges[0]?.order).toBe(0);
    expect(parsed.edges[0]?.kind).toBe("data");
  });

  it("拒绝旧 Excalidraw 结构与非法缩放值", () => {
    expect(
      canvasContentSchema.safeParse({
        elements: [],
        appState: {},
        files: {},
      }).success,
    ).toBe(false);

    expect(
      canvasContentSchema.safeParse({
        schemaVersion: 1,
        viewport: { x: 0, y: 0, zoom: 0 },
        nodes: [],
        edges: [],
      }).success,
    ).toBe(false);
  });

  it("节点资产上传请求要求非空 mimeType 与 contentBase64", () => {
    expect(
      canvasNodeAssetUploadRequestSchema.safeParse({
        mimeType: "image/png",
        contentBase64: "YQ==",
        filename: "frame.png",
      }).success,
    ).toBe(true);
    expect(
      canvasNodeAssetUploadRequestSchema.safeParse({
        mimeType: "",
        contentBase64: "YQ==",
      }).success,
    ).toBe(false);
  });
});
