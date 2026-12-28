import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { watch } from "node:fs";
import { expect, it } from "vitest";
import { createCodeUiHttpFixture } from "../code-ui/code-ui-http.fixture.js";
import { createCodeSessionFixture } from "../code-ui/host-session.fixture.js";
import { createTaskWorkStore } from "./repository.js";
import { createTaskWorkManager } from "./service.js";

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "再次确认相同权限仍检查另一宿主的旧工作，实际停止后才能完成收紧",
  async () => {
    const fixture = await createCodeUiHttpFixture();
    const owner = createTaskWorkManager({
      store: createTaskWorkStore(fixture.database.persistence),
      executionHostId: randomUUID(),
      resolveMaxConcurrent: async () => 1,
    });
    let host: Awaited<ReturnType<typeof createCodeSessionFixture>> | undefined;
    try {
      host = await createCodeSessionFixture(fixture.baseUrl, {
        client: fixture.client,
        initialConfig: { mode: "yolo", planEnabled: false },
        initializeGit: false,
      });
      const { actor } = fixture;
      const { sessionId } = host;
      const scopes = fixture.app.kernel.get("executionScopes");
      const handle = await scopes.openTask(actor, sessionId);
      const context = {
        actor,
        scope: handle.describe(),
        agentId: handle.agentId,
        runId: randomUUID(),
        branchGeneration: handle.branchGeneration,
      };
      const watcher = watch(host.workspacePath);
      const closed = once(watcher, "close");
      try {
        const work = await owner.start(
          context,
          { kind: "command", label: "监视文件", toolCallId: randomUUID() },
          {
            async run() {
              await closed;
              return { status: "canceled", summary: "已停止监视" };
            },
            async stop() {
              watcher.close();
            },
          },
        );
        const restrict = () =>
          scopes.updateTask(actor, sessionId, {
            sandboxMode: "workspace-write",
          });
        for (let attempt = 0; attempt < 2; attempt++) {
          await expect(restrict()).rejects.toMatchObject({
            code: "stop_unconfirmed",
          });
          expect((await owner.find(context, work.id))?.status).toBe("running");
        }
        await owner.stop(context, work.id, "结束文件监视");
        expect((await owner.find(context, work.id))?.status).toBe("canceled");
        await expect(restrict()).resolves.toMatchObject({
          sandboxMode: "workspace-write",
        });
      } finally {
        watcher.close();
      }
    } finally {
      await owner.close("结束文件监视");
      await host?.dispose();
      await fixture.close();
    }
  },
  90_000,
);
