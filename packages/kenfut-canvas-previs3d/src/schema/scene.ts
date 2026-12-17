import { z } from "zod";

export const vector3Schema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  z: z.number().finite(),
});
export type Vector3 = z.infer<typeof vector3Schema>;

export const ENVIRONMENT_THEMES = [
  "studio",
  "daylight",
  "dusk",
  "night",
  "overcast",
] as const;
export const environmentThemeSchema = z.enum(ENVIRONMENT_THEMES);
export type EnvironmentTheme = z.infer<typeof environmentThemeSchema>;

export const TERRAIN_ZONE_KINDS = ["pad", "road", "water", "slope"] as const;
export const terrainZoneKindSchema = z.enum(TERRAIN_ZONE_KINDS);
export type TerrainZoneKind = z.infer<typeof terrainZoneKindSchema>;

export const terrainZoneSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  kind: terrainZoneKindSchema.default("pad"),
  center: vector3Schema,
  size: z.object({
    width: z.number().finite().positive(),
    depth: z.number().finite().positive(),
  }),
  height: z.number().finite().min(0).max(50).optional(),
  rotationY: z.number().finite().optional(),
  color: z.string().min(1).optional(),
});
export type TerrainZone = z.infer<typeof terrainZoneSchema>;

export const terrainSchema = z.object({
  width: z.number().finite().positive().max(2000).default(60),
  depth: z.number().finite().positive().max(2000).default(60),
  gridSize: z.number().finite().positive().max(100).default(2),
  showGrid: z.boolean().default(true),
  theme: environmentThemeSchema.default("studio"),
  groundColor: z.string().min(1).optional(),
  skyColor: z.string().min(1).optional(),
  fogDensity: z.number().finite().min(0).max(0.1).optional(),
  zones: z.array(terrainZoneSchema).optional(),
});
export type PrevisTerrain = z.infer<typeof terrainSchema>;

export const PROP_KINDS = [
  "building",
  "wall",
  "vehicle",
  "furniture",
  "primitive",
  "glb",
] as const;
export const propKindSchema = z.enum(PROP_KINDS);
export type PropKind = z.infer<typeof propKindSchema>;

export const PRIMITIVE_SHAPES = [
  "box",
  "cylinder",
  "sphere",
  "cone",
  "plane",
] as const;
export const primitiveShapeSchema = z.enum(PRIMITIVE_SHAPES);
export type PrimitiveShape = z.infer<typeof primitiveShapeSchema>;

export const propDimensionsSchema = z.object({
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  depth: z.number().finite().positive(),
});
export type PropDimensions = z.infer<typeof propDimensionsSchema>;

export const scenePropSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    kind: propKindSchema,
    primitive: primitiveShapeSchema.optional(),
    position: vector3Schema.default({ x: 0, y: 0, z: 0 }),
    rotation: vector3Schema.default({ x: 0, y: 0, z: 0 }),
    scale: z
      .object({
        x: z.number().finite().positive(),
        y: z.number().finite().positive(),
        z: z.number().finite().positive(),
      })
      .default({ x: 1, y: 1, z: 1 }),
    dimensions: propDimensionsSchema.optional(),
    color: z.string().min(1).optional(),
    glbUrl: z.string().min(1).optional(),
    assetId: z.string().min(1).optional(),
    castShadow: z.boolean().default(true),
  })
  .superRefine((prop, ctx) => {
    if (prop.kind === "glb" && !prop.glbUrl && !prop.assetId) {
      ctx.addIssue({
        code: "custom",
        path: ["glbUrl"],
        message: "GLB prop requires glbUrl or assetId.",
      });
    }
  });
export type PrevisProp = z.infer<typeof scenePropSchema>;

export const CHARACTER_POSES = [
  "stand",
  "walk",
  "sit",
  "kneel",
  "crouch",
  "lie",
  "talk",
  "point",
] as const;
export const characterPoseSchema = z.enum(CHARACTER_POSES);
export type CharacterPose = z.infer<typeof characterPoseSchema>;

export const blockingKeyframeSchema = z.object({
  timeSec: z.number().finite().min(0),
  position: vector3Schema,
  facingDeg: z.number().finite().optional(),
  pose: characterPoseSchema.optional(),
  stopSec: z.number().finite().min(0).optional(),
});
export type BlockingKeyframe = z.infer<typeof blockingKeyframeSchema>;

export const characterSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  height: z.number().finite().min(0.4).max(4).default(1.72),
  color: z.string().min(1).optional(),
  pose: characterPoseSchema.default("stand"),
  position: vector3Schema.default({ x: 0, y: 0, z: 0 }),
  facingDeg: z.number().finite().default(0),
  blockingPath: z.array(blockingKeyframeSchema).optional(),
});
export type PrevisCharacter = z.infer<typeof characterSchema>;

export const LIGHTING_PRESETS = [
  "auto",
  "noon",
  "golden",
  "dusk",
  "night",
  "overcast",
] as const;
export const lightingPresetSchema = z.enum(LIGHTING_PRESETS);
export type LightingPreset = z.infer<typeof lightingPresetSchema>;

