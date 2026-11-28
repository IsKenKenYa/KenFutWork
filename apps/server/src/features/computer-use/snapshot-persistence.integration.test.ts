import { randomBytes, randomUUID } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { zcodeUiProtocol as protocol } from "@kenfutwork/shared";
import { ToolMessage } from "@langchain/core/messages";
import { emptyCheckpoint, uuid6 } from "@langchain/langgraph-checkpoint";
import Fastify from "fastify";
import pg from "pg";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { createSnapshotUriRebinder } from "../../agent/native-context-resources.js";
import { withContentScope } from "../../agent/persistence/content-checkpointer.js";
import {
  ContentStorage,
  contentHash,
} from "../../agent/persistence/content-storage.js";
import { createHarnessStorageMetrics } from "../../agent/persistence/storage-metrics.js";
import { createSupabaseCheckpointer } from "../../agent/persistence/supabase-checkpointer.js";
import { registerComputerUseSnapshotRoutes } from "../../http/computer-use-snapshots.js";
import { registerHarnessStorageMetricsRoutes } from "../../http/harness-storage-metrics.js";
import { prepareHarnessTask } from "../agent-runs/test-harness.js";
import { createLocalFsBlobStore } from "../blob/providers/local-fs.js";
import { HARNESS_CONTENT_BUCKET } from "../blob/types.js";
import { createScopeRepository } from "../execution/scope-repository.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { createSettingsRepository } from "../settings/repository.js";
import { createSettingsService } from "../settings/settings-service.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import type { CuToolResult } from "./service.js";
import { createCuSnapshotArchive } from "./snapshot-archive.js";
import { createSnapshotReferenceCopy } from "./snapshot-references.js";

