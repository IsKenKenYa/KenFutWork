import { createEmptyCanvasDocument } from "@kenfutwork/shared";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ json: vi.fn() }));
vi.mock("../src/components/workbench/zcode/host/surfaceApi.js", () => ({
  surfaceJson: mocks.json,
}));

import {
  designCanvasReferenceReplaced,
  ensureDesignCanvasEntry,
  resolveDesignDocumentEntry,
} from "../src/components/workbench/zcode/host/canvasDocumentNavigation.js";
import {
  clearPendingDocumentIntent,
  hasPendingDocumentIntent,
} from "../src/components/workbench/zcode/host/conversationWorkContext.js";
import { createHostWorkbenchNavigation } from "../src/components/workbench/zcode/host/workbenchNavigation.js";

const projectId = "10000000-0000-4000-8000-000000000001";
const primaryId = "20000000-0000-4000-8000-000000000001";
const secondId = "20000000-0000-4000-8000-000000000002";
const revision = "a".repeat(64);

beforeEach(() => mocks.json.mockReset());

describe("ensureDesignCanvasEntry", () => {
  test("主画布优先", async () => {
    mocks.json.mockResolvedValue({
      canvases: [
        { id: secondId, name: "副画布", isPrimary: false },
        { id: primaryId, name: "主画布", isPrimary: true },
      ],
    });
    await expect(ensureDesignCanvasEntry(projectId)).resolves.toEqual({
      documentId: primaryId,
      title: "主画布",
    });
  });

  test("没有主画布时退回第一个，不新建", async () => {
    mocks.json.mockResolvedValue({
      canvases: [
        { id: secondId, name: "副画布", isPrimary: false },
        { id: primaryId, name: "别的", isPrimary: false },
      ],
    });
    await expect(ensureDesignCanvasEntry(projectId)).resolves.toEqual({
      documentId: secondId,
      title: "副画布",
    });
    expect(
      mocks.json.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
  });

  test("项目一个画布都没有时自动建一个再返回", async () => {
    mocks.json.mockResolvedValueOnce({ canvases: [] }).mockResolvedValueOnce({
      canvas: {
        id: primaryId,
        name: "未命名画布",
        projectId,
        revision,
        content: createEmptyCanvasDocument({
          id: primaryId,
          title: "未命名画布",
        }),
      },
    });
    await expect(ensureDesignCanvasEntry(projectId)).resolves.toEqual({
      documentId: primaryId,
      title: "未命名画布",
    });
    const post = mocks.json.mock.calls.find(
      ([, init]) => init?.method === "POST",
    );
    expect(String(post?.[0])).toBe(`/api/projects/${projectId}/canvases`);
    const body = JSON.parse(String(post?.[1]?.body));
    expect(body.name).toBe("未命名画布");
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("建出来的画布不属于本项目时不返回它（防串项目）", async () => {
    mocks.json.mockResolvedValueOnce({ canvases: [] }).mockResolvedValueOnce({
      canvas: {
        id: primaryId,
        name: "别人的",
        projectId: "99999999-0000-4000-8000-000000000009",
        revision,
        content: createEmptyCanvasDocument({ id: primaryId, title: "别人的" }),
      },
    });
    await expect(ensureDesignCanvasEntry(projectId)).rejects.toThrow(
      /画布创建失败/,
    );
  });

  test("列表契约不符时给出可读原因", async () => {
    mocks.json.mockResolvedValue({ nope: true });
    await expect(ensureDesignCanvasEntry(projectId)).rejects.toThrow(
      /画布列表不可用/,
    );
  });

  test("主画布文件缺失时改用仍可加载的画布", async () => {
    mocks.json.mockResolvedValue({
      canvases: [
        { id: secondId, name: "副画布", isPrimary: false },
        { id: primaryId, name: "主画布", isPrimary: true, fileMissing: true },
      ],
    });
    await expect(ensureDesignCanvasEntry(projectId)).resolves.toEqual({
      documentId: secondId,
      title: "副画布",
    });
    expect(
      mocks.json.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
  });

  test("旧标签的 preferredDocumentId 可加载时优先恢复它", async () => {
    mocks.json.mockResolvedValue({
      canvases: [
        { id: secondId, name: "副画布", isPrimary: false },
        { id: primaryId, name: "主画布", isPrimary: true },
      ],
    });
    await expect(ensureDesignCanvasEntry(projectId, secondId)).resolves.toEqual(
      { documentId: secondId, title: "副画布" },
    );
  });

  test("preferred 文件缺失时跳过它并回落主画布", async () => {
    mocks.json.mockResolvedValue({
      canvases: [
        { id: secondId, name: "副画布", isPrimary: false, fileMissing: true },
        { id: primaryId, name: "主画布", isPrimary: true },
      ],
    });
    await expect(ensureDesignCanvasEntry(projectId, secondId)).resolves.toEqual(
      { documentId: primaryId, title: "主画布" },
    );
  });

  test("所有画布文件都缺失时新建一个再返回", async () => {
    mocks.json
      .mockResolvedValueOnce({
        canvases: [
          { id: secondId, name: "副画布", isPrimary: false, fileMissing: true },
        ],
      })
      .mockResolvedValueOnce({
        canvas: {
          id: primaryId,
          name: "未命名画布",
          projectId,
          revision,
          content: createEmptyCanvasDocument({
            id: primaryId,
            title: "未命名画布",
          }),
        },
      });
    await expect(ensureDesignCanvasEntry(projectId, secondId)).resolves.toEqual(
      { documentId: primaryId, title: "未命名画布" },
    );
    expect(
      mocks.json.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(true);
  });
});

/**
 * 回归锁：宿主在没有文档标签时只能给出 `{title:"画布"}` 且没有 documentId。
 * 直接拿它开标签就会留下一个空白标签，画布视图再请求真实画布时得到第二个标签
 * （2026-10-20 用户截图：空白的「画布」与「未命名画布」并排）。
 * 正确用法是先 ensureDesignCanvasEntry 拿到真实 documentId 再开。
 */
describe("Design 入口不产生空白标签", () => {
  test("无文档标签时 resolveDesignDocumentEntry 确实给不出 documentId", () => {
    const entry = resolveDesignDocumentEntry(null, {
      projectId,
      workspaceKey: "k",
    });
    expect(entry.documentId).toBeUndefined();
    expect(entry.title).toBe("画布");
  });

  test("补上 ensureDesignCanvasEntry 后拿到的是真实画布文档", async () => {
    mocks.json.mockResolvedValue({
      canvases: [{ id: primaryId, name: "主画布", isPrimary: true }],
    });
    const blank = resolveDesignDocumentEntry(null, {
      projectId,
      workspaceKey: "k",
    });
    const canvasEntry = await ensureDesignCanvasEntry(projectId);
    expect(canvasEntry.documentId).toBeTruthy();
    expect(blank.documentId ?? canvasEntry.documentId).toBe(primaryId);
  });
});

/**
 * 回归锁：旧标签指向的画布文件缺失时，宿主关闭残留标签、打开可用画布，
 * 并只提示一次（提示由入口锁 lastDesignEntryRef 保证不重复）。
 */
describe("Design 旧引用缺失的清理信号", () => {
  test("旧引用被替换时返回 true，触发清理与提示", async () => {
    mocks.json.mockResolvedValue({
      canvases: [
        { id: primaryId, name: "主画布", isPrimary: true },
        { id: secondId, name: "已丢失", isPrimary: false, fileMissing: true },
      ],
    });
    const resolved = await ensureDesignCanvasEntry(projectId, secondId);
    expect(resolved.documentId).toBe(primaryId);
    expect(designCanvasReferenceReplaced(secondId, resolved.documentId)).toBe(
      true,
    );
  });

  test("旧引用仍可加载时不提示", async () => {
    mocks.json.mockResolvedValue({
      canvases: [
        { id: primaryId, name: "主画布", isPrimary: true },
        { id: secondId, name: "旧画布", isPrimary: false },
      ],
    });
    const resolved = await ensureDesignCanvasEntry(projectId, secondId);
    expect(resolved.documentId).toBe(secondId);
    expect(designCanvasReferenceReplaced(secondId, resolved.documentId)).toBe(
      false,
    );
  });

  test("首进 Design 没有旧引用时不提示", () => {
    expect(designCanvasReferenceReplaced(undefined, primaryId)).toBe(false);
  });
});

describe("Design 深链目标锁定（防止先误载默认画布 A 再切到 B）", () => {
  test("syncNavigation 收到 documentTarget 时立即标记待解析意图，销毁或清理后释放", () => {
    clearPendingDocumentIntent();
    expect(hasPendingDocumentIntent()).toBe(false);
    const nav = createHostWorkbenchNavigation(null, ["code", "design"]);
    nav.syncNavigation({
      availableModes: ["code", "design"],
      mode: "design",
      documentTarget: { resourceType: "canvas", documentId: secondId },
    });
    expect(hasPendingDocumentIntent()).toBe(true);
    clearPendingDocumentIntent(secondId);
    expect(hasPendingDocumentIntent()).toBe(false);
    nav.syncNavigation({
      availableModes: ["code", "design"],
      mode: "design",
      documentTarget: { resourceType: "canvas", documentId: primaryId },
    });
    expect(hasPendingDocumentIntent()).toBe(true);
    nav.dispose();
    expect(hasPendingDocumentIntent()).toBe(false);
  });
});
