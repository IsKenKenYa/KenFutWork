import type {
  NodeRegistry,
  RegisterNodeTypeOptions,
} from "@kenfut/canvas/registry";
import { Box } from "lucide-react";
import { z } from "zod";
import { generateEdl, Previs3DRenderer } from "../renderer/index.js";
import {
  characterSchema,
  createDefaultPrevis3DScene,
  lightingSchema,
  type Previs3DScene,
  previs3DSceneSchema,
  previsCameraBaseSchema,
  previsCameraSchema,
  previsShotSchema,
  scenePropSchema,
  terrainSchema,
} from "../schema/index.js";
import {
  exportStoryboardToCanvas,
  PREVIS3D_NODE_TYPE,
  readSceneFromNode,
  uploadRenderedFrameAsset,
  writeSceneToNodeCommand,
} from "./scene-store-helpers.js";

const setSceneLayoutArgsSchema = z.object({
  scene: previs3DSceneSchema.optional(),
  title: z.string().min(1).optional(),
  fps: z.number().finite().positive().max(120).optional(),
  terrain: terrainSchema.optional(),
  props: z.array(scenePropSchema).optional(),
  characters: z.array(characterSchema).optional(),
  lighting: lightingSchema.optional(),
  shots: z.array(previsShotSchema).optional(),
  activeCameraId: z.string().min(1).optional(),
  activeShotId: z.string().min(1).optional(),
});

const updateCameraArgsSchema = z.object({
  cameraId: z.string().min(1),
  patch: previsCameraBaseSchema.omit({ id: true }).partial(),
  activate: z.boolean().optional(),
});

const renderStoryboardArgsSchema = z.object({
  shotId: z.string().min(1).optional(),
  width: z.number().int().min(64).max(1920).optional(),
  height: z.number().int().min(64).max(1080).optional(),
  includeFourView: z.boolean().optional(),
  emitToCanvas: z.boolean().optional(),
});

const exportEdlArgsSchema = z.object({
  emitToCanvas: z.boolean().optional(),
});

export interface RegisterPrevis3DNodeOptions extends RegisterNodeTypeOptions {
  registryRef?: NodeRegistry;
}

