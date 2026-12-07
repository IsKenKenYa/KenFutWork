import { describe, expect, it } from "vitest";
import {
  mapActionResult,
  mapDriverApps,
  mapDriverWindows,
  mapElementsToAxTree,
  mapPermissionStatus,
} from "./cua-driver-mapper.js";

describe("cua-driver 响应映射器", () => {
  it("仅保留运行中应用并保留 bundleId / pid / launchPath", () => {
    const apps = mapDriverApps({
      structuredContent: {
        apps: [
          {
            pid: 123,
            name: "计算器",
            bundle_id: "com.apple.calculator",
            active: true,
            running: true,
            launch_path: "/System/Applications/Calculator.app",
          },
          {
            pid: null,
            name: "备忘录",
            bundle_id: "com.apple.Notes",
            active: false,
            running: false,
          },
        ],
      },
    });
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({
      pid: 123,
      name: "计算器",
      bundleId: "com.apple.calculator",
      active: true,
    });
  });

  it("将 cua-driver elements 还原为带 elementTokens 的 AxNode 树", () => {
    const { root, elementTokens } = mapElementsToAxTree(
      [
        {
          element_index: 0,
          element_token: "s0000000a:0",
          role: "AXGroup",
          label: "Keypad",
          parent_index: null,
        },
        {
          element_index: 1,
          element_token: "s0000000a:1",
          role: "AXButton",
          label: "7",
          actions: ["AXPress"],
          parent_index: 0,
        },
      ],
      "计算器",
    );
    expect(elementTokens).toEqual({
      0: "s0000000a:0",
      1: "s0000000a:1",
    });
    expect(root.children?.[0]?.role).toBe("group");
    expect(root.children?.[0]?.children?.[0]).toMatchObject({
      index: 1,
      role: "button",
      title: "7",
      states: ["pressable"],
    });
  });

  it("完整映射 windows 几何与聚焦字段", () => {
    const windows = mapDriverWindows({
      structuredContent: {
        windows: [
          {
            window_id: 901,
            pid: 42,
            title: "文档",
            layer: 0,
            z_index: 0,
            is_on_screen: true,
            bounds: { x: 10, y: 20, width: 800, height: 600 },
          },
        ],
      },
    });
    expect(windows[0]).toMatchObject({
      windowId: 901,
      title: "文档",
      bounds: [10, 20, 800, 600],
      main: true,
      focused: true,
    });
  });

  it("精确投影 action effect、evidence、hint 与 nextCall", () => {
    const mapped = mapActionResult("click", {
      isError: false,
      content: [{ type: "text", text: "Clicked button" }],
      structuredContent: {
        effect: "suspected_noop",
        route: "synthetic_events",
        delivery: { mode: "background", delivered_count: 1 },
        committed: "unproven",
        evidence: [{ kind: "window_change", detail: "no state change" }],
        hint: "尝试 foreground",
        next_call: {
          tool: "click",
          arguments: { delivery_mode: "foreground" },
        },
      },
    });
    expect(mapped).toMatchObject({
      actionSent: true,
      effect: "suspected_noop",
      route: "synthetic_events",
      delivery: { mode: "background", deliveredCount: 1 },
      committed: "unproven",
      hint: "尝试 foreground",
      nextCall: { tool: "click", arguments: { delivery_mode: "foreground" } },
    });
  });

  it("精确映射 refused 为 actionSent=false（除非已有步生效）", () => {
    const refused = mapActionResult("set_value", {
      isError: true,
      content: [{ type: "text", text: "stale revision" }],
      structuredContent: {
        effect: "refused",
        route: "accessibility",
        refusal: { code: "stale_revision", message: "树版本过期" },
      },
    });
    expect(refused.actionSent).toBe(false);
    expect(refused.effect).toBe("refused");
    expect(refused.refusal?.code).toBe("stale_revision");
  });

  it("mapDriverWindows 将最高 z_index 视作最前窗口（z_index=0 为最底层）", () => {
    const rows = mapDriverWindows({
      structuredContent: {
        windows: [
          {
            window_id: 10,
            title: "Back Window",
            z_index: 0,
            is_on_screen: true,
          },
          {
            window_id: 20,
            title: "Front Window",
            z_index: 2,
            is_on_screen: true,
          },
        ],
      },
    });
    expect(rows[0]).toMatchObject({
      windowId: 10,
      main: false,
      focused: false,
    });
    expect(rows[1]).toMatchObject({ windowId: 20, main: true, focused: true });
  });

  it("支持 macOS 宿主归属与 Windows 权限映射", () => {
    const macStatus = mapPermissionStatus(
      {
        content: [{ type: "text", text: "status ok" }],
        structuredContent: {
          accessibility: true,
          screen_recording: false,
          direct_capture_status: "blocked_by_screen_recording",
          source: {
            attribution: "host",
            embedded: true,
            host_bundle_id: "com.kenfutwork.desktop",
            responsible_executable:
              "/Applications/KenFutWork.app/Contents/MacOS/KenFutWork",
          },
        },
      },
      "darwin",
    );
    expect(macStatus).toMatchObject({
      accessibility: "granted",
      screen: "denied",
      source: {
        attribution: "host",
        embedded: true,
        hostBundleId: "com.kenfutwork.desktop",
      },
    });

    const winStatus = mapPermissionStatus(
      { structuredContent: { uia: true, post_message: true } },
      "win32",
    );
    expect(winStatus).toMatchObject({
      accessibility: "granted",
      screen: "granted",
      postEvents: "granted",
    });
  });
});
