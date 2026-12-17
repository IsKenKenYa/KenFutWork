import { type CanvasStoreApi, findOpenPosition } from "@kenfut/canvas/engine";
import type { NodeRegistry } from "@kenfut/canvas/registry";
import type {
  CanvasCommand,
  CanvasEdge,
  CanvasNode,
} from "@kenfut/canvas/schema";
import {
  type EdlGenerationResult,
  generateEdl,
  Previs3DRenderer,
  type RenderedFrameResult,
} from "../renderer/index.js";
import {
  createDefaultPrevis3DScene,
  type Previs3DScene,
  previs3DSceneSchema,
} from "../schema/index.js";

export const PREVIS3D_NODE_TYPE = "previs3d";

export function readSceneFromNode(node: CanvasNode | undefined): Previs3DScene {
  if (!node) {
    return createDefaultPrevis3DScene();
  }
  const candidate =
    node.data.params?.scene !== undefined
      ? node.data.params.scene
      : node.data.scene;
  if (candidate === undefined) {
    return createDefaultPrevis3DScene();
  }
  const parsed = previs3DSceneSchema.safeParse(candidate);
  return parsed.success ? parsed.data : createDefaultPrevis3DScene();
}

export function writeSceneToNodeCommand(
  node: CanvasNode,
  scene: Previs3DScene,
): CanvasCommand {
  return {
    type: "updateNode",
    nodeId: node.id,
    patch: {
      params: {
        ...(node.data.params ?? {}),
        scene,
      },
    },
  };
}

function resolveTargetInputHandle(
  registry: NodeRegistry | undefined,
  targetNodeType: string,
  preferredDataType: "image" | "text",
): string | null {
  if (!registry) {
    return preferredDataType;
  }
  const def = registry.getNodeType(targetNodeType);
  if (!def) {
    return preferredDataType;
  }
  const compatible = def.inputs.find(
    (port) => port.dataType === preferredDataType || port.dataType === "any",
  );
  return compatible?.id ?? null;
}

export interface ExportStoryboardOptions {
  store: CanvasStoreApi;
  registry?: NodeRegistry;
  nodeId: string;
  scene?: Previs3DScene;
  renderer?: Previs3DRenderer;
  width?: number;
  height?: number;
}

export interface ExportStoryboardResult {
  createdImageNodeIds: string[];
  createdTextNodeId: string;
  edgeIds: string[];
  frames: RenderedFrameResult[];
  edl: EdlGenerationResult;
}

