import { describe, expect, it } from "vitest";

import type { AxNode } from "./ax-tree.js";
import type {
  ComputerUseExecutor,
  CuAppInfo,
  CuObservation,
  CuRaster,
} from "./executor.js";
import {
  type CuGovernanceValues,
  createComputerUseService,
} from "./service.js";

const governance: CuGovernanceValues = {
  actionTimeoutMs: 10_000,
  observeMaxBytes: 32_768,
  screenshotMaxBytes: 262_144,
  maxActionsPerRun: 3,
  sessionMaxMs: 1_800_000,
};

const tree: AxNode = {
  role: "group",
  title: "Keypad",
  children: [
    { role: "button", title: "7", states: ["pressable"], actions: ["AXPress"] },
    { role: "button", title: "8", states: ["pressable"], actions: ["AXPress"] },
  ],
};

function fakeRaster(overrides: Partial<CuRaster> = {}): CuRaster {
  return {
    frameId: "frame-1",
    mimeType: "image/png",
    width: 230,
    height: 408,
    base64: "aW1hZ2U=",
    blackFrame: false,
    ...overrides,
  };
}

function fakeExecutor(overrides: Partial<ComputerUseExecutor> = {}) {
  const calls: string[] = [];
  let frameSeq = 0;
  const executor: ComputerUseExecutor = {
    id: "fake",
    available: true,
    async listApps(): Promise<CuAppInfo[]> {
      calls.push("listApps");
      return [
        {
          pid: 1,
          name: "计算器",
          bundleId: "com.apple.calculator",
          active: true,
        },
      ];
    },
    async listWindows() {
      return [
        {
          windowId: 6363,
          title: "计算器",
          subrole: "AXStandardWindow",
          bounds: [990, 382, 230, 408],
          main: true,
          focused: true,
        },
      ];
    },
    async observe(): Promise<CuObservation> {
      calls.push("observe");
      return {
        app: { pid: 1, bundleId: "com.apple.calculator", name: "计算器" },
        window: {
          windowId: 6363,
          title: "计算器",
          bounds: [990, 382, 230, 408],
        },
        root: tree,
      };
    },
    async capture() {
      calls.push("capture");
      return fakeRaster({ frameId: `frame-${++frameSeq}` });
    },
    async click(_appRef, target) {
      calls.push(`click:${JSON.stringify(target)}`);
      return { actionSent: true, detail: "已点击" };
    },
    async typeText(_appRef, text) {
      calls.push(`type:${text}`);
      return { actionSent: true, detail: "已输入" };
    },
    async accessStatus() {
      return {
        accessibility: "granted",
        screen: "granted",
        hint: "权限已就绪",
      };
    },
    async stop() {
      calls.push("stop");
    },
    ...overrides,
  };
  return { executor, calls };
}

const APP = { bundleId: "com.apple.calculator" };

describe("ComputerUseService：执行器不可用必须 fail loud", () => {
  it("所有工具面显式报 unavailable（isError + 原因），不冒充成功", async () => {
    const service = createComputerUseService({
      executor: {
        ...fakeExecutor().executor,
        id: "unavailable",
        available: false,
        unavailableReason: "平台不支持",
      },
      governance: () => governance,
    });
    for (const result of [
      await service.listApps(),
      await service.requestAccess(),
      await service.getState(APP, {}),
      await service.screenshot(APP),
    ]) {
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("平台不支持");
    }
  });
});

