import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createScopeRepository } from "../execution/scope-repository.js";
import { createCodeUiHttpFixture } from "./code-ui-http.fixture.js";
import { restartCodeUiHttpFixture } from "./code-ui-restart.fixture.js";
import {
  type Host,
  sendToTask,
  snapshot,
  waitPhase,
} from "./history-fork.fixture.js";
import { createCodeSessionFixture } from "./host-session.fixture.js";
import { heldModel } from "./model-stream.fixture.js";

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "空闲会话重启后保留队列设置和活动时间，后续排队消息仍自动执行",
  async () => {
    const fixture = await createCodeUiHttpFixture();
    const model = await heldModel();
    let host: Host | undefined;
    let cold: Awaited<ReturnType<typeof restartCodeUiHttpFixture>> | undefined;
    try {
      const task = await createCodeSessionFixture(model.baseUrl, {
        client: fixture.client,
      });
      host = task;
      const taskActivity = async () => {
        const result = await task.client.request("/api/code-ui/rpc", {
          service: "zcode-task",
          method: "listTasks",
          args: [
            { workspacePath: task.workspacePath, projectId: task.projectId },
          ],
        });
        expect(result.status).toBe(200);
        const [entry] = result.body.result;
        expect(entry.taskId).toBe(task.sessionId);
        return entry.updatedAt;
      };
      await task.command("sendText", { text: "正常完成的第一轮" });
      await model.firstRequest;
      model.finish(0);
      const before = await waitPhase(
        fixture,
        task.sessionId,
        "completedSuccess",
      );
      expect(before.queue).toEqual({ autoDrain: true, items: [] });
      const activity = await taskActivity();
      // 上一进程在写入变更、等待旧命令退出时结束。新进程不能直接授予完全访问。
      const scopes = createScopeRepository(
        fixture.database.persistence,
        join(fixture.directory, "checkpoints"),
      );
      const currentScope = () =>
        scopes.load(fixture.actor.instanceId, task.sessionId);
      const original = await currentScope();
      expect(original?.scope.sandboxMode).toBe("workspace-write");
      const pending = await scopes.beginUpdate!(original!.scope, {
        sandboxMode: "danger-full-access",
      });
      expect(pending?.state).toBe("revoking");
      cold = await restartCodeUiHttpFixture(fixture);
      const { client, stream, clientId } = cold;
      task.client.request = (path, body, method) =>
        client.request(
          path,
          path === "/api/code-ui/rpc" && body && typeof body === "object"
            ? { ...body, connectionId: stream.ready.hello.connectionId }
            : body,
          method,
        );
      const after = await snapshot(fixture, task.sessionId);
      expect(after.queue).toEqual(before.queue);
      expect(after.revision).toBe(before.revision);
      expect(await taskActivity()).toBe(activity);
      expect(model.requests).toHaveLength(1);
      const interrupted = await currentScope();
      expect(interrupted).toMatchObject({
        state: "failed",
        scope: { sandboxMode: "workspace-write" },
      });
      const restarted = { ...task, stream, clientId };
      await sendToTask(restarted, task.sessionId, "第二轮");
      await vi.waitFor(() => expect(model.requests).toHaveLength(2), {
        timeout: 30_000,
      });
      expect(await currentScope()).toMatchObject({
        state: "ready",
        scope: { sandboxMode: "workspace-write" },
      });
      await sendToTask(restarted, task.sessionId, "第三轮自动执行");
      expect(
        (await snapshot(fixture, task.sessionId)).queue.items,
      ).toMatchObject([{ text: "第三轮自动执行" }]);
      model.finish(1);
      await vi.waitFor(() => expect(model.requests).toHaveLength(3), {
        timeout: 30_000,
      });
      model.finish(2);
      const end = await waitPhase(fixture, task.sessionId, "completedSuccess");
      expect(end.queue).toEqual(before.queue);
    } finally {
      await host?.dispose();
      await model.close();
      await cold?.close();
      await fixture.close();
    }
  },
  120_000,
);
