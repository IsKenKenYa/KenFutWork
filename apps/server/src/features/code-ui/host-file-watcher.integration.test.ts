import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createCodeUiHttpFixture } from "./code-ui-http.fixture.js";
import { nextHostServiceEvent } from "./host-client.fixture.js";
import { createCodeSessionFixture } from "./host-session.fixture.js";

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1").each([
  ["build", "途中", "主目录"],
  ["build", "完成后", "主目录"],
  ["yolo", "完成后", "主目录"],
  ["build", "途中", "附加目录"],
] as const)(
  "从 %s 切换权限%s原%s继续向同一会话发送刷新通知",
  async (initial, when, directory) => {
    const fixture = await createCodeUiHttpFixture();
    let host: Awaited<ReturnType<typeof createCodeSessionFixture>> | undefined;
    try {
      // 在创建会话前准备目录，避免把目录本身的创建通知当成文件刷新。
      const outside = join(await realpath(fixture.directory), "outside");
      await mkdir(outside);
      const task = await createCodeSessionFixture(undefined, {
        client: fixture.client,
        initialConfig: { mode: initial, planEnabled: false },
      });
      host = task;
      let path = task.workspacePath;
      if (directory === "附加目录") {
        path = outside;
        const added = await task.client.request(
          `/api/code-ui/tasks/${task.sessionId}/scope`,
          { additionalDirectories: [{ path, access: "read-only" }] },
          "PATCH",
        );
        expect(added.status, JSON.stringify(added.body)).toBe(200);
      }
      const watch = (path: string) =>
        task.client.request("/api/code-ui/rpc", {
          service: "file-watcher",
          method: "watch",
          args: [
            {
              path,
              viewerScope: { kind: "task", taskId: task.sessionId },
            },
          ],
        });
      const watched = await watch(path);
      expect(watched.status, JSON.stringify(watched.body)).toBe(200);
      if (initial === "yolo") expect((await watch(outside)).status).toBe(200);
      const current = await task.snapshot();
      let received: unknown;
      const event = nextHostServiceEvent(
        task.stream,
        "file-watcher",
        "onDynamicChange",
      ).then((value) => {
        received = value;
      });
      let change = 0;
      const verifyRefresh = async () => {
        await expect
          .poll(
            async () => {
              await writeFile(join(path, `change-${change++}.txt`), "更新预览");
              return received;
            },
            { timeout: 5_000 },
          )
          .toMatchObject({ data: { dirPath: path } });
      };
      const detach =
        when === "途中"
          ? fixture.app.kernel.get("executionScopes").onRevoke(verifyRefresh)
          : undefined;
      try {
        const changed = await task.command(
          "switchCollaborationMode",
          { mode: initial === "build" ? "yolo" : "build" },
          undefined,
          { baseRevision: current.revision, baseLogEpoch: current.logEpoch },
        );
        expect(changed.body.result?.status, JSON.stringify(changed.body)).toBe(
          "accepted",
        );
        if (initial === "yolo") {
          expect(received).toBeUndefined();
          await writeFile(join(outside, "private.txt"), "已收回访问权限");
          expect((await watch(outside)).status).toBe(404);
        }
        if (when === "完成后") await verifyRefresh();
        expect(received).toMatchObject({ watcherId: watched.body.result.id });
      } finally {
        detach?.();
        task.stream.controller.abort();
        await Promise.allSettled([event]);
      }
    } finally {
      await host?.dispose();
      await fixture.close();
    }
  },
  90_000,
);
