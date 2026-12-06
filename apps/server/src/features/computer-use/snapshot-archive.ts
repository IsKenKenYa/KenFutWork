import { createHash } from "node:crypto";
import { runWithHeldSharedHarnessLock } from "../../agent/persistence/content-lock.js";
import {
  type ContentStorage,
  contentHash,
} from "../../agent/persistence/content-storage.js";
import type { ToolExecutionContext } from "../../kernel/types.js";
import type { BlobStore } from "../blob/types.js";
import type { LocalActor } from "../local-instance/types.js";
import type { PersistenceService } from "../persistence/types.js";
import type { CuToolResult } from "./service.js";

export interface CuSnapshotArchive {
  project(
    result: CuToolResult,
    context: ToolExecutionContext,
  ): Promise<CuToolResult>;
  read(
    actor: LocalActor,
    taskId: string,
    digest: string,
    maxBytes: number,
  ): Promise<Uint8Array | undefined>;
}

/** 全部截图共享实例内容库；模型和 MCP 保留原 PNG。 */
export function createCuSnapshotArchive(deps: {
  blob: BlobStore;
  persistence: PersistenceService;
  contentStore: Pick<
    ContentStorage,
    "putObject" | "getObject" | "withSharedLock"
  >;
}): CuSnapshotArchive {
  const bucket = deps.blob.bucket("computer-use-snapshots");
  const path = (instanceId: string, taskId: string, digest: string) =>
    `${instanceId}/${taskId}/${digest}.png`;
  return {
    async project(result, context) {
      const display = result.display;
      if (!display || !Array.isArray(display.media)) return result;
      const scope = context.scopeHandle?.describe();
      const replacements = new Map<string, string>();
      const media: unknown[] = [];
      for (const item of display.media) {
        if (
          !item ||
          typeof item !== "object" ||
          typeof item.data !== "string" ||
          item.mimeType !== "image/png"
        ) {
          media.push(item);
          continue;
        }
        if (
          !scope ||
          !context.actor ||
          context.actor.instanceId !== scope.instanceId ||
          !context.runId ||
          !context.toolCallId
        )
          throw new Error("截图归档缺少可信 Task 或调用身份。");
        const digest: string = createHash("sha256")
          .update(`${context.runId}\0${context.toolCallId}\0${media.length}`)
          .digest("hex");
        const bytes = Buffer.from(item.data, "base64");
        const hash = contentHash(bytes);
        await deps.persistence.transaction(async (tx) => {
          const scoped = tx.forInstance(scope.instanceId);
          // 统一锁顺序：先占 persistence 事务连接，再在同一连接拿事务级共享咨询锁，
          // 彻底消除 lockPool ↔ persistence 跨连接池死锁。
          await scoped.query(
            "SELECT pg_advisory_xact_lock_shared(hashtextextended('harness-instance:' || :instance::text,0))",
          );
          await runWithHeldSharedHarnessLock(scope.instanceId, async () => {
            const task = await scoped.queryOne(
              `SELECT id FROM public.code_ui_sessions WHERE instance_id=:instance AND id=$1
             AND root_session_id=id AND deleted_at IS NULL AND execution_state='ready'
             AND scope_generation=$2 AND branch_generation=$3 FOR UPDATE`,
              [
                scope.taskId,
                scope.generation,
                context.scopeHandle?.branchGeneration,
              ],
            );
            if (!task) throw new Error("截图归档 Task 授权已失效。");
            const existing = await scoped.queryOne<{
              hash: string;
              byte_length: string;
            }>(
              `SELECT encode(object_sha256,'hex') AS hash,byte_length FROM langgraph.snapshot_references
             WHERE instance_id=:instance AND root_task_id=$1 AND snapshot_id=$2`,
              [scope.taskId, digest],
            );
            if (
              existing &&
              (existing.hash !== hash ||
                Number(existing.byte_length) !== bytes.byteLength)
            )
              throw new Error("截图引用字节冲突。");
            await deps.contentStore.putObject(scope.instanceId, bytes);
            if (!existing)
              await scoped.execute(
                `INSERT INTO langgraph.snapshot_references(instance_id,root_task_id,snapshot_id,object_sha256,mime_type,byte_length)
               VALUES (:instance,$1,$2,decode($3,'hex'),'image/png',$4)`,
                [scope.taskId, digest, hash, bytes.byteLength],
              );
          });
        });
        const uri: string = `/api/computer-use/snapshots?taskId=${scope.taskId}&digest=${digest}`;
        replacements.set(item.data, uri);
        media.push({ mimeType: item.mimeType, artifactUri: uri });
      }
      if (!replacements.size) return result;
      const canonical = result.canonicalOutput;
      const structured = { ...canonical?.structuredContent };
      const image = structured.image;
      if (image && typeof image === "object" && !Array.isArray(image)) {
        const { data, ...metadata } = image as Record<string, unknown>;
        const uri =
          typeof data === "string" ? replacements.get(data) : undefined;
        if (uri) structured.image = { ...metadata, artifactUri: uri };
      }
      return {
        ...result,
        display: { ...display, media },
        ...(canonical
          ? {
              canonicalOutput: {
                ...canonical,
                structuredContent: structured,
                content: canonical.content.map((block) =>
                  block.type === "image" && replacements.has(block.data)
                    ? {
                        type: "text" as const,
                        text: `[Attached ${block.mimeType}: ${replacements.get(block.data)}]`,
                      }
                    : block,
                ),
              },
            }
          : {}),
      };
    },
    async read(actor, taskId, digest, maxBytes) {
      if (!/^[a-f0-9]{64}$/u.test(digest)) return undefined;
      return deps.persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(actor.instanceId);
        await scoped.query(
          "SELECT pg_advisory_xact_lock_shared(hashtextextended('harness-instance:' || :instance::text,0))",
        );
        return runWithHeldSharedHarnessLock(actor.instanceId, async () => {
          const liveTask = () =>
            scoped.queryOne(
              "select id from public.code_ui_sessions where instance_id=:instance and id=$1 and deleted_at is null and execution_state<>'revoking'",
              [taskId],
            );
          if (!(await liveTask())) return undefined;
          const reference = await scoped.queryOne<{
            hash: string;
            byte_length: string;
          }>(
            `SELECT encode(object_sha256,'hex') AS hash,byte_length FROM langgraph.snapshot_references
         WHERE instance_id=:instance AND root_task_id=$1 AND snapshot_id=$2`,
            [taskId, digest],
          );
          try {
            if (reference && Number(reference.byte_length) > maxBytes)
              return undefined;
            const bytes = reference
              ? await deps.contentStore.getObject(
                  actor.instanceId,
                  reference.hash,
                )
              : await bucket.download(path(actor.instanceId, taskId, digest), {
                  maxBytes,
                });
            if (reference && bytes.byteLength !== Number(reference.byte_length))
              return undefined;
            return (await liveTask()) ? bytes : undefined;
          } catch {
            return undefined;
          }
        });
      });
    },
  };
}