function originalResult(bytes: Buffer): CuToolResult {
  const data = bytes.toString("base64");
  const content = [{ type: "image" as const, mimeType: "image/png", data }];
  return {
    content,
    canonicalOutput: { content, structuredContent: { image: { data } } },
    modelContent: [
      { type: "image", source_type: "base64", mime_type: "image/png", data },
    ],
    display: {
      kind: "cua",
      schemaVersion: 1,
      toolName: "mcp__computer-use__screenshot",
      status: "success",
      media: [{ mimeType: "image/png", data }],
    },
  };
}

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "32 次大小截图与原生 checkpoint 共享 18 份 PNG，容量告警后继续写入",
  async () => {
    const db = await createTaskWorkDatabase();
    const pool = new pg.Pool({ connectionString: db.connectionString });
    const app = Fastify();
    const root = join(db.directory, "blobs");
    const blob = createLocalFsBlobStore({
      rootDir: root,
      publicBaseUrl: "http://localhost/api/blobs",
      signingSecret: "snapshot-test",
    });
    const contentStore = new ContentStorage(pool, blob);
    const saver = await createSupabaseCheckpointer({
      connectionString: db.connectionString,
      content: {
        blob,
        resolveScope: async () => ({ instanceId: db.instanceId }),
        readThreshold: async () => 65_536,
      },
    });
    try {
      expect(db.replayed).toHaveLength(db.expectedMigrations);
      expect(db.secondReplay).toHaveLength(0);
      const task = await prepareHarnessTask(db);
      const archive = createCuSnapshotArchive({
        blob,
        persistence: db.persistence,
        contentStore,
      });
      const settings = createSettingsService({
        repository: createSettingsRepository(db.persistence),
        localInstance: db.localInstance,
      });
      const metrics = createHarnessStorageMetrics(db.persistence);
      const warnBytes = 1_048_576;
      await settings.updateInstanceSettings(db.actor, db.instanceId, {
        harnessSessionWarnBytes: warnBytes,
      });
      registerComputerUseSnapshotRoutes(app, {
        archive,
        localAccess: db.localAccess,
        settings,
      });
      registerHarnessStorageMetricsRoutes(app, {
        metrics,
        localAccess: db.localAccess,
        settings,
      });
      const scopes = createExecutionScopes({
        repository: createScopeRepository(db.persistence),
        localInstance: db.localInstance,
      });
      const handle = await scopes.openTask(db.actor, task.scope.taskId);
      const images = Array.from({ length: 18 }, (_, index) => {
        const png = new PNG({
          width: index === 0 ? 8 : 160,
          height: index === 0 ? 8 : 160,
        });
        png.data = randomBytes(png.width * png.height * 4);
        return PNG.sync.write(png, { deflateLevel: 0 });
      });
      const uniqueBytes = images.reduce(
        (total, bytes) => total + bytes.byteLength,
        0,
      );
      const headers = { authorization: `Bearer ${db.desktopToken}` };
      const scope = {
        instanceId: db.instanceId,
        rootTaskId: task.scope.taskId,
        scopeGeneration: handle.describe().generation,
        branchGeneration: handle.branchGeneration,
      };
      let config: import("@langchain/core/runnables").RunnableConfig = {
        configurable: { thread_id: task.threadId, checkpoint_ns: "" },
      };
      const uris: string[] = [];
      const messages: ToolMessage[] = [];
      for (let index = 0; index < 32; index++) {
        const bytes = images[index % images.length]!;
        const original = originalResult(bytes);
        const context = {
          actor: db.actor,
          scopeHandle: handle,
          runId: `run-${Math.floor(index / 16)}`,
          toolCallId: `call-${index}`,
        };
        const projected = await archive.project(original, context);
        expect(projected.content).toEqual(original.content);
        expect(projected.modelContent).toEqual(original.modelContent);
        const display = protocol.toolOutputSchema.parse({
          text: "",
          display: projected.display,
        }).display;
        if (!display || display.kind !== "cua")
          throw new Error("截图展示缺失。");
        const uri = display.media?.[0]?.artifactUri;
        if (!uri) throw new Error("截图引用缺失。");
        uris.push(uri);
        expect(display.media?.[0]?.data).toBeUndefined();
        expect(JSON.stringify(projected.canonicalOutput)).not.toContain(
          bytes.toString("base64"),
        );
        expect((await app.inject({ url: uri, headers })).rawPayload).toEqual(
          bytes,
        );
        if (index === 0) {
          expect(await archive.project(original, context)).toEqual(projected);
          await expect(
            archive.project(originalResult(images[1]!), context),
          ).rejects.toThrow("冲突");
          expect((await app.inject({ url: uri })).statusCode).toBe(401);
          const digest = new URL(uri, "http://localhost").searchParams.get(
            "digest",
          )!;
          expect(
            await archive.read(
              { instanceId: randomUUID(), accessClientId: null },
              task.scope.taskId,
              digest,
              uniqueBytes,
            ),
          ).toBeUndefined();
        }
        const message = new ToolMessage({
          id: `message-${index}`,
          tool_call_id: context.toolCallId,
          content: projected.modelContent!,
          artifact: {
            canonicalOutput: projected.canonicalOutput,
            display: projected.display,
          },
        });
        messages.push(message);
        const checkpoint = {
          ...emptyCheckpoint(),
          id: uuid6(0),
          channel_values: { messages: [message] },
          channel_versions: { messages: index + 1 },
        };
        config = await withContentScope(scope, () =>
          saver.put(
            config,
            checkpoint,
            { source: "loop", step: index, parents: {} },
            checkpoint.channel_versions,
          ),
        );
        await withContentScope(scope, () =>
          saver.putWrites(config, [["messages", message]], `write-${index}`),
        );
        if (index === 17) {
          const observed = await metrics.task(
            db.instanceId,
            task.scope.taskId,
            warnBytes,
          );
          expect(observed).toMatchObject({
            objectCount: 18,
            objectBytes: uniqueBytes,
            overWarning: true,
          });
        }
      }
      const directory = join(
        root,
        HARNESS_CONTENT_BUCKET,
        db.instanceId,
        HARNESS_CONTENT_BUCKET,
      );
      const hashes = images.map(contentHash).sort();
      expect((await readdir(directory)).sort()).toEqual(hashes);
      const physicalBytes = (
        await Promise.all(
          hashes.map(async (hash) => (await stat(join(directory, hash))).size),
        )
      ).reduce((total, length) => total + length, 0);
      expect(physicalBytes).toBe(uniqueBytes);
      const observed = await metrics.instance(db.instanceId);
      expect(observed.instance).toMatchObject({
        objectCount: 18,
        objectBytes: uniqueBytes,
      });
      expect(
        observed.pgRelations.find(
          (row) => row.relation === "snapshot_references",
        )?.physicalBytes,
      ).toBeGreaterThan(0);
      const taskMetrics = await metrics.task(
        db.instanceId,
        task.scope.taskId,
        warnBytes,
      );
      expect(taskMetrics).toMatchObject({
        objectCount: 18,
        objectBytes: uniqueBytes,
        overWarning: true,
        warnBytes,
      });
      expect(
        (
          await app.inject({
            url: `/api/instance/harness-storage-metrics?rootTaskId=${task.scope.taskId}`,
            headers,
          })
        ).json().task,
      ).toEqual(taskMetrics);
      expect(
        (await withContentScope(scope, () => saver.getTuple(config)))
          ?.checkpoint.channel_values.messages,
      ).toEqual([messages.at(-1)]);
      const aliasCount = await pool.query(
        "SELECT count(*) FROM langgraph.snapshot_references",
      );
      expect(Number(aliasCount.rows[0].count)).toBe(32);

      const legacyDigest = "a".repeat(64);
      const oldUri = `/api/computer-use/snapshots?taskId=${task.scope.taskId}&digest=${legacyDigest}`;
      await blob
        .bucket("computer-use-snapshots")
        .upload(
          `${db.instanceId}/${task.scope.taskId}/${legacyDigest}.png`,
          images[0]!,
          { contentType: "image/png" },
        );
      expect((await app.inject({ url: oldUri, headers })).rawPayload).toEqual(
        images[0],
      );
      const targetTaskId = randomUUID();
      const rebinder = createSnapshotUriRebinder(
        task.scope.taskId,
        targetTaskId,
      );
      const targetUris = rebinder.value([uris[0]!, oldUri]);
      const prepareCopy = createSnapshotReferenceCopy({
        persistence: db.persistence,
        blob,
        readContentStore: async () => contentStore,
      });
      const publish = await prepareCopy({
        instanceId: db.instanceId,
        sourceTaskId: task.scope.taskId,
        targetTaskId,
        snapshotIds: [...rebinder.snapshotIds],
        maxBytes: uniqueBytes,
      });
      await db.persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(db.instanceId);
        await scoped.execute(
          `INSERT INTO public.code_ui_sessions(id,instance_id,project_id,root_session_id,root_directory,additional_directories,sandbox_mode,scope_generation,branch_generation)
          SELECT $2,instance_id,project_id,$2,root_directory,additional_directories,sandbox_mode,1,1 FROM public.code_ui_sessions WHERE instance_id=:instance AND id=$1`,
          [task.scope.taskId, targetTaskId],
        );
        await publish(scoped);
      });
      for (const uri of targetUris)
        expect((await app.inject({ url: uri, headers })).rawPayload).toEqual(
          images[0],
        );
      expect(
        await metrics.task(db.instanceId, targetTaskId, warnBytes),
      ).toMatchObject({ objectCount: 1, objectBytes: images[0]!.byteLength });
      await db.persistence
        .forInstance(db.instanceId)
        .execute(
          "UPDATE public.code_ui_sessions SET deleted_at=now() WHERE instance_id=:instance AND id=$1",
          [task.scope.taskId],
        );
      expect((await app.inject({ url: uris[0]!, headers })).statusCode).toBe(
        404,
      );
      expect(
        (await app.inject({ url: targetUris[0]!, headers })).rawPayload,
      ).toEqual(images[0]);
      expect((await readdir(directory)).sort()).toEqual(hashes);
      console.log(
        JSON.stringify({
          screenshotCalls: 32,
          uniquePngs: hashes.length,
          pngBytes: uniqueBytes,
          physicalBytes,
          aliasCount: Number(aliasCount.rows[0].count),
          taskMetrics,
          instanceMetrics: observed.instance,
        }),
      );
    } finally {
      await saver.end();
      await app.close();
      await pool.end();
      await db.close();
    }
  },
  120_000,
);
