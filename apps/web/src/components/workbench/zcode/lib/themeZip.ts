"use client";

import { strToU8, unzipSync, zipSync } from "fflate";

export interface ZipTextEntry {
  name: string;
  content: string;
}

const MAX_ZIP_ENTRIES = 64;
const MAX_ENTRY_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function assertSafeEntryName(rawName: string): string {
  const name = rawName.replaceAll("\\", "/");
  if (
    !name ||
    name.includes("\0") ||
    name.startsWith("/") ||
    /^[a-zA-Z]:/.test(name) ||
    name.split("/").some((segment) => segment === "..")
  ) {
    throw new Error(`压缩包内存在不安全路径：${rawName}`);
  }
  return name;
}

/** 将多个 JSON 文本条目打包为标准 ZIP 字节数组。 */
export function createThemesZip(entries: readonly ZipTextEntry[]): Uint8Array {
  if (entries.length === 0) {
    throw new Error("至少选择一个主题");
  }
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`单次最多导出 ${MAX_ZIP_ENTRIES} 个主题`);
  }
  const files: Record<string, Uint8Array> = {};
  let totalBytes = 0;
  for (const entry of entries) {
    const safeName = assertSafeEntryName(entry.name);
    if (Object.hasOwn(files, safeName)) {
      throw new Error(`导出文件名重复：${safeName}`);
    }
    const data = strToU8(entry.content);
    if (data.byteLength > MAX_ENTRY_BYTES) {
      throw new Error(`主题文件超出大小上限：${safeName}`);
    }
    totalBytes += data.byteLength;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error("导出总体积超出上限");
    }
    files[safeName] = data;
  }
  return zipSync(files, { level: 0 });
}

/** 从 ZIP 字节数组读取全部合法 `.json` 主题文件。 */
export async function extractThemeJsonFilesFromZip(
  bytes: Uint8Array,
): Promise<ZipTextEntry[]> {
  if (bytes.byteLength > MAX_TOTAL_BYTES * 2) {
    throw new Error("ZIP 文件体积超出上限");
  }
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(bytes, {
      filter: (file) => {
        assertSafeEntryName(file.name);
        const baseName = file.name.split("/").pop() ?? "";
        return (
          !file.name.endsWith("/") &&
          !file.name.startsWith("__MACOSX/") &&
          !baseName.startsWith("._") &&
          baseName.toLowerCase().endsWith(".json")
        );
      },
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("压缩包内存在不安全路径")
    ) {
      throw error;
    }
    throw new Error("ZIP 文件损坏或格式不支持");
  }
  const names = Object.keys(unpacked);
  if (names.length > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP 条目数超过上限（最多 ${MAX_ZIP_ENTRIES} 个）`);
  }
  if (names.length === 0) {
    throw new Error("压缩包内未找到主题 JSON 文件");
  }
  const results: ZipTextEntry[] = [];
  let totalUncompressed = 0;
  for (const rawName of names) {
    const data = unpacked[rawName];
    if (!data) continue;
    if (data.byteLength > MAX_ENTRY_BYTES) {
      throw new Error(`主题文件过大：${rawName}`);
    }
    totalUncompressed += data.byteLength;
    if (totalUncompressed > MAX_TOTAL_BYTES) {
      throw new Error("ZIP 解压总体积超出上限");
    }
    try {
      results.push({ name: rawName, content: utf8Decoder.decode(data) });
    } catch {
      throw new Error(`主题文件不是有效的 UTF-8 文本：${rawName}`);
    }
  }
  return results;
}

/** 触发浏览器下载字节数组或文本文件。 */
export function triggerBrowserDownload(
  filename: string,
  data: string | Uint8Array,
  mimeType: string,
): void {
  let blobPart: BlobPart;
  if (typeof data === "string") {
    blobPart = data;
  } else {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    blobPart = copy;
  }
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
