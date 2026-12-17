import { describe, expect, it } from "vitest";
import { createDemoHostAdapter } from "../src/adapter/demo-adapter.js";
import { createCanvasStore } from "../src/engine/store.js";
import { NodeActionDispatcher } from "../src/registry/dispatcher.js";
import { createNodeRegistry } from "../src/registry/node-registry.js";
import { createEmptyCanvasDocument } from "../src/schema/index.js";

describe("NodeRegistry, NodeActionDispatcher & DemoHostAdapter", () => {
  it("registers node types, rejects duplicates unless override is set, and lists tools", async () => {
    const registry = createNodeRegistry();
    registry.registerNodeType({
      type: "prompt",
      label: "Prompt",
      category: "input",
      inputs: [],
      outputs: [{ id: "text", dataType: "text" }],
      tools: [
        {
          descriptor: {
            nodeType: "prompt",
            name: "rewrite",
            description: "Rewrite prompt",
            parameters: {
              type: "object",
              properties: { prompt: { type: "string" } },
              required: ["prompt"],
            },
          },
          async execute({ node, args, store }) {
            store.getState().dispatch({
              type: "updateNode",
              nodeId: node.id,
              patch: { params: { prompt: args.prompt } },
            });
            return { updated: args.prompt };
          },
        },
      ],
    });

    expect(() =>
      registry.registerNodeType({
        type: "prompt",
        label: "Duplicate",
        category: "input",
        inputs: [],
        outputs: [],
      }),
    ).toThrow();

    expect(registry.getNodeTools("prompt")).toHaveLength(1);
    expect(registry.getNodeTools()).toHaveLength(1);

    const store = createCanvasStore({ registry });
    store.getState().dispatch({
      type: "addNode",
      node: {
        id: "p1",
        type: "prompt",
        position: { x: 0, y: 0 },
        data: {},
      },
    });

    const dispatcher = new NodeActionDispatcher(store, registry);
    const missingArg = await dispatcher.dispatchTool({
      nodeId: "p1",
      toolName: "rewrite",
      args: {},
    });
    expect(missingArg.ok).toBe(false);
    if (!missingArg.ok) expect(missingArg.code).toBe("INVALID_TOOL_ARGS");

    const missingTool = await dispatcher.dispatchTool({
      nodeId: "p1",
      toolName: "unknown",
    });
    expect(missingTool.ok).toBe(false);
    if (!missingTool.ok) expect(missingTool.code).toBe("TOOL_NOT_FOUND");

    const okRes = await dispatcher.dispatchTool({
      nodeId: "p1",
      toolName: "rewrite",
      args: { prompt: "Sunlit mountain lake" },
    });
    expect(okRes.ok).toBe(true);
    expect(store.getState().document.nodes[0]?.data.params?.prompt).toBe(
      "Sunlit mountain lake",
    );
  });

  it("provides full in-memory storage, assets, models, generation, aiText & mediaProcess in demo adapter", async () => {
    const adapter = createDemoHostAdapter();
    const doc = createEmptyCanvasDocument({ id: "c-demo", title: "Demo" });

    await adapter.storage.saveDocument("c-demo", doc);
    const loaded = await adapter.storage.loadDocument("c-demo");
    expect(loaded?.title).toBe("Demo");
    expect((await adapter.storage.listDocuments?.()) ?? []).toHaveLength(1);

    const uploaded = await adapter.assets.uploadAsset({
      canvasId: "c-demo",
      nodeId: "n1",
      fileName: "ref.png",
      mimeType: "image/png",
      data: new Uint8Array([1, 2, 3]),
    });
    expect(await adapter.assets.resolveAssetUrl(uploaded.assetId)).toBe(
      uploaded.url,
    );
    await adapter.assets.deleteAsset?.(uploaded.assetId);
    await expect(
      adapter.assets.resolveAssetUrl(uploaded.assetId),
    ).rejects.toThrow();

    const imageModels = await adapter.models.listModels("image");
    const firstModel = imageModels[0];
    expect(firstModel).toBeDefined();
    if (!firstModel) return;

    const { jobId } = await adapter.generation.submitGeneration({
      canvasId: "c-demo",
      nodeId: "n1",
      modality: "image",
      modelId: firstModel.id,
      prompt: "Cyberpunk cafe",
    });
    const status = await adapter.generation.getGenerationStatus(jobId);
    expect(status.status).toBe("succeeded");
    expect(status.outputs?.image?.url).toContain("data:image/svg+xml");

    const refined = await adapter.aiText?.complete({ prompt: "Neon sign" });
    expect(refined?.text).toContain("Neon sign");

    const scenes = await adapter.mediaProcess?.detectScenes?.({
      sourceUrl: "demo://clip.mp4",
    });
    expect(scenes?.length).toBe(2);
  });
});