export const lightingSchema = z.object({
  latitude: z.number().finite().min(-90).max(90).default(31.2304),
  longitude: z.number().finite().min(-180).max(180).default(121.4737),
  dateTime: z
    .string()
    .min(1)
    .refine((value) => Number.isFinite(Date.parse(value)), {
      message: "Invalid ISO dateTime.",
    })
    .default("2026-06-21T06:30:00.000Z"),
  timeOfDayHours: z.number().finite().min(0).max(24).optional(),
  preset: lightingPresetSchema.default("auto"),
  sunIntensity: z.number().finite().min(0).max(10).default(1.6),
  ambientIntensity: z.number().finite().min(0).max(5).default(0.55),
  fillIntensity: z.number().finite().min(0).max(5).default(0.45),
  fillColor: z.string().min(1).default("#bfd7ff"),
  includeMoon: z.boolean().default(true),
});
export type PrevisLighting = z.infer<typeof lightingSchema>;

export const SHOT_SIZES = [
  "EWS",
  "WS",
  "FS",
  "MS",
  "MCU",
  "CU",
  "ECU",
  "OTS",
  "POV",
] as const;
export const shotSizeSchema = z.enum(SHOT_SIZES);
export type ShotSize = z.infer<typeof shotSizeSchema>;

export const ASPECT_RATIOS = [
  "16:9",
  "2.39:1",
  "1.85:1",
  "4:3",
  "9:16",
] as const;
export const aspectRatioSchema = z.enum(ASPECT_RATIOS);
export type AspectRatio = z.infer<typeof aspectRatioSchema>;

export const cameraKeyframeSchema = z
  .object({
    timeSec: z.number().finite().min(0),
    position: vector3Schema,
    target: vector3Schema,
    focalLengthMm: z.number().finite().min(12).max(200).optional(),
    rollDeg: z.number().finite().min(-180).max(180).optional(),
    easing: z.enum(["linear", "smooth"]).default("smooth"),
  })
  .refine(
    (kf) =>
      Math.hypot(
        kf.position.x - kf.target.x,
        kf.position.y - kf.target.y,
        kf.position.z - kf.target.z,
      ) > 1e-4,
    { path: ["target"], message: "Camera position and target cannot match." },
  );
export type CameraKeyframe = z.infer<typeof cameraKeyframeSchema>;

export const previsCameraBaseSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  focalLengthMm: z.number().finite().min(12).max(200).default(35),
  sensorWidthMm: z.number().finite().min(10).max(70).default(36),
  aspectRatio: aspectRatioSchema.default("16:9"),
  shotSize: shotSizeSchema.default("MS"),
  position: vector3Schema,
  target: vector3Schema,
  rollDeg: z.number().finite().min(-180).max(180).default(0),
  showFrustum: z.boolean().default(true),
  frustumNear: z.number().finite().positive().default(0.3),
  frustumFar: z.number().finite().positive().default(16),
  keyframes: z.array(cameraKeyframeSchema).optional(),
});

export const previsCameraSchema = previsCameraBaseSchema
  .refine(
    (cam) =>
      Math.hypot(
        cam.position.x - cam.target.x,
        cam.position.y - cam.target.y,
        cam.position.z - cam.target.z,
      ) > 1e-4,
    { path: ["target"], message: "Camera position and target cannot match." },
  )
  .refine((cam) => cam.frustumFar > cam.frustumNear, {
    path: ["frustumFar"],
    message: "frustumFar must be greater than frustumNear.",
  });
export type PrevisCamera = z.infer<typeof previsCameraSchema>;

export const shotTransitionSchema = z.enum(["cut", "dissolve"]);
export type ShotTransition = z.infer<typeof shotTransitionSchema>;

export const previsShotSchema = z.object({
  id: z.string().min(1),
  shotNumber: z.string().min(1),
  title: z.string().optional(),
  cameraId: z.string().min(1),
  durationSec: z.number().finite().min(0.2).max(3600).default(3),
  dialogue: z.string().optional(),
  actionNote: z.string().optional(),
  startTimeSec: z.number().finite().min(0).optional(),
  transition: shotTransitionSchema.default("cut"),
});
export type PrevisShot = z.infer<typeof previsShotSchema>;

export const previs3DSceneSchema = z
  .object({
    version: z.literal(1).default(1),
    title: z.string().min(1).default("Whitebox Previs"),
    fps: z.number().finite().positive().max(120).default(24),
    terrain: terrainSchema,
    props: z.array(scenePropSchema).default([]),
    characters: z.array(characterSchema).default([]),
    lighting: lightingSchema,
    cameras: z.array(previsCameraSchema).default([]),
    shots: z.array(previsShotSchema).default([]),
    activeCameraId: z.string().min(1).optional(),
    activeShotId: z.string().min(1).optional(),
  })
  .superRefine((scene, ctx) => {
    const cameraIds = new Set<string>();
    for (const [idx, cam] of scene.cameras.entries()) {
      if (cameraIds.has(cam.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["cameras", idx, "id"],
          message: `Duplicate camera id "${cam.id}".`,
        });
      }
      cameraIds.add(cam.id);
    }

    const shotIds = new Set<string>();
    for (const [idx, shot] of scene.shots.entries()) {
      if (shotIds.has(shot.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["shots", idx, "id"],
          message: `Duplicate shot id "${shot.id}".`,
        });
      }
      shotIds.add(shot.id);
    }
  });
