import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerComputerUseControlRoutes } from "../../http/computer-use-control.js";
import type { AxNode } from "./ax-tree.js";
import type {
  ComputerUseExecutor,
  CuAppInfo,
  CuObservation,
} from "./executor.js";
import {
  type CuGovernanceValues,
  createComputerUseService,
} from "./service.js";

const governance: CuGovernanceValues = {
  actionTimeoutMs: 5_000,
  observeMaxBytes: 32_768,
  screenshotMaxBytes: 262_144,
  maxActionsPerRun: 10,
  sessionMaxMs: 60_000,
};

const tree: AxNode = {
  role: "group",
  title: "Keypad",
  children: [
    { role: "button", title: "1", states: ["pressable"], actions: ["AXPress"] },
  ],
};

function createTestExecutor(overrides: Partial<ComputerUseExecutor> = {}) {
  const calls: string[] = [];
  const executor: ComputerUseExecutor = {
    id: "fake-control",
    available: true,
    async listApps(): Promise<CuAppInfo[]> {
      calls.push("listApps");
      return [
        { pid: 10, name: "Demo", bundleId: "com.example.demo", active: true },
      ];
    },
    async listWindows() {
      return [];
    },
    async observe(): Promise<CuObservation> {
      calls.push("observe");
      return {
        app: { pid: 10, bundleId: "com.example.demo", name: "Demo" },
        window: { windowId: 1, title: "Demo", bounds: [0, 0, 800, 600] },
        root: tree,
      };
    },
    async capture() {
      calls.push("capture");
      return {
        frameId: "frame-1",
        mimeType: "image/png",
        width: 800,
        height: 600,
        base64: "aW1hZ2U=",
        blackFrame: false,
      };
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

const APP = { bundleId: "com.example.demo" };
const INSTANCE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_INSTANCE_ID = "00000000-0000-4000-8000-000000000099";
const TASK_ID = "00000000-0000-4000-8000-000000000010";

describe("ComputerUseService 运行中暂停 / 接管 / 继续 / 取消控制面", () => {
  it("pause 挂起后续动作且不抢占键鼠，resume 后无缝继续执行", async () => {
    const { executor, calls } = createTestExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });

    expect(service.getControlStatus({ instanceId: INSTANCE_ID })).toMatchObject(
      {
        status: "idle",
        runId: null,
        taskId: null,
        pausedReason: null,
      },
    );

    const idlePause = await service.pauseControl({ instanceId: INSTANCE_ID });
    expect(idlePause).toMatchObject({ ok: false, code: "not_active" });

    // 先建立观察并执行首个动作，租约进入 active
    await service.getState(
      APP,
      {},
      {
        runId: "run-A",
        taskId: TASK_ID,
        instanceId: INSTANCE_ID,
      },
    );
    const firstClick = await service.click(
      APP,
      { type: "element", index: 1 },
      "run-A",
      {
        runId: "run-A",
        taskId: TASK_ID,
        instanceId: INSTANCE_ID,
      },
    );
    expect(firstClick.isError).toBeUndefined();
    expect(service.getControlStatus({ instanceId: INSTANCE_ID })).toMatchObject(
      {
        status: "active",
        runId: "run-A",
        taskId: TASK_ID,
        pausedReason: null,
        inFlightAction: false,
      },
    );

    // 用户点击暂停并接管
    const paused = await service.pauseControl({
      instanceId: INSTANCE_ID,
      taskId: TASK_ID,
      reason: "人工输入验证码",
    });
    expect(paused.ok).toBe(true);
    if (paused.ok) {
      expect(paused.state).toMatchObject({
        status: "paused",
        runId: "run-A",
        taskId: TASK_ID,
        pausedReason: "人工输入验证码",
      });
    }

    // 暂停期间发起新动作，必须挂起等待且绝不调用底层执行器
    const clickCountBefore = calls.length;
    let resolved = false;
    const pendingClick = service
      .click(APP, { type: "element", index: 1 }, "run-A", {
        runId: "run-A",
        taskId: TASK_ID,
        instanceId: INSTANCE_ID,
      })
      .then((res) => {
        resolved = true;
        return res;
      });

    await new Promise((r) => setTimeout(r, 30));
    expect(resolved).toBe(false);
    expect(calls.length).toBe(clickCountBefore);

    // 暂停期间连观察/截图也挂起，不抢夺用户焦点
    let stateResolved = false;
    const pendingObserve = service
      .getState(
        APP,
        {},
        {
          runId: "run-A",
          taskId: TASK_ID,
          instanceId: INSTANCE_ID,
        },
      )
      .then((res) => {
        stateResolved = true;
        return res;
      });
    await new Promise((r) => setTimeout(r, 20));
    expect(stateResolved).toBe(false);

    // 恢复执行后，挂起中的动作无缝继续完成
    const resumed = await service.resumeControl({
      instanceId: INSTANCE_ID,
      taskId: TASK_ID,
    });
    expect(resumed.ok).toBe(true);
    if (resumed.ok) {
      expect(resumed.state.status).toBe("active");
      expect(resumed.state.pausedReason).toBeNull();
    }

    const [clickResult, observeResult] = await Promise.all([
      pendingClick,
      pendingObserve,
    ]);
    expect(clickResult.isError).toBeUndefined();
    expect(clickResult.structuredContent?.actionSent).toBe(true);
    expect(observeResult.isError).toBeUndefined();
    expect(calls.length).toBe(clickCountBefore + 2);
  });

  it("运行中暂停允许当前在途动作收尾，并在边界阻断下一动作", async () => {
    let finishFirstClick!: () => void;
    let markFirstClickEntered!: () => void;
    const firstClickEntered = new Promise<void>((resolve) => {
      markFirstClickEntered = resolve;
    });
    const { executor, calls } = createTestExecutor({
      async click(_appRef, target) {
        calls.push(`click:${JSON.stringify(target)}`);
        if (calls.filter((c) => c.startsWith("click:")).length === 1) {
          markFirstClickEntered();
          await new Promise<void>((done) => {
            finishFirstClick = done;
          });
        }
        return { actionSent: true, detail: "已点击" };
      },
    });

    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });

    await service.getState(
      APP,
      {},
      {
        runId: "run-A",
        taskId: TASK_ID,
        instanceId: INSTANCE_ID,
      },
    );
    const firstPromise = service.click(
      APP,
      { type: "element", index: 1 },
      "run-A",
      { runId: "run-A", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    await firstClickEntered;
    const pauseRes = await service.pauseControl({
      instanceId: INSTANCE_ID,
      reason: "等待当前点击完成后接管",
    });
    expect(pauseRes.ok).toBe(true);
    if (pauseRes.ok) {
      expect(pauseRes.state.status).toBe("paused");
      expect(pauseRes.state.inFlightAction).toBe(true);
    }
    finishFirstClick();
    const firstResult = await firstPromise;
    expect(firstResult.isError).toBeUndefined();

    let secondDone = false;
    const secondPromise = service
      .click(APP, { type: "element", index: 1 }, "run-A", {
        runId: "run-A",
        taskId: TASK_ID,
        instanceId: INSTANCE_ID,
      })
      .then((res) => {
        secondDone = true;
        return res;
      });
    await new Promise((r) => setTimeout(r, 20));
    expect(secondDone).toBe(false);

    await service.resumeControl({ instanceId: INSTANCE_ID });
    const secondResult = await secondPromise;
    expect(secondResult.isError).toBeUndefined();
  });

  it("暂停挂起期间点击取消或触发 AbortSignal 立即退出并返回可读状态", async () => {
    const { executor, calls } = createTestExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });

    await service.getState(
      APP,
      {},
      {
        runId: "run-A",
        taskId: TASK_ID,
        instanceId: INSTANCE_ID,
      },
    );
    await service.pauseControl({
      instanceId: INSTANCE_ID,
      runId: "run-A",
      taskId: TASK_ID,
      reason: "人工接管",
    });

    const controller = new AbortController();
    const abortedCall = service.typeText(APP, "secret", undefined, "run-A", {
      runId: "run-A",
      taskId: TASK_ID,
      instanceId: INSTANCE_ID,
      signal: controller.signal,
    });
    controller.abort(new Error("外层信号中止"));
    const abortedResult = await abortedCall;
    expect(abortedResult.isError).toBe(true);
    expect(abortedResult.structuredContent?.error).toMatchObject({
      code: "cancelled",
      actionSent: false,
    });
    expect(calls).not.toContain("type:secret");

    // 重新入队后通过 cancelControl 主动取消
    const suspendedClick = service.click(
      APP,
      { type: "element", index: 1 },
      "run-A",
      { runId: "run-A", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    const cancelled = await service.cancelControl({
      instanceId: INSTANCE_ID,
      taskId: TASK_ID,
      reason: "用户手动取消桌面控制",
    });
    expect(cancelled).toMatchObject({
      ok: true,
      cancelled: true,
      state: { status: "idle", runId: null },
    });

    const suspendedResult = await suspendedClick;
    expect(suspendedResult.isError).toBe(true);
    expect(suspendedResult.structuredContent?.error).toMatchObject({
      code: "cancelled",
      actionSent: false,
    });
    expect(JSON.stringify(suspendedResult)).toContain("用户手动取消桌面控制");

    // 同一已取消 Run 的后续调用也立即返回 cancelled
    const afterCancel = await service.click(
      APP,
      { type: "element", index: 1 },
      "run-A",
      { runId: "run-A", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    expect(afterCancel.isError).toBe(true);
    expect(afterCancel.structuredContent?.error).toMatchObject({
      code: "cancelled",
    });
  });

  it("跨实例与跨 Run 冲突时拒绝越权控制", async () => {
    const { executor } = createTestExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    await service.getState(
      APP,
      {},
      {
        runId: "run-A",
        taskId: TASK_ID,
        instanceId: INSTANCE_ID,
      },
    );
    await service.click(APP, { type: "element", index: 1 }, "run-A", {
      runId: "run-A",
      taskId: TASK_ID,
      instanceId: INSTANCE_ID,
    });

    const wrongInstance = await service.pauseControl({
      instanceId: OTHER_INSTANCE_ID,
    });
    expect(wrongInstance).toMatchObject({ ok: false, statusCode: 403 });

    const wrongRun = await service.pauseControl({
      instanceId: INSTANCE_ID,
      runId: "run-B",
    });
    expect(wrongRun).toMatchObject({ ok: false, statusCode: 409 });
  });
  it("空闲时用任意 runId 暂停返回 409，不凭空占住控制租约", async () => {
    const { executor } = createTestExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });

    // HTTP 请求方可以传任意 runId：没有活动 Run 时必须拒绝，不能先占住租约
    const forged = await service.pauseControl({
      instanceId: INSTANCE_ID,
      runId: "run-ghost",
      taskId: TASK_ID,
    });
    expect(forged).toMatchObject({
      ok: false,
      statusCode: 409,
      code: "not_active",
    });
    expect(service.getControlStatus({ instanceId: INSTANCE_ID })).toMatchObject(
      { status: "idle", runId: null },
    );

    // 真实 Run 随后仍能观察与动作：租约没有被幽灵 Run 抢走
    await service.getState(
      APP,
      {},
      { runId: "run-real", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    const click = await service.click(
      APP,
      { type: "element", index: 1 },
      "run-real",
      { runId: "run-real", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    expect(click.isError).toBeUndefined();
    expect(service.getControlStatus({ instanceId: INSTANCE_ID })).toMatchObject(
      { status: "active", runId: "run-real", taskId: TASK_ID },
    );
  });

  it("观察结束后、截图开始前进入暂停：get_app_state 的截图仍等待人工接管结束", async () => {
    let releaseObserve: (() => void) | undefined;
    let markObserveEntered: (() => void) | undefined;
    const observeEntered = new Promise<void>((resolve) => {
      markObserveEntered = resolve;
    });
    const { executor, calls } = createTestExecutor({
      async observe(): Promise<CuObservation> {
        calls.push("observe");
        markObserveEntered?.();
        await new Promise<void>((done) => {
          releaseObserve = done;
        });
        return {
          app: { pid: 10, bundleId: "com.example.demo", name: "Demo" },
          window: { windowId: 1, title: "Demo", bounds: [0, 0, 800, 600] },
          root: tree,
        };
      },
    });
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });

    const pendingState = service.getState(
      APP,
      { includeScreenshot: true },
      { runId: "run-A", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    await observeEntered;
    const paused = await service.pauseControl({
      instanceId: INSTANCE_ID,
      runId: "run-A",
      taskId: TASK_ID,
      reason: "人工接管",
    });
    expect(paused.ok).toBe(true);
    releaseObserve?.();

    await new Promise((r) => setTimeout(r, 30));
    expect(calls.filter((call) => call === "capture")).toHaveLength(0);

    await service.resumeControl({ instanceId: INSTANCE_ID, taskId: TASK_ID });
    const observed = await pendingState;
    expect(observed.isError).toBeUndefined();
    expect(calls.filter((call) => call === "capture")).toHaveLength(1);
  });

  it("用户接管期间其它 Run 的截图同样等待，不抢走焦点", async () => {
    const { executor, calls } = createTestExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });

    await service.getState(
      APP,
      {},
      { runId: "run-A", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    const paused = await service.pauseControl({
      instanceId: INSTANCE_ID,
      runId: "run-A",
      taskId: TASK_ID,
      reason: "人工接管",
    });
    expect(paused.ok).toBe(true);

    const pendingOther = service.getState(
      APP,
      { includeScreenshot: true },
      { runId: "run-B", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.filter((call) => call === "capture")).toHaveLength(0);

    const resumed = await service.resumeControl({ instanceId: INSTANCE_ID });
    expect(resumed.ok).toBe(true);
    const other = await pendingOther;
    expect(other.isError).toBeUndefined();
    expect(calls.filter((call) => call === "capture")).toHaveLength(1);
  });
});

describe("Computer Use HTTP 控制路由（/api/computer-use/control/*）", () => {
  function createControlApp(options: { authenticated?: boolean } = {}) {
    const { executor, calls } = createTestExecutor();
    const service = createComputerUseService({
      executor,
      governance: () => governance,
    });
    const app = Fastify();
    registerComputerUseControlRoutes(app, {
      service,
      localAccess: {
        authenticate: async () =>
          options.authenticated === false
            ? null
            : { instanceId: INSTANCE_ID, accessClientId: "client-1" },
      },
      localInstance: {
        resolve: async (actor) => ({
          instanceId: actor.instanceId,
          dataDir: "/tmp/unused",
          createdAt: "2026-10-12T00:00:00.000Z",
        }),
      },
    });
    return { app, service, calls };
  }

  it("未认证请求返回 401，非法参数返回 400", async () => {
    const unauth = createControlApp({ authenticated: false });
    const res401 = await unauth.app.inject({
      method: "GET",
      url: "/api/computer-use/control/status",
    });
    expect(res401.statusCode).toBe(401);

    const authed = createControlApp({ authenticated: true });
    const res400 = await authed.app.inject({
      method: "GET",
      url: "/api/computer-use/control/status?taskId=bad-uuid",
    });
    expect(res400.statusCode).toBe(400);
  });

  it("完整闭环：status → pause 阻断新动作 → resume 恢复 → cancel 中止", async () => {
    const { app, service, calls } = createControlApp();

    const idleRes = await app.inject({
      method: "GET",
      url: "/api/computer-use/control/status",
    });
    expect(idleRes.statusCode).toBe(200);
    expect(idleRes.json()).toMatchObject({
      status: "idle",
      taskId: null,
      pausedReason: null,
    });

    await service.getState(
      APP,
      {},
      {
        runId: "run-http",
        taskId: TASK_ID,
        instanceId: INSTANCE_ID,
      },
    );
    await service.click(APP, { type: "element", index: 1 }, "run-http", {
      runId: "run-http",
      taskId: TASK_ID,
      instanceId: INSTANCE_ID,
    });

    const activeRes = await app.inject({
      method: "GET",
      url: `/api/computer-use/control/status?taskId=${TASK_ID}`,
    });
    expect(activeRes.statusCode).toBe(200);
    expect(activeRes.json()).toMatchObject({
      status: "active",
      runId: "run-http",
      taskId: TASK_ID,
    });

    const pauseRes = await app.inject({
      method: "POST",
      url: "/api/computer-use/control/pause",
      payload: { taskId: TASK_ID, reason: "用户需要手动扫码" },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(pauseRes.json()).toMatchObject({
      status: "paused",
      taskId: TASK_ID,
      pausedReason: "用户需要手动扫码",
    });

    const pausedStatus = await app.inject({
      method: "GET",
      url: "/api/computer-use/control/status",
    });
    expect(pausedStatus.json()).toMatchObject({
      status: "paused",
      pausedReason: "用户需要手动扫码",
    });

    const callsBeforePause = calls.length;
    const blockedClick = service.click(
      APP,
      { type: "element", index: 1 },
      "run-http",
      { runId: "run-http", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    await new Promise((r) => setTimeout(r, 25));
    expect(calls.length).toBe(callsBeforePause);

    const resumeRes = await app.inject({
      method: "POST",
      url: "/api/computer-use/control/resume",
      payload: { taskId: TASK_ID },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json()).toMatchObject({
      status: "active",
      pausedReason: null,
    });
    const unblocked = await blockedClick;
    expect(unblocked.isError).toBeUndefined();
    expect(calls.length).toBe(callsBeforePause + 1);

    // 再次暂停并通过 HTTP cancel 中止
    await app.inject({
      method: "POST",
      url: "/api/computer-use/control/pause",
      payload: { reason: "准备取消" },
    });
    const pendingToCancel = service.click(
      APP,
      { type: "element", index: 1 },
      "run-http",
      { runId: "run-http", taskId: TASK_ID, instanceId: INSTANCE_ID },
    );
    const cancelRes = await app.inject({
      method: "POST",
      url: "/api/computer-use/control/cancel",
      payload: { taskId: TASK_ID, reason: "中止控制" },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json()).toMatchObject({
      cancelled: true,
      state: { status: "idle", runId: null },
    });
    const cancelledOutcome = await pendingToCancel;
    expect(cancelledOutcome.isError).toBe(true);
    expect(cancelledOutcome.structuredContent?.error).toMatchObject({
      code: "cancelled",
    });
  });
});
