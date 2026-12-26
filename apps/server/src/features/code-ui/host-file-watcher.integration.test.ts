import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createCodeUiHttpFixture } from "./code-ui-http.fixture.js";
import { nextHostServiceEvent } from "./host-client.fixture.js";
import { createCodeSessionFixture } from "./host-session.fixture.js";

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1").each(["途中", "完成后"])(
  "切换完全访问%s原目录监视继续向同一会话发送刷新通知",
  async (when) => {
    const fixture = await createCodeUiHttpFixture();
    let host: Awaited<ReturnType<typeof createCodeSessionFixture>> | undefined;
    try {
      const task = await createCodeSessionFixture(undefined, {
        client: fixture.client,
        initialConfig: { mode: "build", planEnabled: false },
      });
      host = task;
      const watched = await task.client.request("/api/code-ui/rpc", {
        service: "file-watcher",
        method: "watch",
        args: [
          {
            path: task.workspacePath,
            viewerScope: { kind: "task", taskId: task.sessionId },
          },
        ],
      });
      expect(watched.status, JSON.stringify(watched.body)).toBe(200);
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
              await writeFile(
                join(task.workspacePath, `change-${change++}.txt`),
                "更新预览",
              );
              return received;
            },
            { timeout: 5_000 },
          )
          .toMatchObject({ data: { dirPath: task.workspacePath } });
      };
      const detach =
        when === "途中"
          ? fixture.app.kernel.get("executionScopes").onRevoke(verifyRefresh)
          : undefined;
      try {
        const changed = await task.command(
          "switchCollaborationMode",
          { mode: "yolo" },
          undefined,
          { baseRevision: current.revision, baseLogEpoch: current.logEpoch },
        );
        expect(changed.body.result?.status, JSON.stringify(changed.body)).toBe(
          "accepted",
        );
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
