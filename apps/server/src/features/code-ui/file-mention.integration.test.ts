import {
  mkdir,
  readFile,
  rename,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCodeUiHttpFixture } from "./code-ui-http.fixture.js";
import { type Fixture, type Host, waitPhase } from "./history-fork.fixture.js";
import { createCodeSessionFixture } from "./host-session.fixture.js";
import { heldModel } from "./model-stream.fixture.js";

async function archiveTask(task: Host) {
  const { projectId, workspacePath, sessionId } = task;
  const archived = await task.client.request("/api/code-ui/rpc", {
    service: "zcode-task",
    method: "archiveTask",
    args: [
      {
        taskId: sessionId,
        workspacePath,
        workspaceIdentity: JSON.stringify([projectId, workspacePath]),
        taskControl: (await task.snapshot()).taskControl,
      },
    ],
  });
  expect(archived.status, JSON.stringify(archived.body)).toBe(200);
}

async function checkSearchDuringPermissionChanges(
  fixture: Fixture,
  task: Host,
  reference: string,
  outside: string,
) {
  const { workspacePath: root, sessionId } = task;
  const scopes = fixture.app.kernel.get("executionScopes");
  const startScan = async (path: string) => {
    const scan = await scopes.openTaskFileSearch(
      fixture.actor,
      sessionId,
      path,
    );
    expect(await scan.resolvePath(path)).toBe(path);
    return scan;
  };
  const beforeSwitch = await startScan(root);
  await scopes.updateTask(fixture.actor, sessionId, {
    sandboxMode: "danger-full-access",
  });
  const preview = await scopes.openTaskPreview(fixture.actor, sessionId);
  const external = join(outside, "secret.txt");
  expect(await preview.resolvePath(external, "read")).toBe(external);
  await expect(preview.resolvePath(external, "write")).rejects.toMatchObject({
    code: "read_only",
  });
  await beforeSwitch.verify();
  const mainScan = await startScan(root);
  const scanning = await startScan(reference);
  // 在变更期间移动真实目录，触发实际路径验证失败，再将原目录放回。
  const moved = join(fixture.directory, "moved");
  const detach = scopes.onRevoke(() => rename(root, moved));
  try {
    await expect(
      scopes.updateTask(fixture.actor, sessionId, {
        additionalDirectories: [{ path: outside, access: "read-write" }],
        sandboxMode: "workspace-write",
      }),
    ).rejects.toMatchObject({ code: "scope_directory_unavailable" });
  } finally {
    detach();
    await rename(moved, root);
  }
  await expect(scopes.openTask(fixture.actor, sessionId)).rejects.toMatchObject(
    {
      code: "scope_unavailable",
    },
  );
  await expect(scanning.verify()).rejects.toMatchObject({
    code: "scope_changed",
  });
  await mainScan.verify();
  await expect(preview.resolvePath(external, "read")).rejects.toMatchObject({
    code: "path_denied",
  });
  const beforeReplacement = await startScan(root);
  await rename(root, moved);
  try {
    await mkdir(root);
    await expect(beforeReplacement.verify()).rejects.toMatchObject({
      code: "scope_changed",
    });
    await rmdir(root);
    await symlink(outside, root, "junction");
    await expect(beforeReplacement.verify()).rejects.toMatchObject({
      code: "scope_changed",
    });
    await unlink(root);
  } finally {
    await rename(moved, root);
  }
}

