import { createDemoHostAdapter } from "@kenfut/canvas/adapter";
import { createCanvasStore } from "@kenfut/canvas/engine";
import {
  createNodeRegistry,
  NodeActionDispatcher,
} from "@kenfut/canvas/registry";
import { describe, expect, it } from "vitest";
import {
  exportStoryboardToCanvas,
  PREVIS3D_NODE_TYPE,
  readSceneFromNode,
  registerPrevis3DNode,
} from "../src/node/index.js";
import { createDefaultPrevis3DScene } from "../src/schema/index.js";

describe("registerPrevis3DNode & nodeTools execution", () => {
  it("registers previs3d node type and rejects duplicates unless override is set", () => {
    const registry = createNodeRegistry();
    registerPrevis3DNode(registry);

    const def = registry.getNodeType(PREVIS3D_NODE_TYPE);
    expect(def).toBeDefined();
    expect(def?.tools?.map((t) => t.descriptor.name)).toEqual([
      "set_scene_layout",
      "add_camera",
      "update_camera",
      "render_storyboard_frames",
      "export_edl",
    ]);

    expect(() => registerPrevis3DNode(registry)).toThrow(/already registered/);
    expect(() =>
      registerPrevis3DNode(registry, { override: true }),
    ).not.toThrow();
  });

  it("executes all previs3d nodeTools and rejects invalid arguments", async () => {
    const registry = createNodeRegistry();
    registerPrevis3DNode(registry);

    const store = createCanvasStore({ registry });
    store.getState().dispatch({
      type: "addNode",
      node: {
        id: "previs-1",
        type: PREVIS3D_NODE_TYPE,
        position: { x: 40, y: 40 },
        size: { width: 320, height: 240 },
        data: {
          label: "Scene Previs",
          params: { scene: createDefaultPrevis3DScene() },
        },
      },
    });

    const dispatcher = new NodeActionDispatcher(store, registry);

    // 1. set_scene_layout
    const layoutRes = await dispatcher.dispatchTool({
      nodeId: "previs-1",
      toolName: "set_scene_layout",
      args: {
        title: "Rooftop Standoff",
        fps: 25,
      },
    });
    expect(layoutRes.ok).toBe(true);
    expect(
      readSceneFromNode(
        store.getState().document.nodes.find((n) => n.id === "previs-1"),
      ).title,
    ).toBe("Rooftop Standoff");

    // Invalid scene layout fails loudly
    const badLayout = await dispatcher.dispatchTool({
      nodeId: "previs-1",
      toolName: "set_scene_layout",
      args: { fps: -10 },
    });
    expect(badLayout.ok).toBe(false);

    // 2. add_camera (success + duplicate rejection)
    const addCamRes = await dispatcher.dispatchTool({
      nodeId: "previs-1",
      toolName: "add_camera",
      args: {
        id: "cam-cu",
        name: "Close Up",
        focalLengthMm: 85,
        shotSize: "CU",
        position: { x: 0.4, y: 1.65, z: 1.8 },
        target: { x: -1.1, y: 1.5, z: 0.2 },
        activate: true,
      },
    });
    expect(addCamRes.ok).toBe(true);
    if (addCamRes.ok) {
      expect(addCamRes.result.cameraCount).toBe(3);
      expect(addCamRes.result.activeCameraId).toBe("cam-cu");
    }

    const dupCamRes = await dispatcher.dispatchTool({
      nodeId: "previs-1",
      toolName: "add_camera",
      args: {
        id: "cam-cu",
        name: "Duplicate",
        position: { x: 1, y: 2, z: 3 },
        target: { x: 0, y: 1, z: 0 },
      },
    });
    expect(dupCamRes.ok).toBe(false);

    // 3. update_camera (success + not found rejection)
    const updateCamRes = await dispatcher.dispatchTool({
      nodeId: "previs-1",
      toolName: "update_camera",
      args: {
        cameraId: "cam-cu",
        patch: { focalLengthMm: 100 },
      },
    });
    expect(updateCamRes.ok).toBe(true);

    const missingCamRes = await dispatcher.dispatchTool({
      nodeId: "previs-1",
      toolName: "update_camera",
      args: {
        cameraId: "cam-missing",
        patch: { focalLengthMm: 50 },
      },
    });
    expect(missingCamRes.ok).toBe(false);

    // 4. render_storyboard_frames
    const renderRes = await dispatcher.dispatchTool({
      nodeId: "previs-1",
      toolName: "render_storyboard_frames",
      args: { width: 120, height: 68, includeFourView: true },
    });
    expect(renderRes.ok).toBe(true);
    if (renderRes.ok) {
      expect(renderRes.result.frameCount).toBe(2);
      expect(renderRes.result.fourView).toBeDefined();
    }
    const afterRenderNode = store
      .getState()
      .document.nodes.find((n) => n.id === "previs-1");
    expect(afterRenderNode?.data.outputs?.frames?.url).toMatch(
      /^data:image\/png;base64,/,
    );
    expect(afterRenderNode?.data.history?.length).toBe(1);

    // 5. export_edl
    const edlRes = await dispatcher.dispatchTool({
      nodeId: "previs-1",
      toolName: "export_edl",
    });
    expect(edlRes.ok).toBe(true);
    if (edlRes.ok) {
      expect(edlRes.result.edlText).toContain("TITLE: ROOFTOP STANDOFF");
      expect((edlRes.result.shots as unknown[]).length).toBe(2);
    }
  });

  it("exports storyboard image & text nodes onto KenFutCanvas even when image/text node types are pre-registered", async () => {
    const registry = createNodeRegistry();
    registerPrevis3DNode(registry);
    registry.registerNodeType({
      type: "image",
      label: "Image",
      category: "media",
      inputs: [{ id: "in", label: "In", dataType: "image", multiple: true }],
      outputs: [{ id: "image", label: "Image", dataType: "image" }],
    });
    registry.registerNodeType({
      type: "text",
      label: "Text",
      category: "input",
      inputs: [{ id: "in", label: "In", dataType: "text", multiple: false }],
      outputs: [{ id: "text", label: "Text", dataType: "text" }],
    });

    const store = createCanvasStore({ registry });
    store.getState().dispatch({
      type: "addNode",
      node: {
        id: "previs-export",
        type: PREVIS3D_NODE_TYPE,
        position: { x: 20, y: 20 },
        size: { width: 320, height: 240 },
        data: { params: { scene: createDefaultPrevis3DScene() } },
      },
    });

    const exported = await exportStoryboardToCanvas({
      store,
      registry,
      nodeId: "previs-export",
      width: 120,
      height: 68,
    });

    expect(exported.createdImageNodeIds).toHaveLength(2);
    expect(exported.edgeIds).toHaveLength(3);
    const doc = store.getState().document;
    expect(doc.nodes).toHaveLength(4); // previs + 2 image + 1 text
    expect(doc.edges).toHaveLength(3);
  });

  it("uploads rendered frame PNGs via adapter.assets.uploadAsset and omits duplicate metadata.frames dataUrl array", async () => {
    const registry = createNodeRegistry();
    registerPrevis3DNode(registry);
    const baseAdapter = createDemoHostAdapter();
    let seq = 0;
    const adapter = {
      ...baseAdapter,
      assets: {
        ...baseAdapter.assets,
        async uploadAsset(
          input: Parameters<typeof baseAdapter.assets.uploadAsset>[0],
        ) {
          seq += 1;
          return {
            assetId: `asset-${seq}`,
            url: `https://assets.example.test/${input.fileName}`,
            mimeType: input.mimeType,
            name: input.fileName,
          };
        },
      },
    };

    const store = createCanvasStore({ registry });
    store.getState().dispatch({
      type: "addNode",
      node: {
        id: "previs-upload",
        type: PREVIS3D_NODE_TYPE,
        position: { x: 20, y: 20 },
        size: { width: 320, height: 240 },
        data: { params: { scene: createDefaultPrevis3DScene() } },
      },
    });

    const exported = await exportStoryboardToCanvas({
      store,
      registry,
      adapter,
      nodeId: "previs-upload",
      width: 120,
      height: 68,
    });

    const doc = store.getState().document;
    const imageNode = doc.nodes.find(
      (n) => n.id === exported.createdImageNodeIds[0],
    );
    expect(imageNode?.data.outputs?.image?.url).toMatch(
      /^https:\/\/assets\.example\.test\//,
    );
    expect(imageNode?.data.outputs?.image?.assetId).toBe("asset-1");

    const previsNode = doc.nodes.find((n) => n.id === "previs-upload");
    expect(previsNode?.data.outputs?.frames?.url).toMatch(
      /^https:\/\/assets\.example\.test\//,
    );
    expect(
      (previsNode?.data.outputs?.frames?.metadata as Record<string, unknown>)
        ?.frames,
    ).toBeUndefined();
  });
});
