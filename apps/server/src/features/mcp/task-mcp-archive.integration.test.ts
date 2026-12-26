import { randomUUID } from "node:crypto";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createCodeUiHttpFixture } from "../code-ui/code-ui-http.fixture.js";
import {
  type Fixture,
  type Host,
  snapshot,
  waitPhase,
} from "../code-ui/history-fork.fixture.js";
import { createCodeSessionFixture } from "../code-ui/host-session.fixture.js";
import { heldModel } from "../code-ui/model-stream.fixture.js";

async function taskTools(fixture: Fixture, taskId: string) {
  const { actor, app } = fixture;
  const handle = await app.kernel
    .get("executionScopes")
    .openTask(actor, taskId);
  const runId = randomUUID();
  const resolve = () =>
    app.kernel.get("tools").resolveRunTools({
      preset: "code",
      scopeHandle: handle,
      backendFactory: () => handle.backend,
    });
  const installer = resolve().find((tool) => tool.name === "create_mcp_server");
  if (!installer) throw new Error("工作台未提供 MCP 创建工具。");
  const work = {
    actor,
    scope: handle.describe(),
    agentId: handle.agentId,
    runId,
    branchGeneration: handle.branchGeneration,
  };
  return {
    resolve,
    work,
    install: (name: string, taskWorkContext = work) =>
      installer.execute(
        { name, path: "server.mjs" },
        {
          actor,
          instanceId: actor.instanceId,
          runId,
          toolCallId: randomUUID(),
          scopeHandle: handle,
          taskWorkContext,
        },
      ),
  };
}

async function changeArchive(fixture: Fixture, host: Host, method: string) {
  const taskControl = (await snapshot(fixture, host.sessionId)).taskControl;
  const response = await host.client.request("/api/code-ui/rpc", {
    service: "zcode-task",
    method,
    args: [
      {
        taskId: host.sessionId,
        workspacePath: host.workspacePath,
        workspaceIdentity: JSON.stringify([host.projectId, host.workspacePath]),
        taskControl,
      },
    ],
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "归档后旧操作不能连接 MCP，恢复同一任务后可以重新启动同名服务",
  async ({ onTestFinished }) => {
    const fixture = await createCodeUiHttpFixture();
    onTestFinished(() => fixture.close());
    const model = await heldModel();
    onTestFinished(() => model.close());
    const host = await createCodeSessionFixture(model.baseUrl, {
      client: fixture.client,
      initialConfig: { mode: "yolo", planEnabled: false },
      initializeGit: false,
    });
    onTestFinished(() => host.dispose());
    const sent = await host.command("sendText", { text: "准备归档" });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await model.firstRequest;
    model.finish(0);
    await waitPhase(fixture, host.sessionId, "completedSuccess");
    const before = await taskTools(fixture, host.sessionId);
    const root = before.work.scope.rootDirectory;
    await copyFile(
      new URL("./fixtures/mcp-visibility-server.mjs", import.meta.url),
      join(root, "server.mjs"),
    );
    await writeFile(
      join(root, "tools.json"),
      JSON.stringify([{ name: "probe", inputSchema: { type: "object" } }]),
    );
    const previousRun = await taskTools(fixture, host.sessionId);
    expect(await before.install("local")).toMatchObject({
      status: "connected",
    });
    await changeArchive(fixture, host, "archiveTask");
    await expect(taskTools(fixture, host.sessionId)).rejects.toMatchObject({
      code: "task_not_found",
    });
    await changeArchive(fixture, host, "unarchiveTask");
    const after = await taskTools(fixture, host.sessionId);
    await expect(previousRun.install("stale")).rejects.toMatchObject({
      code: "branch_changed",
    });
    await expect(after.install("stale", before.work)).rejects.toMatchObject({
      code: "mcp_owner_mismatch",
    });
    expect(await after.install("local")).toMatchObject({ status: "connected" });
    const imported = after
      .resolve()
      .filter((tool) => tool.name.startsWith("mcp__task_"));
    expect(imported).toHaveLength(1);
    expect(before.resolve().map((tool) => tool.name)).not.toContain(
      imported[0]?.name,
    );
  },
  90_000,
);
