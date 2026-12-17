import type { Previs3DScene, Vector3 } from "../schema/index.js";
import {
  computeCameraLookBasis,
  evaluateCharacterAtTime,
  focalLengthToVerticalFovDeg,
} from "./camera-math.js";
import { computeSunLighting } from "./sun-lighting.js";

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i] ?? 0;
    const tableVal = CRC32_TABLE[(c ^ byte) & 0xff] ?? 0;
    c = tableVal ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const mod = 65521;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + (bytes[i] ?? 0)) % mod;
    b = (b + a) % mod;
  }
  return ((b << 16) | a) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crcInput = chunk.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return chunk;
}

/**
 * 纯 TypeScript 无压缩 zlib（Stored Block）PNG 编码器。
 * 用于无 WebGL 的 headless / jsdom 环境，确保无需原生 canvas 依赖即可输出真实可解析的 PNG。
 */
export function encodeRgbaToPngBytes(
  rgba: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const safeWidth = Math.max(1, Math.floor(width));
  const safeHeight = Math.max(1, Math.floor(height));
  const stride = safeWidth * 4;
  const rawScanlines = new Uint8Array((stride + 1) * safeHeight);

  for (let y = 0; y < safeHeight; y += 1) {
    const destRowOffset = y * (stride + 1);
    rawScanlines[destRowOffset] = 0; // filter type 0 (None)
    const srcStart = y * stride;
    rawScanlines.set(
      rgba.subarray(srcStart, srcStart + stride),
      destRowOffset + 1,
    );
  }

  // Zlib header (CM=8, CINFO=7, FCHECK) + stored blocks (max 65535 bytes per block) + Adler32
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(rawScanlines.length / maxBlock));
  const zlibParts: Uint8Array[] = [new Uint8Array([0x78, 0x01])];

  for (let i = 0; i < blockCount; i += 1) {
    const start = i * maxBlock;
    const end = Math.min(rawScanlines.length, start + maxBlock);
    const slice = rawScanlines.subarray(start, end);
    const isFinal = i === blockCount - 1 ? 1 : 0;
    const header = new Uint8Array(5);
    const headerView = new DataView(header.buffer);
    header[0] = isFinal;
    headerView.setUint16(1, slice.length, true);
    headerView.setUint16(3, ~slice.length & 0xffff, true);
    zlibParts.push(header, slice);
  }

  const adlerBytes = new Uint8Array(4);
  new DataView(adlerBytes.buffer).setUint32(0, adler32(rawScanlines), false);
  zlibParts.push(adlerBytes);

  const zlibTotalLen = zlibParts.reduce((sum, part) => sum + part.length, 0);
  const zlibData = new Uint8Array(zlibTotalLen);
  let zlibOffset = 0;
  for (const part of zlibParts) {
    zlibData.set(part, zlibOffset);
    zlibOffset += part.length;
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, safeWidth, false);
  ihdrView.setUint32(4, safeHeight, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", zlibData);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let offset = 0;
  for (const part of [signature, ihdrChunk, idatChunk, iendChunk]) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function encodeRgbaToPngDataUrl(
  rgba: Uint8Array,
  width: number,
  height: number,
): { dataUrl: string; blob: Blob; bytes: Uint8Array } {
  const bytes = encodeRgbaToPngBytes(rgba, width, height);
  const dataUrl = `data:image/png;base64,${bytesToBase64(bytes)}`;
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: "image/png" });
  return { dataUrl, blob, bytes };
}

function parseHexRgb(
  hex: string | undefined,
  fallback: [number, number, number],
): [number, number, number] {
  if (!hex?.startsWith("#")) return fallback;
  const clean = hex.slice(1);
  if (clean.length === 3) {
    const r = Number.parseInt((clean[0] ?? "0").repeat(2), 16);
    const g = Number.parseInt((clean[1] ?? "0").repeat(2), 16);
    const b = Number.parseInt((clean[2] ?? "0").repeat(2), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)
      ? fallback
      : [r, g, b];
  }
  if (clean.length >= 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)
      ? fallback
      : [r, g, b];
  }
  return fallback;
}

function setPixel(
  rgba: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  color: [number, number, number, number],
): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= width || iy < 0 || iy >= height) return;
  const idx = (iy * width + ix) * 4;
  rgba[idx] = color[0];
  rgba[idx + 1] = color[1];
  rgba[idx + 2] = color[2];
  rgba[idx + 3] = color[3];
}

