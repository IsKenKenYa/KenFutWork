import { CONTROLLER_TASKS_INDEX_TOPIC } from "@zcode/shared/zcode-protocol-v4";
import { createWindowHostControllerRuntime } from "@zcode/window-controller";
import { getWindowControllerTaskListRegistry } from "@zui/v4/windowControllerTaskListRegistry";
import { expect, it } from "vitest";

function nextPaint() {
  return new Promise<number>((resolve) => requestAnimationFrame(resolve));
}

it("恢复一批任务时每帧只刷新一次，关闭列表会取消尚未显示的更新", async () => {
  const runtime = createWindowHostControllerRuntime({
    createId: () => crypto.randomUUID(),
    resolveSource: () => null,
  });
  const registry = getWindowControllerTaskListRegistry(runtime.service);
  const revisions: number[] = [];
  let subscriptionId = "";
  const frames = runtime.service.onDynamicControllerFrame()((frame) => {
    if (frame.topic === CONTROLLER_TASKS_INDEX_TOPIC)
      subscriptionId = frame.subscriptionId;
  });
  const listen = () =>
    registry.subscribe(() => revisions.push(registry.getRevision()));
  const replay = () =>
    runtime.service.resyncControllerV4({
      subscriptionId,
      base: null,
      forceSnapshot: true,
    });
  let close = listen();
  try {
    for (let i = 0; i < 100; i++) await replay();
    await nextPaint();
    expect(revisions).toEqual([1]);
    await replay();
    close();
    await nextPaint();
    expect(revisions).toEqual([1]);
    close = listen();
    await nextPaint();
    expect(revisions).toEqual([1, 2]);
  } finally {
    close();
    frames.dispose();
    runtime.dispose();
  }
});
