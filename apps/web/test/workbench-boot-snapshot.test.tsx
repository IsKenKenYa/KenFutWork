import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InstantWorkbenchShell } from "../src/components/workbench/instant-workbench-shell";
import {
  clearWorkbenchBootSnapshot,
  readWorkbenchBootSnapshot,
  WORKBENCH_BOOT_SNAPSHOT_KEY,
  writeWorkbenchBootSnapshot,
} from "../src/lib/workbench-boot-snapshot";

afterEach(() => {
  cleanup();
  clearWorkbenchBootSnapshot();
});

describe("工作台冷启动倒置快照与极速交互外壳（Tier 3C）", () => {
  it("本地启动快照仅保留脱敏展示字段、限额截断并在过期或损坏时安全回落 null", () => {
    const now = 1_700_000_000_000;
    const saved = writeWorkbenchBootSnapshot({
      activeMode: "design",
      availableModes: ["code", "design", "work"],
      workspaces: [
        { id: "p-1", name: "  首页改版  ", kind: "design" },
        { id: "p-1", name: "重复应去重", kind: "code" },
        { id: "p-2", name: "A".repeat(120), kind: "code" },
        { id: "", name: "空 id 跳过", kind: "code" },
      ],
      now,
    });
    expect(saved).not.toBeNull();

    const loaded = readWorkbenchBootSnapshot(now + 60_000);
    expect(loaded).toEqual({
      version: 1,
      updatedAt: now,
      activeMode: "design",
      availableModes: ["code", "design", "work"],
      workspaces: [
        { id: "p-1", name: "首页改版", kind: "design" },
        { id: "p-2", name: "A".repeat(80), kind: "code" },
      ],
    });

    // 超过 7 天过期返回 null
    expect(readWorkbenchBootSnapshot(now + 8 * 24 * 60 * 60 * 1000)).toBeNull();

    // 损坏 JSON 安全返回 null 不抛异常
    window.localStorage.setItem(WORKBENCH_BOOT_SNAPSHOT_KEY, "{broken");
    expect(readWorkbenchBootSnapshot(now)).toBeNull();
  });

  it("极速交互外壳首帧展示缓存项目与模式栏，支持提前输入与 Enter 排队衔接", () => {
    const onDraftChange = vi.fn();
    const onQueueSubmit = vi.fn();
    const view = render(
      <InstantWorkbenchShell
        snapshot={{
          version: 1,
          updatedAt: Date.now(),
          activeMode: "code",
          availableModes: ["code", "design"],
          workspaces: [
            { id: "p-1", name: "核心服务端", kind: "code" },
            { id: "p-2", name: "官网视觉稿", kind: "design" },
          ],
        }}
        draftPrompt="帮我分析冷启动耗时"
        queuedSubmit={false}
        onDraftChange={onDraftChange}
        onQueueSubmit={onQueueSubmit}
      />,
    );

    expect(screen.getByTestId("instant-workbench-shell")).toBeTruthy();
    expect(screen.getByText("核心服务端")).toBeTruthy();
    expect(screen.getByText("官网视觉稿")).toBeTruthy();

    const composer = screen.getByTestId(
      "instant-shell-composer",
    ) as HTMLTextAreaElement;
    expect(composer.value).toBe("帮我分析冷启动耗时");

    fireEvent.change(composer, { target: { value: "更新后的草稿" } });
    expect(onDraftChange).toHaveBeenCalledWith("更新后的草稿");

    // Shift+Enter 换行不触发排队提交
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
    expect(onQueueSubmit).not.toHaveBeenCalled();

    // 普通 Enter 排队等待引擎就绪自动衔接
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: false });
    expect(onQueueSubmit).toHaveBeenCalledTimes(1);

    view.unmount();
  });
});
