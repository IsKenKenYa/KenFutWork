import { describe, expect, it } from "vitest";
import {
  aspectRatioToNumber,
  buildPrevisThreeScene,
  computeCameraLookBasis,
  computeSunLighting,
  evaluateCameraAtTime,
  evaluateCharacterAtTime,
  focalLengthToVerticalFovDeg,
  formatTimecode,
  generateEdl,
  horizontalAnglesToDirection,
  Previs3DRenderer,
} from "../src/renderer/index.js";
import { createDefaultPrevis3DScene } from "../src/schema/index.js";

describe("suncalc lighting & camera math", () => {
  it("computes astronomical sun position and distinguishes day vs night phases", () => {
    const base = createDefaultPrevis3DScene();
    const noon = computeSunLighting({
      ...base.lighting,
      timeOfDayHours: 12.5,
      preset: "auto",
    });
    const night = computeSunLighting({
      ...base.lighting,
      timeOfDayHours: 23.5,
      preset: "auto",
    });

    expect(noon.phase).toBe("day");
    expect(noon.sunAltitudeDeg).toBeGreaterThan(30);
    expect(noon.sunIntensity).toBeGreaterThan(0.5);

    const sunVecLen = Math.hypot(
      noon.sunDirection.x,
      noon.sunDirection.y,
      noon.sunDirection.z,
    );
    expect(sunVecLen).toBeCloseTo(1, 5);

    expect(night.phase).toBe("night");
    expect(night.sunAltitudeDeg).toBeLessThan(0);
    expect(night.sunIntensity).toBe(0);
  });

  it("maps compass horizontal angles to Three.js Y-up space accurately", () => {
    const north = horizontalAnglesToDirection(0, 0);
    expect(north.x).toBeCloseTo(0, 5);
    expect(north.y).toBeCloseTo(0, 5);
    expect(north.z).toBeCloseTo(-1, 5);

    const east = horizontalAnglesToDirection(0, 90);
    expect(east.x).toBeCloseTo(1, 5);
    expect(east.z).toBeCloseTo(0, 5);

    const zenith = horizontalAnglesToDirection(90, 180);
    expect(zenith.y).toBeCloseTo(1, 5);
  });

  it("converts focal lengths to vertical FOV for landscape and portrait formats", () => {
    const wide = focalLengthToVerticalFovDeg(24, 36, 16 / 9);
    const tele = focalLengthToVerticalFovDeg(85, 36, 16 / 9);
    expect(wide).toBeGreaterThan(tele);
    expect(wide).toBeGreaterThan(40);
    expect(tele).toBeLessThan(20);

    expect(aspectRatioToNumber("2.39:1")).toBeCloseTo(2.39, 3);
    expect(aspectRatioToNumber("9:16")).toBeCloseTo(9 / 16, 4);
  });

  it("interpolates camera keyframes and character blocking paths over time", () => {
    const scene = createDefaultPrevis3DScene();
    const cam = scene.cameras[0];
    const char = scene.characters[0];
    expect(cam).toBeDefined();
    expect(char).toBeDefined();
    if (!cam || !char) return;

    const animatedCam = {
      ...cam,
      keyframes: [
        {
          timeSec: 0,
          position: { x: 0, y: 2, z: 10 },
          target: { x: 0, y: 1, z: 0 },
          focalLengthMm: 24,
          easing: "linear" as const,
        },
        {
          timeSec: 4,
          position: { x: 4, y: 2, z: 6 },
          target: { x: 0, y: 1, z: 0 },
          focalLengthMm: 48,
          easing: "linear" as const,
        },
      ],
    };

    const midCam = evaluateCameraAtTime(animatedCam, 2);
    expect(midCam.position.x).toBeCloseTo(2, 5);
    expect(midCam.position.z).toBeCloseTo(8, 5);
    expect(midCam.focalLengthMm).toBeCloseTo(36, 5);

    const midChar = evaluateCharacterAtTime(char, 1.5);
    expect(midChar.position.x).toBeCloseTo(-1.35, 2);
    expect(midChar.pose).toBe("walk");

    const basis = computeCameraLookBasis(
      { x: 0, y: 2, z: 5 },
      { x: 0, y: 2, z: 0 },
    );
    expect(basis.forward.z).toBeCloseTo(-1, 5);
    expect(basis.right.x).toBeCloseTo(1, 5);
    expect(basis.up.y).toBeCloseTo(1, 5);
  });
});

describe("EDL generation & Three.js scene/renderer", () => {
  it("formats timecodes and generates standard CMX 3600 EDL + shot table JSON", () => {
    expect(formatTimecode(0, 24)).toBe("00:00:00:00");
    expect(formatTimecode(3.5, 24)).toBe("00:00:03:12");

    const scene = createDefaultPrevis3DScene();
    const edl = generateEdl(scene);

    expect(edl.fps).toBe(24);
    expect(edl.totalDurationSec).toBe(6);
    expect(edl.shots).toHaveLength(2);
    expect(edl.edlText).toContain("TITLE: WHITEBOX PREVIS");
    expect(edl.edlText).toContain("001  CAM01    V     C");
    expect(edl.edlText).toContain("00:00:03:12");
    expect(edl.edlText).toContain("DIALOGUE: We hold the line before sunset.");

    const emptyEdl = generateEdl({ ...scene, shots: [] });
    expect(emptyEdl.shots).toEqual([]);
    expect(emptyEdl.totalDurationSec).toBe(0);
  });

  it("builds and disposes a Three.js scene and renders valid PNGs in headless mode", async () => {
    const scene = createDefaultPrevis3DScene();
    const built = buildPrevisThreeScene(scene, { timeSec: 1.5 });
    expect(built.cameras.size).toBe(2);
    expect(built.scene.getObjectByName("terrain")).toBeDefined();
    expect(built.scene.getObjectByName("props")).toBeDefined();
    expect(built.scene.getObjectByName("characters")).toBeDefined();
    built.dispose();

    const renderer = new Previs3DRenderer();
    try {
      const frame = renderer.renderShotFrame(scene, "shot-1", {
        width: 160,
        height: 90,
      });
      expect(frame.width).toBe(160);
      expect(frame.height).toBe(90);
      expect(frame.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
      expect(frame.blob.type).toBe("image/png");
      const bytes = new Uint8Array(await frame.blob.arrayBuffer());
      // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
      expect(Array.from(bytes.slice(0, 8))).toEqual([
        137, 80, 78, 71, 13, 10, 26, 10,
      ]);

      const sheet = renderer.renderFourViewSheet(scene, "shot-2", {
        width: 160,
        height: 90,
      });
      expect(sheet.views).toEqual(["front", "right", "back", "left"]);
      expect(sheet.width).toBe(164); // 80*2 + 4px divider
      expect(sheet.height).toBe(94); // 45*2 + 4px divider
      expect(sheet.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    } finally {
      renderer.dispose();
    }
  });
});