export function registerPrevis3DNode(
  registry: NodeRegistry,
  options?: RegisterPrevis3DNodeOptions,
): void {
  const effectiveRegistry = options?.registryRef ?? registry;

  registry.registerNodeType(
    {
      type: PREVIS3D_NODE_TYPE,
      icon: Box,
      label: "3D 白模预演",
      category: "media",
      description:
        "Three.js whitebox pre-visualization stage and storyboard node",
      inputs: [
        { id: "script", label: "剧本", dataType: "text", multiple: false },
        { id: "refs", label: "参考", dataType: "image", multiple: true },
      ],
      outputs: [
        { id: "scene3d", label: "场景", dataType: "scene3d" },
        { id: "frames", label: "分镜", dataType: "image", multiple: true },
        { id: "edl", label: "EDL", dataType: "text" },
      ],
      defaultSize: { width: 320, height: 240 },
      defaultData: {
        label: "3D 白模预演",
        status: "idle",
        expanded: false,
        params: {
          scene: createDefaultPrevis3DScene(),
        },
      },
      tools: [
        {
          descriptor: {
            nodeType: PREVIS3D_NODE_TYPE,
            name: "set_scene_layout",
            description:
              "Set or update the 3D scene terrain, props, characters, lighting, or shot list.",
            parameters: {
              type: "object",
              properties: {
                scene: { type: "object" },
                title: { type: "string" },
                fps: { type: "number" },
                terrain: { type: "object" },
                props: { type: "array" },
                characters: { type: "array" },
                lighting: { type: "object" },
                shots: { type: "array" },
                activeCameraId: { type: "string" },
                activeShotId: { type: "string" },
              },
            },
            mutatesOutputs: true,
          },
          async execute({ node, args, store }) {
            const parsedArgs = setSceneLayoutArgsSchema.parse(args);
            const current = readSceneFromNode(node);
            const candidate: Previs3DScene = parsedArgs.scene
              ? parsedArgs.scene
              : {
                  ...current,
                  ...(parsedArgs.title !== undefined
                    ? { title: parsedArgs.title }
                    : {}),
                  ...(parsedArgs.fps !== undefined
                    ? { fps: parsedArgs.fps }
                    : {}),
                  ...(parsedArgs.terrain !== undefined
                    ? { terrain: parsedArgs.terrain }
                    : {}),
                  ...(parsedArgs.props !== undefined
                    ? { props: parsedArgs.props }
                    : {}),
                  ...(parsedArgs.characters !== undefined
                    ? { characters: parsedArgs.characters }
                    : {}),
                  ...(parsedArgs.lighting !== undefined
                    ? { lighting: parsedArgs.lighting }
                    : {}),
                  ...(parsedArgs.shots !== undefined
                    ? { shots: parsedArgs.shots }
                    : {}),
                  ...(parsedArgs.activeCameraId !== undefined
                    ? { activeCameraId: parsedArgs.activeCameraId }
                    : {}),
                  ...(parsedArgs.activeShotId !== undefined
                    ? { activeShotId: parsedArgs.activeShotId }
                    : {}),
                };
            const validated = previs3DSceneSchema.parse(candidate);
            store.getState().dispatchBatch([
              writeSceneToNodeCommand(node, validated),
              {
                type: "setNodeOutput",
                nodeId: node.id,
                status: "succeeded",
                outputs: {
                  ...(node.data.outputs ?? {}),
                  scene3d: {
                    id: `${node.id}-scene3d`,
                    kind: "scene3d",
                    data: validated,
                    label: validated.title,
                    createdAt: new Date().toISOString(),
                  },
                },
              },
            ]);
            return {
              title: validated.title,
              propCount: validated.props.length,
              characterCount: validated.characters.length,
              cameraCount: validated.cameras.length,
              shotCount: validated.shots.length,
            };
          },
        },
        {
          descriptor: {
            nodeType: PREVIS3D_NODE_TYPE,
            name: "add_camera",
            description: "Add a new director camera to the 3D previs scene.",
            parameters: {
              type: "object",
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                focalLengthMm: { type: "number" },
                sensorWidthMm: { type: "number" },
                aspectRatio: { type: "string" },
                shotSize: { type: "string" },
                position: { type: "object" },
                target: { type: "object" },
                rollDeg: { type: "number" },
                showFrustum: { type: "boolean" },
                activate: { type: "boolean" },
              },
              required: ["id", "name", "position", "target"],
            },
          },
          async execute({ node, args, store }) {
            const { activate, ...cameraInput } = args as Record<
              string,
              unknown
            >;
            const camera = previsCameraSchema.parse(cameraInput);
            const current = readSceneFromNode(node);
            if (current.cameras.some((c) => c.id === camera.id)) {
              throw new Error(`Camera "${camera.id}" already exists.`);
            }
            const nextScene = previs3DSceneSchema.parse({
              ...current,
              cameras: [...current.cameras, camera],
              ...(activate === true || !current.activeCameraId
                ? { activeCameraId: camera.id }
                : {}),
            });
            store.getState().dispatch(writeSceneToNodeCommand(node, nextScene));
            return {
              cameraId: camera.id,
              cameraCount: nextScene.cameras.length,
              activeCameraId: nextScene.activeCameraId,
            };
          },
        },
        {
          descriptor: {
            nodeType: PREVIS3D_NODE_TYPE,
            name: "update_camera",
            description:
              "Update an existing director camera position, target, focal length, or shot size.",
            parameters: {
              type: "object",
              properties: {
                cameraId: { type: "string" },
                patch: { type: "object" },
                activate: { type: "boolean" },
              },
              required: ["cameraId", "patch"],
            },
          },
          async execute({ node, args, store }) {
            const parsed = updateCameraArgsSchema.parse(args);
            const current = readSceneFromNode(node);
            const idx = current.cameras.findIndex(
              (c) => c.id === parsed.cameraId,
            );
            if (idx === -1) {
              throw new Error(`Camera "${parsed.cameraId}" not found.`);
            }
            const existing = current.cameras[idx];
            if (!existing) {
              throw new Error(`Camera "${parsed.cameraId}" not found.`);
            }
            const updatedCam = previsCameraSchema.parse({
              ...existing,
              ...parsed.patch,
              id: existing.id,
            });
            const nextCameras = current.cameras.slice();
            nextCameras[idx] = updatedCam;
            const nextScene = previs3DSceneSchema.parse({
              ...current,
              cameras: nextCameras,
              ...(parsed.activate ? { activeCameraId: updatedCam.id } : {}),
            });
            store.getState().dispatch(writeSceneToNodeCommand(node, nextScene));
            return {
              camera: updatedCam,
              activeCameraId: nextScene.activeCameraId,
            };
          },
        },
        {
          descriptor: {
            nodeType: PREVIS3D_NODE_TYPE,
            name: "render_storyboard_frames",
            description:
              "Render storyboard keyframes (and optional 2x2 four-view sheet) and publish outputs.",
            parameters: {
              type: "object",
              properties: {
                shotId: { type: "string" },
                width: { type: "number" },
                height: { type: "number" },
                includeFourView: { type: "boolean" },
                emitToCanvas: { type: "boolean" },
              },
            },
            mutatesOutputs: true,
          },
          async execute({ node, args, store, adapter }) {
            const parsed = renderStoryboardArgsSchema.parse(args);
            const scene = readSceneFromNode(node);
            const renderer = new Previs3DRenderer();
            try {
              if (parsed.emitToCanvas) {
                const exported = await exportStoryboardToCanvas({
                  store,
                  registry: effectiveRegistry,
                  ...(adapter ? { adapter } : {}),
                  nodeId: node.id,
                  scene,
                  renderer,
                  ...(parsed.width !== undefined
                    ? { width: parsed.width }
                    : {}),
                  ...(parsed.height !== undefined
                    ? { height: parsed.height }
                    : {}),
                });
                return {
                  frameCount: exported.frames.length,
                  createdImageNodeIds: exported.createdImageNodeIds,
                  createdTextNodeId: exported.createdTextNodeId,
                  edgeIds: exported.edgeIds,
                  mode: exported.frames[0]?.mode ?? "fallback",
                };
              }

              const renderOpts = {
                ...(parsed.width !== undefined ? { width: parsed.width } : {}),
                ...(parsed.height !== undefined
                  ? { height: parsed.height }
                  : {}),
              };
              const frames = parsed.shotId
                ? [renderer.renderShotFrame(scene, parsed.shotId, renderOpts)]
                : renderer.renderAllShots(scene, renderOpts);
              const fourView = parsed.includeFourView
                ? renderer.renderFourViewSheet(scene, parsed.shotId, renderOpts)
                : undefined;

              const primary = frames[0];
              if (!primary) {
                throw new Error("No storyboard frames rendered.");
              }

              const canvasId = store.getState().document.id ?? "canvas";
              const primaryAsset = await uploadRenderedFrameAsset({
                ...(adapter ? { adapter } : {}),
                canvasId,
                nodeId: node.id,
                fileName: `${primary.shotNumber.toLowerCase()}.png`,
                dataUrl: primary.dataUrl,
              });
              const fourViewAsset = fourView
                ? await uploadRenderedFrameAsset({
                    ...(adapter ? { adapter } : {}),
                    canvasId,
                    nodeId: node.id,
                    fileName: `${node.id}-four-view.png`,
                    dataUrl: fourView.dataUrl,
                  })
                : undefined;

              const outputId = `${node.id}-frames-${Date.now().toString(36)}`;
              const outputs = {
                ...(node.data.outputs ?? {}),
                scene3d: {
                  id: `${node.id}-scene3d`,
                  kind: "scene3d" as const,
                  data: scene,
                  label: scene.title,
                  createdAt: new Date().toISOString(),
                },
                frames: {
                  id: outputId,
                  kind: "image" as const,
                  url: primaryAsset.url,
                  ...(primaryAsset.assetId
                    ? { assetId: primaryAsset.assetId }
                    : {}),
                  mimeType: "image/png",
                  label: `${frames.length} Shots`,
                  metadata: {
                    mode: primary.mode,
                    shotCount: frames.length,
                    ...(fourViewAsset
                      ? { fourViewUrl: fourViewAsset.url }
                      : {}),
                  },
                  createdAt: new Date().toISOString(),
                },
              };

              store.getState().dispatch({
                type: "setNodeOutput",
                nodeId: node.id,
                status: "succeeded",
                outputs,
                appendHistory: {
                  id: outputId,
                  createdAt: new Date().toISOString(),
                  label: `${frames.length} Shots`,
                  outputs,
                },
              });

              return {
                frameCount: frames.length,
                mode: primary.mode,
                frames: frames.map((f) => ({
                  shotId: f.shotId,
                  shotNumber: f.shotNumber,
                  cameraId: f.cameraId,
                  width: f.width,
                  height: f.height,
                  dataUrl: f.dataUrl,
                })),
                ...(fourView
                  ? {
                      fourView: {
                        width: fourView.width,
                        height: fourView.height,
                        views: fourView.views,
                        dataUrl: fourView.dataUrl,
                      },
                    }
                  : {}),
              };
            } finally {
              renderer.dispose();
            }
          },
        },
        {
          descriptor: {
            nodeType: PREVIS3D_NODE_TYPE,
            name: "export_edl",
            description:
              "Generate standard CMX 3600 EDL text and shot table JSON.",
            parameters: {
              type: "object",
              properties: {
                emitToCanvas: { type: "boolean" },
              },
            },
            mutatesOutputs: true,
          },
          async execute({ node, args, store, adapter }) {
            const parsed = exportEdlArgsSchema.parse(args);
            const scene = readSceneFromNode(node);
            if (parsed.emitToCanvas) {
              const exported = await exportStoryboardToCanvas({
                store,
                registry: effectiveRegistry,
                ...(adapter ? { adapter } : {}),
                nodeId: node.id,
                scene,
              });
              return {
                ...exported.edl,
                createdTextNodeId: exported.createdTextNodeId,
              };
            }
            const edl = generateEdl(scene);
            store.getState().dispatch({
              type: "setNodeOutput",
              nodeId: node.id,
              status: "succeeded",
              outputs: {
                ...(node.data.outputs ?? {}),
                edl: {
                  id: `${node.id}-edl`,
                  kind: "text",
                  text: edl.edlText,
                  data: edl,
                  label: "EDL",
                  createdAt: new Date().toISOString(),
                },
              },
            });
            return { ...edl };
          },
        },
      ],
    },
    options?.override !== undefined
      ? { override: options.override }
      : undefined,
  );
}