describe("ComputerUseService：观察", () => {
  it("getAppState 返回树文本 + structuredContent", async () => {
    const { executor } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    const result = await service.getState(APP, {});
    expect(result.isError).toBeUndefined();
    const first = result.content[0];
    expect(first?.type).toBe("text");
    expect(first?.type === "text" ? first.text : "").toContain(
      "[1] button 7 (pressable)",
    );
    expect(result.structuredContent?.state_id).toMatch(/^s-\d+$/);
    expect(result.structuredContent?.element_count).toBe(3);
  });

  it("getAppState 观察预算生效（治理 observeMaxBytes）", async () => {
    const { executor } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => ({ ...governance, observeMaxBytes: 4_096 }),
    });
    const big: AxNode = {
      role: "group",
      title: "L0",
      children: Array.from({ length: 200 }, (_, i) => ({
        role: "button",
        title: `btn-${i}-${"y".repeat(40)}`,
      })),
    };
    const swapped = fakeExecutor({
      observe: async () => ({
        app: { pid: 1, bundleId: "x", name: "x" },
        window: { windowId: 1, title: "x" },
        root: big,
      }),
    });
    const service2 = createComputerUseService({
      executor: swapped.executor,
      governance: () => ({ ...governance, observeMaxBytes: 4_096 }),
    });
    const result = await service2.getState(APP, {});
    expect(result.structuredContent?.trimmed).toBeGreaterThan(0);
  });

  it("黑帧截图 → permission_denied + 引导（不信权限查询）", async () => {
    const { executor } = fakeExecutor({
      capture: async () => fakeRaster({ blackFrame: true }),
      accessStatus: async () => ({
        accessibility: "granted",
        screen: "granted",
        hint: "",
      }),
    });
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    const result = await service.screenshot(APP);
    expect(result.isError).toBe(true);
    expect((result.structuredContent?.error as { code?: string })?.code).toBe(
      "permission_denied",
    );
    expect(JSON.stringify(result)).toContain("屏幕录制");
  });

  it("正常截图 → image 内容块 + structuredContent.image", async () => {
    const { executor } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    const result = await service.screenshot(APP);
    expect(result.isError).toBeUndefined();
    expect(
      result.content.some((c) => c.type === "image" && c.data === "aW1hZ2U="),
    ).toBe(true);
    expect(result.structuredContent?.image).toMatchObject({
      mimeType: "image/png",
      width: 230,
      height: 408,
    });
  });

  it("requestAccess 返回 permissionStatus 形状", async () => {
    const { executor } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    const result = await service.requestAccess();
    expect(result.structuredContent?.permissionStatus).toEqual({
      accessibility: "granted",
      screen: "granted",
      pending: false,
    });
  });

  it("requestAccess：仍有权限未授予时标记 pending 并要求稍后再查", async () => {
    const { executor } = fakeExecutor({
      async accessStatus() {
        return {
          accessibility: "granted",
          screen: "denied",
          automation: "denied",
          hint: "缺少权限：屏幕录制（截屏）、自动化（System Events 桥接）",
        };
      },
    });
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    const result = await service.requestAccess();
    expect(result.structuredContent?.pending).toBe(true);
    expect(result.structuredContent?.permissionStatus).toMatchObject({
      screen: "denied",
      automation: "denied",
      pending: true,
    });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("不要结束回合"),
    });
  });
});