function drawLine(
  rgba: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: [number, number, number, number],
): void {
  let cx = Math.round(x0);
  let cy = Math.round(y0);
  const tx = Math.round(x1);
  const ty = Math.round(y1);
  const dx = Math.abs(tx - cx);
  const dy = Math.abs(ty - cy);
  const sx = cx < tx ? 1 : -1;
  const sy = cy < ty ? 1 : -1;
  let err = dx - dy;
  const maxSteps = width + height + 16;

  for (let step = 0; step < maxSteps; step += 1) {
    setPixel(rgba, width, height, cx, cy, color);
    if (cx === tx && cy === ty) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      cx += sx;
    }
    if (e2 < dx) {
      err += dx;
      cy += sy;
    }
  }
}

function drawFilledRect(
  rgba: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  color: [number, number, number, number],
): void {
  const startX = Math.max(0, Math.floor(x0));
  const startY = Math.max(0, Math.floor(y0));
  const endX = Math.min(width, Math.ceil(x0 + w));
  const endY = Math.min(height, Math.ceil(y0 + h));
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const idx = (y * width + x) * 4;
      rgba[idx] = color[0];
      rgba[idx + 1] = color[1];
      rgba[idx + 2] = color[2];
      rgba[idx + 3] = color[3];
    }
  }
}

interface ProjectedPoint {
  x: number;
  y: number;
  z: number;
}

function projectPoint(
  point: Vector3,
  camPos: Vector3,
  camTarget: Vector3,
  fovDeg: number,
  width: number,
  height: number,
): ProjectedPoint | null {
  const basis = computeCameraLookBasis(camPos, camTarget);
  const vx = point.x - camPos.x;
  const vy = point.y - camPos.y;
  const vz = point.z - camPos.z;

  const camX = vx * basis.right.x + vy * basis.right.y + vz * basis.right.z;
  const camY = vx * basis.up.x + vy * basis.up.y + vz * basis.up.z;
  const camZ =
    vx * basis.forward.x + vy * basis.forward.y + vz * basis.forward.z;

  if (camZ <= 0.15) return null;

  const aspect = width / Math.max(1, height);
  const f = 1 / Math.tan((fovDeg * Math.PI) / 180 / 2);
  const ndcX = (camX * f) / (aspect * camZ);
  const ndcY = (camY * f) / camZ;

  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    z: camZ,
  };
}

function drawProjectedBox(
  rgba: Uint8Array,
  width: number,
  height: number,
  center: Vector3,
  dims: { width: number; height: number; depth: number },
  camPos: Vector3,
  camTarget: Vector3,
  fovDeg: number,
  color: [number, number, number, number],
): void {
  const hw = dims.width / 2;
  const hh = dims.height / 2;
  const hd = dims.depth / 2;
  const corners: Vector3[] = [
    { x: center.x - hw, y: center.y - hh, z: center.z - hd },
    { x: center.x + hw, y: center.y - hh, z: center.z - hd },
    { x: center.x + hw, y: center.y + hh, z: center.z - hd },
    { x: center.x - hw, y: center.y + hh, z: center.z - hd },
    { x: center.x - hw, y: center.y - hh, z: center.z + hd },
    { x: center.x + hw, y: center.y - hh, z: center.z + hd },
    { x: center.x + hw, y: center.y + hh, z: center.z + hd },
    { x: center.x - hw, y: center.y + hh, z: center.z + hd },
  ];
  const projected = corners.map((c) =>
    projectPoint(c, camPos, camTarget, fovDeg, width, height),
  );
  const edges: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ];
  for (const [a, b] of edges) {
    const pa = projected[a];
    const pb = projected[b];
    if (pa && pb) {
      drawLine(rgba, width, height, pa.x, pa.y, pb.x, pb.y, color);
    }
  }
}

