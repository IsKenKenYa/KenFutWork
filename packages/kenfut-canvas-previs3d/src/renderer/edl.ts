import type { Previs3DScene, ShotSize } from "../schema/index.js";

export interface EdlShotRow {
  editNumber: string;
  shotId: string;
  shotNumber: string;
  title: string;
  cameraId: string;
  cameraName: string;
  shotSize: ShotSize;
  focalLengthMm: number;
  reel: string;
  transition: "C" | "D";
  sourceIn: string;
  sourceOut: string;
  recordIn: string;
  recordOut: string;
  durationSec: number;
  dialogue?: string;
  actionNote?: string;
}

export interface EdlGenerationResult {
  title: string;
  fps: number;
  totalDurationSec: number;
  edlText: string;
  shots: EdlShotRow[];
}

function pad2(value: number): string {
  return String(Math.floor(value)).padStart(2, "0");
}

function pad3(value: number): string {
  return String(Math.floor(value)).padStart(3, "0");
}

export function formatTimecode(seconds: number, fps = 24): string {
  const safeFps = Math.max(1, Math.round(fps));
  const safeSeconds = Math.max(0, seconds);
  const totalFrames = Math.round(safeSeconds * safeFps);
  const frames = totalFrames % safeFps;
  const totalWholeSeconds = Math.floor(totalFrames / safeFps);
  const secs = totalWholeSeconds % 60;
  const totalMinutes = Math.floor(totalWholeSeconds / 60);
  const mins = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60) % 24;
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)}:${pad2(frames)}`;
}

function buildReelCode(cameraIndex: number): string {
  return `CAM${pad2(cameraIndex + 1)}`;
}

export function generateEdl(scene: Previs3DScene): EdlGenerationResult {
  const fps = Math.max(1, Math.round(scene.fps));
  const cameraIndexById = new Map<string, number>();
  const cameraById = new Map(
    scene.cameras.map((cam, index) => {
      cameraIndexById.set(cam.id, index);
      return [cam.id, cam];
    }),
  );

  const lines: string[] = [
    `TITLE: ${scene.title.toUpperCase()}`,
    "FCM: NON-DROP FRAME",
    "",
  ];

  const rows: EdlShotRow[] = [];
  let cursorSec = 0;

  scene.shots.forEach((shot, index) => {
    const camera = cameraById.get(shot.cameraId);
    const camIndex = cameraIndexById.get(shot.cameraId) ?? 0;
    const reel = buildReelCode(camIndex);
    const transition: "C" | "D" = shot.transition === "dissolve" ? "D" : "C";

    const recordStart = cursorSec;
    const recordEnd = cursorSec + shot.durationSec;
    const sourceStart = shot.startTimeSec ?? 0;
    const sourceEnd = sourceStart + shot.durationSec;

    const recordIn = formatTimecode(recordStart, fps);
    const recordOut = formatTimecode(recordEnd, fps);
    const sourceIn = formatTimecode(sourceStart, fps);
    const sourceOut = formatTimecode(sourceEnd, fps);

    const editNumber = pad3(index + 1);
    const cameraName = camera?.name ?? shot.cameraId;
    const shotSize: ShotSize = camera?.shotSize ?? "MS";
    const focalLengthMm = camera?.focalLengthMm ?? 35;
    const title = shot.title ?? shot.shotNumber;

    const row: EdlShotRow = {
      editNumber,
      shotId: shot.id,
      shotNumber: shot.shotNumber,
      title,
      cameraId: shot.cameraId,
      cameraName,
      shotSize,
      focalLengthMm,
      reel,
      transition,
      sourceIn,
      sourceOut,
      recordIn,
      recordOut,
      durationSec: shot.durationSec,
      ...(shot.dialogue !== undefined ? { dialogue: shot.dialogue } : {}),
      ...(shot.actionNote !== undefined ? { actionNote: shot.actionNote } : {}),
    };
    rows.push(row);

    const transitionCol = transition === "D" ? "D    024" : "C       ";
    lines.push(
      `${editNumber}  ${reel.padEnd(8, " ")} V     ${transitionCol} ${sourceIn} ${sourceOut} ${recordIn} ${recordOut}`,
    );
    lines.push(
      `* FROM CLIP NAME: ${shot.shotNumber} - ${title} (${shotSize}, ${focalLengthMm}mm)`,
    );
    if (shot.actionNote) {
      lines.push(`* ACTION: ${shot.actionNote}`);
    }
    if (shot.dialogue) {
      lines.push(`* DIALOGUE: ${shot.dialogue}`);
    }
    lines.push("");

    cursorSec = recordEnd;
  });

  return {
    title: scene.title,
    fps,
    totalDurationSec: Number(cursorSec.toFixed(3)),
    edlText: lines.join("\n").trimEnd(),
    shots: rows,
  };
}