describe("ComputerUseService：动作", () => {
  it("元素索引点击：先观察建立树，索引有效则下发并回 actionSent", async () => {
    const { executor, calls } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    await service.getState(APP, {});
    const result = await service.click(
      APP,
      { type: "element", index: 1 },
      "run-A",
    );
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.actionSent).toBe(true);
    expect(calls).toContain('click:{"kind":"element","index":1}');
  });

  it("索引不在最新树 → element_unavailable（fail closed）", async () => {
    const { executor } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    await service.getState(APP, {});
    const result = await service.click(
      APP,
      { type: "element", index: 99 },
      "run-A",
    );
    expect(result.isError).toBe(true);
    expect((result.structuredContent?.error as { code?: string })?.code).toBe(
      "element_unavailable",
    );
  });

  it("坐标过期帧 → element_stale（retry=reobserve）", async () => {
    const { executor } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    await service.getState(APP, { includeScreenshot: true });
    // 新一帧到达后旧坐标过期：再截一张推进 frameId
    await service.screenshot(APP);
    const result = await service.click(
      APP,
      { type: "coordinate", x: 10, y: 10, frameId: "frame-1" },
      "run-A",
    );
    expect(result.isError).toBe(true);
    expect((result.structuredContent?.error as { code?: string })?.code).toBe(
      "element_stale",
    );
  });

  it("租约互斥：run-B 在 run-A 持有期间 → controller_busy", async () => {
    const { executor } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    await service.getState(APP, {});
    await service.click(APP, { type: "element", index: 1 }, "run-A");
    const result = await service.click(
      APP,
      { type: "element", index: 1 },
      "run-B",
    );
    expect(result.isError).toBe(true);
    const error = result.structuredContent?.error as {
      code?: string;
      owner?: string;
    };
    expect(error?.code).toBe("controller_busy");
    expect(error?.owner).toBe("run-A");
  });

  it("stop 释放租约：下一个 run 可接管", async () => {
    const { executor, calls } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    await service.getState(APP, {});
    await service.click(APP, { type: "element", index: 1 }, "run-A");
    await service.stop("run-A");
    expect(calls).toContain("stop");
    const result = await service.click(
      APP,
      { type: "element", index: 1 },
      "run-B",
    );
    expect(result.isError).toBeUndefined();
  });

  it("单 run 动作上限（治理 maxActionsPerRun）", async () => {
    const { executor } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    await service.getState(APP, {});
    await service.click(APP, { type: "element", index: 1 }, "run-A");
    await service.click(APP, { type: "element", index: 1 }, "run-A");
    await service.click(APP, { type: "element", index: 1 }, "run-A");
    const result = await service.click(
      APP,
      { type: "element", index: 1 },
      "run-A",
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("达到上限");
  });

  it("type 走同一套校验与租约", async () => {
    const { executor, calls } = fakeExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    await service.getState(APP, {});
    const result = await service.typeText(APP, "hello", undefined, "run-A");
    expect(result.isError).toBeUndefined();
    expect(calls).toContain("type:hello");
  });

  it("透传 query/since 观察参数与 effect/hint/next_call 结果契约", async () => {
    const observeParams: unknown[] = [];
    const { executor } = fakeExecutor({
      async observe(_app, context) {
        observeParams.push({
          query: context?.query,
          since: context?.since,
          maxElements: context?.maxElements,
        });
        return {
          binding: "pid:1:win:6363",
          app: { pid: 1, bundleId: "com.apple.calculator", name: "计算器" },
          window: { windowId: 6363, title: "计算器" },
          root: tree,
          snapshotId: "s00000010",
          uiTreeRevision: 3,
          treeDiff: '+ [7] button "等于"',
          sinceStatus: "diff",
        };
      },
      async setValue(_app, params) {
        return {
          actionSent: true,
          detail: `set_value=${params.value}`,
          effect: "confirmed",
          route: "accessibility",
          committed: "committed",
        };
      },
      async invokeMenu(_app, params) {
        return {
          actionSent: false,
          detail: `menu=${params.path.join(">")}`,
          effect: "refused",
          route: "accessibility",
          refusal: {
            code: "background_unavailable",
            message: "需前景激活菜单",
          },
          hint: "重试 foreground",
          nextCall: {
            tool: "invoke_menu",
            arguments: { delivery_mode: "foreground" },
          },
        };
      },
      async verifyState() {
        return {
          actionSent: true,
          detail: "断言通过",
          effect: "confirmed",
          evidence: [{ kind: "value_readback", detail: "42" }],
        };
      },
      async runSteps(_app, params) {
        return {
          actionSent: true,
          detail: `ran ${params.steps.length} steps`,
          effect: "confirmed",
          delivery: {
            mode: params.deliveryMode ?? "background",
            deliveredCount: 1,
          },
        };
      },
      async runScript() {
        return {
          actionSent: true,
          detail: "42",
          effect: "confirmed",
        };
      },
    });
    const service = createComputerUseService({
      executor,
      governance: () => ({ ...governance, maxActionsPerRun: 10 }),
    });
    const obs = await service.getState(APP, {
      query: "等于",
      since: "latest",
      maxElements: 100,
    });
    expect(observeParams[0]).toEqual({
      query: "等于",
      since: "latest",
      maxElements: 100,
    });
    expect(obs.structuredContent).toMatchObject({
      snapshot_id: "s00000010",
      ui_tree_revision: 3,
      since_status: "diff",
    });

    const sv = await service.setValue!(
      APP,
      { target: { type: "element", index: 1 }, value: "99" },
      "run-A",
    );
    expect(sv.structuredContent).toMatchObject({
      effect: "confirmed",
      route: "accessibility",
      committed: "committed",
    });

    const menu = await service.invokeMenu!(
      APP,
      { path: ["文件", "保存"], deliveryMode: "background" },
      "run-A",
    );
    expect(menu.isError).toBe(true);
    expect(menu.structuredContent?.error).toMatchObject({
      code: "background_unavailable",
      next_call: {
        tool: "invoke_menu",
        arguments: { delivery_mode: "foreground" },
      },
    });

    const vs = await service.verifyState!(
      APP,
      { expect: [{ element: { selector: { role: "button" }, exists: true } }] },
      "run-A",
    );
    expect(vs.structuredContent).toMatchObject({
      effect: "confirmed",
      evidence: [{ kind: "value_readback", detail: "42" }],
    });

    const rs = await service.runSteps!(
      APP,
      { steps: [{ tool: "click", args: { role: "button", name: "7" } }] },
      "run-A",
    );
    expect(rs.structuredContent).toMatchObject({
      effect: "confirmed",
      delivery: { mode: "background", deliveredCount: 1 },
    });

    const scriptRes = await service.runScript!(
      { script: "return 42;" },
      "run-A",
    );
    expect(scriptRes.structuredContent).toMatchObject({ effect: "confirmed" });

    // 验证 isError: true（即便无 effect: "refused"）仍透出错误状态，且 observeMaxBytes 约束 treeDiff。
    executor.observe = async () => ({
      binding: "pid:42:win:7",
      app: { pid: 42, bundleId: APP.bundleId, name: "Calc" },
      window: { windowId: 7, title: "Calc" },
      root: { role: "AXWindow", title: "Calc", children: [] },
      treeMarkdown: "M".repeat(governance.observeMaxBytes + 4096),
      treeDiff: "D".repeat(governance.observeMaxBytes + 4096),
    });
    executor.zoom = async () => ({
      actionSent: false,
      isError: true,
      detail: "zoom region out of bounds",
    });
    const zoomErr = await service.zoom!(
      APP,
      { x1: 0, y1: 0, x2: 10, y2: 10 },
      "run-A",
    );
    expect(zoomErr.isError).toBe(true);
    const cappedObs = await service.getState(APP, {}, { runId: "run-A" });
    expect(
      Buffer.byteLength(
        String(cappedObs.structuredContent?.tree_diff ?? ""),
        "utf8",
      ),
    ).toBeLessThanOrEqual(governance.observeMaxBytes);
    expect(
      Buffer.byteLength(
        String(cappedObs.structuredContent?.tree_markdown ?? ""),
        "utf8",
      ),
    ).toBeLessThanOrEqual(governance.observeMaxBytes);
  });
});
