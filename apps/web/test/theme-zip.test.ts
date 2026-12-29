// @vitest-environment jsdom

import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import {
  createThemesZip,
  extractThemeJsonFilesFromZip,
  triggerBrowserDownload,
} from "../src/components/workbench/zcode/lib/themeZip";

describe("themeZip ZIP 主题包", () => {
  it("支持多主题 UTF-8 JSON 往返与中文文件名", async () => {
    const zip = createThemesZip([
      {
        name: "ocean-copy.json",
        content: JSON.stringify({ id: "ocean-copy", name: "深海副本" }),
      },
      {
        name: "深海青.json",
        content: JSON.stringify({ id: "ocean-cyan", name: "深海青" }),
      },
    ]);
    const extracted = await extractThemeJsonFilesFromZip(zip);
    expect(extracted).toHaveLength(2);
    expect(extracted[0]?.name).toBe("ocean-copy.json");
    expect(JSON.parse(extracted[0]?.content ?? "{}").name).toBe("深海副本");
    expect(extracted[1]?.name).toBe("深海青.json");
    expect(JSON.parse(extracted[1]?.content ?? "{}").id).toBe("ocean-cyan");
  });

  it("支持 DEFLATE 压缩并忽略目录、macOS 辅助文件与非 JSON", async () => {
    const zip = zipSync(
      {
        "themes/": strToU8(""),
        "__MACOSX/._alpha.json": strToU8("ignored"),
        "themes/readme.txt": strToU8("notes"),
        "themes/alpha.json": strToU8(
          JSON.stringify({ id: "alpha", name: "Alpha 主题" }),
        ),
      },
      { level: 6 },
    );
    const extracted = await extractThemeJsonFilesFromZip(zip);
    expect(extracted).toEqual([
      {
        name: "themes/alpha.json",
        content: JSON.stringify({ id: "alpha", name: "Alpha 主题" }),
      },
    ]);
  });

  it("拒绝空集合、重复文件名、路径穿越和压缩包内无 JSON", async () => {
    expect(() => createThemesZip([])).toThrow("至少选择一个主题");
    expect(() =>
      createThemesZip([
        { name: "dup.json", content: "{}" },
        { name: "dup.json", content: "{}" },
      ]),
    ).toThrow("重复");
    expect(() =>
      createThemesZip([{ name: "../evil.json", content: "{}" }]),
    ).toThrow("不安全路径");

    const noJson = zipSync({ "note.txt": strToU8("hello") }, { level: 0 });
    await expect(extractThemeJsonFilesFromZip(noJson)).rejects.toThrow(
      "未找到主题 JSON 文件",
    );
  });

  it("拒绝损坏的 ZIP 数据", async () => {
    await expect(
      extractThemeJsonFilesFromZip(new Uint8Array([1, 2, 3, 4])),
    ).rejects.toThrow("ZIP 文件损坏或格式不支持");
    const valid = createThemesZip([
      { name: "ok.json", content: '{"id":"ok","name":"OK"}' },
    ]);
    await expect(
      extractThemeJsonFilesFromZip(valid.slice(0, 12)),
    ).rejects.toThrow("ZIP 文件损坏或格式不支持");
  });

  it("触发下载时创建并释放 Blob URL", () => {
    const created: string[] = [];
    const revoked: string[] = [];
    const clicks: string[] = [];
    const createObjectURLDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      "createObjectURL",
    );
    const revokeObjectURLDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      "revokeObjectURL",
    );
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: (blob: Blob) => {
        created.push(blob.type);
        return "blob:theme";
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: (url: string) => {
        revoked.push(url);
      },
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function captureDownload(this: HTMLAnchorElement) {
        clicks.push(this.download);
      });

    vi.useFakeTimers();
    triggerBrowserDownload("theme.json", "{}", "application/json");
    expect(created).toEqual(["application/json"]);
    expect(clicks).toEqual(["theme.json"]);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(revoked).toEqual(["blob:theme"]);
    vi.useRealTimers();

    if (createObjectURLDescriptor) {
      Object.defineProperty(URL, "createObjectURL", createObjectURLDescriptor);
    }
    if (revokeObjectURLDescriptor) {
      Object.defineProperty(URL, "revokeObjectURL", revokeObjectURLDescriptor);
    }
    clickSpy.mockRestore();
  });
});
