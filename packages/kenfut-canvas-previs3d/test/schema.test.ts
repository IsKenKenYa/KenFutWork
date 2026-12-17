import { describe, expect, it } from "vitest";
import {
  createDefaultPrevis3DScene,
  parsePrevis3DScene,
  previs3DSceneSchema,
  previsCameraSchema,
  scenePropSchema,
} from "../src/schema/index.js";

describe("Previs3DScene schema contracts", () => {
  it("creates and validates a complete default whitebox scene", () => {
    const scene = createDefaultPrevis3DScene();
    const parsed = parsePrevis3DScene(scene);
    expect(parsed.version).toBe(1);
    expect(parsed.props.length).toBeGreaterThanOrEqual(3);
    expect(parsed.characters.length).toBeGreaterThanOrEqual(2);
    expect(parsed.cameras.length).toBeGreaterThanOrEqual(2);
    expect(parsed.shots.length).toBeGreaterThanOrEqual(2);
  });

  it("rejects GLB props without glbUrl or assetId", () => {
    expect(() =>
      scenePropSchema.parse({
        id: "p-glb",
        name: "Missing Asset",
        kind: "glb",
      }),
    ).toThrow();

    const valid = scenePropSchema.parse({
      id: "p-glb",
      name: "Car GLB",
      kind: "glb",
      assetId: "asset-car-1",
    });
    expect(valid.assetId).toBe("asset-car-1");
  });

  it("rejects invalid camera geometry (matching position/target, invalid frustum, out-of-range focal)", () => {
    expect(() =>
      previsCameraSchema.parse({
        id: "cam-bad",
        name: "Bad",
        position: { x: 1, y: 2, z: 3 },
        target: { x: 1, y: 2, z: 3 },
      }),
    ).toThrow();

    expect(() =>
      previsCameraSchema.parse({
        id: "cam-bad-frustum",
        name: "Bad Frustum",
        position: { x: 0, y: 2, z: 5 },
        target: { x: 0, y: 1, z: 0 },
        frustumNear: 10,
        frustumFar: 5,
      }),
    ).toThrow();

    expect(() =>
      previsCameraSchema.parse({
        id: "cam-bad-focal",
        name: "Bad Focal",
        position: { x: 0, y: 2, z: 5 },
        target: { x: 0, y: 1, z: 0 },
        focalLengthMm: 4,
      }),
    ).toThrow();
  });

  it("rejects duplicate camera ids, duplicate shot ids, and invalid lighting dateTime", () => {
    const base = createDefaultPrevis3DScene();
    const firstCam = base.cameras[0];
    const firstShot = base.shots[0];
    expect(firstCam).toBeDefined();
    expect(firstShot).toBeDefined();
    if (!firstCam || !firstShot) return;

    expect(() =>
      previs3DSceneSchema.parse({
        ...base,
        cameras: [firstCam, { ...firstCam }],
      }),
    ).toThrow(/Duplicate camera id/);

    expect(() =>
      previs3DSceneSchema.parse({
        ...base,
        shots: [firstShot, { ...firstShot }],
      }),
    ).toThrow(/Duplicate shot id/);

    expect(() =>
      previs3DSceneSchema.parse({
        ...base,
        lighting: {
          ...base.lighting,
          dateTime: "not-a-valid-date",
        },
      }),
    ).toThrow();
  });
});