export type Previs3DScene = z.infer<typeof previs3DSceneSchema>;

export function createDefaultPrevis3DScene(
  overrides: Partial<Previs3DScene> = {},
): Previs3DScene {
  const base: Previs3DScene = {
    version: 1,
    title: "Whitebox Previs",
    fps: 24,
    terrain: {
      width: 60,
      depth: 60,
      gridSize: 2,
      showGrid: true,
      theme: "studio",
      zones: [
        {
          id: "zone-stage",
          label: "Stage",
          kind: "pad",
          center: { x: 0, y: 0, z: 0 },
          size: { width: 16, depth: 12 },
          height: 0.08,
          color: "#2b3242",
        },
      ],
    },
    props: [
      {
        id: "prop-building-1",
        name: "Backdrop Block",
        kind: "building",
        position: { x: -4, y: 0, z: -8 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        dimensions: { width: 8, height: 5, depth: 4 },
        color: "#cbd5e1",
        castShadow: true,
      },
      {
        id: "prop-wall-1",
        name: "Partition Wall",
        kind: "wall",
        position: { x: 5.5, y: 0, z: -2 },
        rotation: { x: 0, y: -0.45, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        dimensions: { width: 5, height: 2.8, depth: 0.28 },
        color: "#e2e8f0",
        castShadow: true,
      },
      {
        id: "prop-table-1",
        name: "Scene Table",
        kind: "furniture",
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        dimensions: { width: 1.8, height: 0.78, depth: 0.9 },
        color: "#f1f5f9",
        castShadow: true,
      },
    ],
    characters: [
      {
        id: "char-a",
        name: "Lead A",
        height: 1.75,
        color: "#60a5fa",
        pose: "stand",
        position: { x: -1.6, y: 0, z: 0.4 },
        facingDeg: 80,
        blockingPath: [
          {
            timeSec: 0,
            position: { x: -1.6, y: 0, z: 0.4 },
            facingDeg: 80,
            pose: "stand",
          },
          {
            timeSec: 3,
            position: { x: -1.1, y: 0, z: 0.2 },
            facingDeg: 88,
            pose: "talk",
          },
        ],
      },
      {
        id: "char-b",
        name: "Lead B",
        height: 1.68,
        color: "#f472b6",
        pose: "talk",
        position: { x: 1.6, y: 0, z: 0.2 },
        facingDeg: -95,
      },
    ],
    lighting: {
      latitude: 31.2304,
      longitude: 121.4737,
      dateTime: "2026-06-21T06:30:00.000Z",
      timeOfDayHours: 14.5,
      preset: "auto",
      sunIntensity: 1.6,
      ambientIntensity: 0.55,
      fillIntensity: 0.45,
      fillColor: "#bfd7ff",
      includeMoon: true,
    },
    cameras: [
      {
        id: "cam-wide",
        name: "Wide Master",
        focalLengthMm: 28,
        sensorWidthMm: 36,
        aspectRatio: "16:9",
        shotSize: "WS",
        position: { x: 0, y: 3.2, z: 9.5 },
        target: { x: 0, y: 1.1, z: 0 },
        rollDeg: 0,
        showFrustum: true,
        frustumNear: 0.3,
        frustumFar: 16,
      },
      {
        id: "cam-ms",
        name: "Medium Lead A",
        focalLengthMm: 50,
        sensorWidthMm: 36,
        aspectRatio: "16:9",
        shotSize: "MS",
        position: { x: 2.8, y: 1.75, z: 3.8 },
        target: { x: -1.3, y: 1.35, z: 0.3 },
        rollDeg: 0,
        showFrustum: true,
        frustumNear: 0.3,
        frustumFar: 12,
      },
    ],
    shots: [
      {
        id: "shot-1",
        shotNumber: "S01",
        title: "Establishing Two-Shot",
        cameraId: "cam-wide",
        durationSec: 3.5,
        actionNote: "Wide master framing both leads across the stage",
        startTimeSec: 0,
        transition: "cut",
      },
      {
        id: "shot-2",
        shotNumber: "S02",
        title: "Lead A Coverage",
        cameraId: "cam-ms",
        durationSec: 2.5,
        dialogue: "We hold the line before sunset.",
        actionNote: "Lead A steps forward toward the table",
        startTimeSec: 3.5,
        transition: "cut",
      },
    ],
    activeCameraId: "cam-wide",
    activeShotId: "shot-1",
  };

  return previs3DSceneSchema.parse({
    ...base,
    ...overrides,
  });
}

export function parsePrevis3DScene(raw: unknown): Previs3DScene {
  return previs3DSceneSchema.parse(raw);
}