describe.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "添加上下文的文件候选 integration",
  () => {
    it("执行授权变更失败后仍可搜索任务目录，禁止越界、写入和归档后访问", async () => {
      const fixture = await createCodeUiHttpFixture();
      const model = await heldModel();
      let host: Host | undefined;
      try {
        const task = await createCodeSessionFixture(model.baseUrl, {
          client: fixture.client,
        });
        host = task;
        const sent = await task.command("sendText", {
          text: "打开文件选择器前完成一轮对话",
        });
        expect(sent.body.result.status).toBe("accepted");
        await model.firstRequest;
        model.finish(0);
        await waitPhase(fixture, task.sessionId, "completedSuccess");
        const root = task.workspacePath;
        const reference = join(fixture.directory, "reference");
        const outside = join(fixture.directory, "outside");
        await mkdir(reference);
        await mkdir(outside);
        const original = join(root, "mention.txt");
        await writeFile(original, "original");
        await writeFile(join(reference, "reference.txt"), "reference");
        await writeFile(join(outside, "secret.txt"), "secret");
        await symlink(outside, join(root, "link"), "junction");
        const viewerScope = { kind: "task", taskId: task.sessionId };
        const rpc = (method: string, params: Record<string, unknown>) =>
          task.client.request("/api/code-ui/rpc", {
            service: "file",
            method,
            args: [{ ...params, viewerScope }],
          });
        const search = (rootPath: string) =>
          rpc("searchWorkspaceFiles", { rootPath, query: "" });
        const scopes = fixture.app.kernel.get("executionScopes");
        await scopes.updateTask(fixture.actor, task.sessionId, {
          additionalDirectories: [{ path: reference, access: "read-only" }],
        });
        expect((await search(reference)).body.result).toMatchObject([
          { name: "reference.txt" },
        ]);
        const preview = (path: string) => rpc("readTextFile", { path });
        expect(
          (await preview(join(reference, "reference.txt"))).body.result,
        ).toMatchObject({ content: "reference" });
        const moved = join(fixture.directory, "moved-reference");
        await rename(reference, moved);
        for (const replacement of ["file", "link"]) {
          if (replacement === "file") await writeFile(reference, "replaced");
          else await symlink(outside, reference, "junction");
          const available = await search(root);
          expect(available.status, JSON.stringify(available.body)).toBe(200);
          expect(available.body.result).toContainEqual(
            expect.objectContaining({ name: "mention.txt" }),
          );
          expect((await preview(original)).body.result).toMatchObject({
            content: "original",
          });
          expect(
            (await rpc("readdir", { path: root })).body.result,
          ).toContainEqual(expect.objectContaining({ name: "mention.txt" }));
          expect((await search(reference)).status).toBeGreaterThanOrEqual(400);
          const denied =
            replacement === "file" ? reference : join(reference, "secret.txt");
          expect((await preview(denied)).status).toBeGreaterThanOrEqual(400);
          await expect(
            scopes.openTask(fixture.actor, task.sessionId),
          ).rejects.toMatchObject({
            code: replacement === "file" ? "invalid_scope" : "scope_changed",
          });
          await unlink(reference);
        }
        await rename(moved, reference);
        await checkSearchDuringPermissionChanges(
          fixture,
          task,
          reference,
          outside,
        );
        const available = await search(root);
        expect(available.status, JSON.stringify(available.body)).toBe(200);
        expect(available.body.result).toContainEqual(
          expect.objectContaining({ name: "mention.txt" }),
        );
        expect(available.body.result).not.toContainEqual(
          expect.objectContaining({ name: "secret.txt" }),
        );
        for (const path of [reference, outside, join(root, "link")]) {
          expect((await search(path)).status).toBe(404);
        }
        expect((await preview(original)).body.result).toMatchObject({
          content: "original",
        });
        expect(
          (await rpc("stat", { path: original })).body.result,
        ).toMatchObject({
          type: "file",
          size: 8,
        });
        expect(
          (await rpc("readdir", { path: root })).body.result,
        ).toContainEqual(expect.objectContaining({ name: "mention.txt" }));
        for (const path of [
          join(reference, "reference.txt"),
          join(outside, "secret.txt"),
          join(root, "link", "secret.txt"),
        ]) {
          expect((await preview(path)).status).toBe(404);
        }
        const write = await rpc("writeTextFile", {
          path: original,
          content: "changed",
        });
        expect(write.status).toBeGreaterThanOrEqual(400);
        expect(await readFile(original, "utf8")).toBe("original");
        const resumed = await task.command("sendText", {
          text: "重新核验上次申请的目录",
          mode: "build",
        });
        expect(resumed.body.result.status).toBe("accepted");
        await expect.poll(() => model.requests.length).toBe(2);
        const handle = await scopes.openTask(fixture.actor, task.sessionId);
        expect(handle.describe().additionalDirectories).toEqual([]);
        for (const path of [reference, outside]) {
          await expect(handle.resolvePath(path, "read")).rejects.toMatchObject({
            code: "path_denied",
          });
        }
        model.finish(1);
        await waitPhase(fixture, task.sessionId, "completedSuccess");
        await archiveTask(task);
        expect((await search(root)).status).toBe(404);
        expect((await preview(original)).status).toBe(404);
      } finally {
        await host?.dispose();
        await model.close();
        await fixture.close();
      }
    }, 90_000);
  },
);