export function exportStoryboardToCanvas(
  options: ExportStoryboardOptions,
): ExportStoryboardResult {
  const { store, registry, nodeId } = options;
  const doc = store.getState().document;
  const sourceNode = doc.nodes.find((n) => n.id === nodeId);
  if (!sourceNode) {
    throw new Error(`Node "${nodeId}" not found.`);
  }

  const scene = options.scene ?? readSceneFromNode(sourceNode);
  const ownsRenderer = !options.renderer;
  const renderer = options.renderer ?? new Previs3DRenderer();

  try {
    const frames = renderer.renderAllShots(scene, {
      width: options.width ?? 480,
      height: options.height ?? 270,
    });
    const edl = generateEdl(scene);

    const commands: CanvasCommand[] = [];
    const createdImageNodeIds: string[] = [];
    const edgeIds: string[] = [];

    const baseX = sourceNode.position.x + (sourceNode.size?.width ?? 340) + 120;
    const baseY = sourceNode.position.y;
    const imageTargetHandle = resolveTargetInputHandle(
      registry,
      "image",
      "image",
    );
    const textTargetHandle = resolveTargetInputHandle(registry, "text", "text");
    const stamp = Date.now().toString(36);
    const workingDoc = structuredClone(doc);

    frames.forEach((frame, index) => {
      const shot = scene.shots.find((s) => s.id === frame.shotId);
      const camera = scene.cameras.find((c) => c.id === frame.cameraId);
      const imageNodeId = `${nodeId}-shot-${frame.shotNumber.toLowerCase()}-${stamp}-${index}`;
      const pos = findOpenPosition(workingDoc, {
        width: 240,
        height: 200,
        anchor: { x: baseX, y: baseY + index * 224 },
        columns: 2,
      });

      const imageNode: CanvasNode = {
        id: imageNodeId,
        type: "image",
        position: pos,
        size: { width: 240, height: 200 },
        data: {
          label: `${frame.shotNumber} ${shot?.title ?? camera?.name ?? "Shot"}`,
          status: "succeeded",
          params: {
            cameraId: frame.cameraId,
            shotId: frame.shotId,
            shotSize: camera?.shotSize ?? "MS",
            focalLengthMm: camera?.focalLengthMm ?? 35,
            prompt: shot?.actionNote ?? shot?.dialogue ?? "",
          },
          outputs: {
            image: {
              id: `${imageNodeId}-img`,
              kind: "image",
              url: frame.dataUrl,
              mimeType: "image/png",
              label: `${frame.shotNumber} ${camera?.shotSize ?? "MS"}`,
              metadata: {
                cameraId: frame.cameraId,
                shotId: frame.shotId,
                width: frame.width,
                height: frame.height,
                renderMode: frame.mode,
              },
              createdAt: new Date().toISOString(),
            },
          },
        },
      };

      workingDoc.nodes.push(imageNode);
      commands.push({ type: "addNode", node: imageNode });
      createdImageNodeIds.push(imageNodeId);

      if (imageTargetHandle) {
        const edgeId = `edge-${nodeId}-${imageNodeId}-${index}`;
        const edge: CanvasEdge = {
          id: edgeId,
          source: nodeId,
          sourceHandle: "frames",
          target: imageNodeId,
          targetHandle: imageTargetHandle,
          order: 0,
          dataType: "image",
          kind: "data",
          label: frame.shotNumber,
        };
        commands.push({ type: "connectEdge", edge });
        edgeIds.push(edgeId);
      }
    });

    const edlNodeId = `${nodeId}-edl-${stamp}`;
    const edlPos = findOpenPosition(workingDoc, {
      width: 280,
      height: 220,
      anchor: { x: baseX + 280, y: baseY },
      columns: 2,
    });
    const edlNode: CanvasNode = {
      id: edlNodeId,
      type: "text",
      position: edlPos,
      size: { width: 280, height: 220 },
      data: {
        label: `${scene.title} EDL`,
        status: "succeeded",
        params: {
          prompt: edl.edlText,
          edlJson: edl.shots,
          fps: edl.fps,
          totalDurationSec: edl.totalDurationSec,
        },
        outputs: {
          text: {
            id: `${edlNodeId}-txt`,
            kind: "text",
            text: edl.edlText,
            metadata: {
              fps: edl.fps,
              totalDurationSec: edl.totalDurationSec,
              shotCount: edl.shots.length,
            },
            createdAt: new Date().toISOString(),
          },
        },
      },
    };
    commands.push({ type: "addNode", node: edlNode });

    if (textTargetHandle) {
      const edlEdgeId = `edge-${nodeId}-${edlNodeId}`;
      const edlEdge: CanvasEdge = {
        id: edlEdgeId,
        source: nodeId,
        sourceHandle: "edl",
        target: edlNodeId,
        targetHandle: textTargetHandle,
        order: 0,
        dataType: "text",
        kind: "data",
        label: "EDL",
      };
      commands.push({ type: "connectEdge", edge: edlEdge });
      edgeIds.push(edlEdgeId);
    }

    const firstFrame = frames[0];
    commands.push({
      type: "setNodeOutput",
      nodeId,
      status: "succeeded",
      outputs: {
        scene3d: {
          id: `${nodeId}-scene3d`,
          kind: "scene3d",
          data: scene,
          label: scene.title,
          createdAt: new Date().toISOString(),
        },
        ...(firstFrame
          ? {
              frames: {
                id: `${nodeId}-frames`,
                kind: "image",
                url: firstFrame.dataUrl,
                mimeType: "image/png",
                label: `${frames.length} Shots`,
                metadata: {
                  shotCount: frames.length,
                  frames: frames.map((f) => ({
                    shotId: f.shotId,
                    shotNumber: f.shotNumber,
                    cameraId: f.cameraId,
                    url: f.dataUrl,
                  })),
                },
                createdAt: new Date().toISOString(),
              },
            }
          : {}),
        edl: {
          id: `${nodeId}-edl`,
          kind: "text",
          text: edl.edlText,
          data: edl,
          label: "EDL",
          createdAt: new Date().toISOString(),
        },
      },
    });

    store.getState().dispatchBatch(commands);

    return {
      createdImageNodeIds,
      createdTextNodeId: edlNodeId,
      edgeIds,
      frames,
      edl,
    };
  } finally {
    if (ownsRenderer) {
      renderer.dispose();
    }
  }
}