export function renderFallbackRgbaBuffer(options: {
  scene: Previs3DScene;
  cameraPosition: Vector3;
  cameraTarget: Vector3;
  focalLengthMm: number;
  sensorWidthMm: number;
  width: number;
  height: number;
  timeSec: number;
}): Uint8Array {
  const {
    scene,
    cameraPosition,
    cameraTarget,
    focalLengthMm,
    sensorWidthMm,
    width,
    height,
    timeSec,
  } = options;
  const rgba = new Uint8Array(width * height * 4);
  const lighting = computeSunLighting(scene.lighting);
  const skyRgb = parseHexRgb(
    scene.terrain.skyColor ?? lighting.skyColor,
    [30, 41, 59],
  );
  const groundRgb = parseHexRgb(scene.terrain.groundColor, [24, 30, 42]);

  const horizonY = Math.floor(height * 0.45);
  drawFilledRect(rgba, width, height, 0, 0, width, horizonY, [
    skyRgb[0],
    skyRgb[1],
    skyRgb[2],
    255,
  ]);
  drawFilledRect(rgba, width, height, 0, horizonY, width, height - horizonY, [
    groundRgb[0],
    groundRgb[1],
    groundRgb[2],
    255,
  ]);

  const fovDeg = focalLengthToVerticalFovDeg(
    focalLengthMm,
    sensorWidthMm,
    width / Math.max(1, height),
  );

  if (scene.terrain.showGrid) {
    const half = Math.min(20, Math.round(scene.terrain.width / 2));
    const step = Math.max(2, Math.round(scene.terrain.gridSize));
    const gridColor: [number, number, number, number] = [65, 82, 108, 255];
    for (let x = -half; x <= half; x += step) {
      const p0 = projectPoint(
        { x, y: 0, z: -half },
        cameraPosition,
        cameraTarget,
        fovDeg,
        width,
        height,
      );
      const p1 = projectPoint(
        { x, y: 0, z: half },
        cameraPosition,
        cameraTarget,
        fovDeg,
        width,
        height,
      );
      if (p0 && p1) {
        drawLine(rgba, width, height, p0.x, p0.y, p1.x, p1.y, gridColor);
      }
    }
    for (let z = -half; z <= half; z += step) {
      const p0 = projectPoint(
        { x: -half, y: 0, z },
        cameraPosition,
        cameraTarget,
        fovDeg,
        width,
        height,
      );
      const p1 = projectPoint(
        { x: half, y: 0, z },
        cameraPosition,
        cameraTarget,
        fovDeg,
        width,
        height,
      );
      if (p0 && p1) {
        drawLine(rgba, width, height, p0.x, p0.y, p1.x, p1.y, gridColor);
      }
    }
  }

  for (const prop of scene.props) {
    const dims = prop.dimensions ?? { width: 1.5, height: 1.5, depth: 1.5 };
    const scaled = {
      width: dims.width * prop.scale.x,
      height: dims.height * prop.scale.y,
      depth: dims.depth * prop.scale.z,
    };
    const rgb = parseHexRgb(prop.color, [203, 213, 225]);
    drawProjectedBox(
      rgba,
      width,
      height,
      {
        x: prop.position.x,
        y: prop.position.y + scaled.height / 2,
        z: prop.position.z,
      },
      scaled,
      cameraPosition,
      cameraTarget,
      fovDeg,
      [rgb[0], rgb[1], rgb[2], 255],
    );
  }

  for (const char of scene.characters) {
    const state = evaluateCharacterAtTime(char, timeSec);
    const rgb = parseHexRgb(char.color, [96, 165, 250]);
    const h =
      state.pose === "lie"
        ? 0.35
        : state.pose === "crouch"
          ? char.height * 0.65
          : char.height;
    drawProjectedBox(
      rgba,
      width,
      height,
      {
        x: state.position.x,
        y: state.position.y + h / 2,
        z: state.position.z,
      },
      { width: 0.48, height: h, depth: 0.32 },
      cameraPosition,
      cameraTarget,
      fovDeg,
      [rgb[0], rgb[1], rgb[2], 255],
    );
  }

  return rgba;
}

export function composeRgbaGrid2x2(
  quads: [
    { rgba: Uint8Array; width: number; height: number },
    { rgba: Uint8Array; width: number; height: number },
    { rgba: Uint8Array; width: number; height: number },
    { rgba: Uint8Array; width: number; height: number },
  ],
  gap = 4,
): { rgba: Uint8Array; width: number; height: number } {
  const cellW = quads[0].width;
  const cellH = quads[0].height;
  const totalW = cellW * 2 + gap;
  const totalH = cellH * 2 + gap;
  const out = new Uint8Array(totalW * totalH * 4);

  // 背景填充深色分割线。
  for (let i = 0; i < out.length; i += 4) {
    out[i] = 15;
    out[i + 1] = 17;
    out[i + 2] = 23;
    out[i + 3] = 255;
  }

  const placements: Array<[number, number, number]> = [
    [0, 0, 0],
    [1, cellW + gap, 0],
    [2, 0, cellH + gap],
    [3, cellW + gap, cellH + gap],
  ];

  for (const [idx, ox, oy] of placements) {
    const cell = quads[idx];
    if (!cell) continue;
    for (let y = 0; y < cell.height; y += 1) {
      const srcOffset = y * cell.width * 4;
      const dstOffset = ((oy + y) * totalW + ox) * 4;
      out.set(
        cell.rgba.subarray(srcOffset, srcOffset + cell.width * 4),
        dstOffset,
      );
    }
  }

  return { rgba: out, width: totalW, height: totalH };
}
