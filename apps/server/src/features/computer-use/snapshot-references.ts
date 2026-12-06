import { runWithHeldSharedHarnessLock } from "../../agent/persistence/content-lock.js";
import type { ContentStorage } from "../../agent/persistence/content-storage.js";
import type { BlobStore } from "../blob/types.js";
import type {
  InstanceSqlClient,
  PersistenceService,
} from "../persistence/types.js";

type SnapshotReference = {
  snapshot_id: string;
  hash: string;
  byte_length: string;
};

/** 在新 Task 发布前准备旧截图正文，别名与目标 Task 在同一 SQL 事务内发表。 */
export function createSnapshotReferenceCopy(deps: {
  persistence: PersistenceService;
  blob: BlobStore;
  readContentStore: () => Promise<
    Pick<ContentStorage, "putObject" | "withSharedLock">
  >;
}) {
  return async (input: {
    instanceId: string;
    sourceTaskId: string;
    targetTaskId: string;
    preparationId?: string;
    snapshotIds: readonly string[];
    maxBytes: number;
  }) => {
    const contentStore = await deps.readContentStore();
    return deps.persistence.transaction(async (tx) => {
      const scoped = tx.forInstance(input.instanceId);
      // 统一在 persistence 事务连接内拿事务级共享咨询锁，消除与 lockPool 的跨池锁顺序倒置。
      await scoped.query(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended('harness-instance:' || :instance::text,0))",
      );
      return runWithHeldSharedHarnessLock(input.instanceId, async () => {
        if (
          !(await scoped.queryOne(
            "SELECT id FROM public.code_ui_sessions WHERE instance_id=:instance AND id=$1 AND root_session_id=id AND deleted_at IS NULL AND execution_state<>'revoking'",
            [input.sourceTaskId],
          ))
        )
          throw new Error("源 Task 截图已不可用。");
        const references = await scoped.query<SnapshotReference>(
          `SELECT snapshot_id,encode(object_sha256,'hex') AS hash,byte_length FROM langgraph.snapshot_references
         WHERE instance_id=:instance AND root_task_id=$1 AND snapshot_id=ANY($2::text[])`,
          [input.sourceTaskId, input.snapshotIds],
        );
        const known = new Set(
          references.map((reference) => reference.snapshot_id),
        );
        for (const digest of new Set(input.snapshotIds)) {
          if (known.has(digest)) continue;
          if (!/^[a-f0-9]{64}$/u.test(digest))
            throw new Error("截图引用无效。");
          const bytes = await deps.blob
            .bucket("computer-use-snapshots")
            .download(
              `${input.instanceId}/${input.sourceTaskId}/${digest}.png`,
              {
                maxBytes: input.maxBytes,
              },
            );
          const hash = await contentStore.putObject(input.instanceId, bytes);
          references.push({
            snapshot_id: digest,
            hash,
            byte_length: String(bytes.byteLength),
          });
        }
        const publish = async (target: InstanceSqlClient) => {
          if (target.instanceId !== input.instanceId)
            throw new Error("截图实例归属不匹配。");
          for (const reference of references) {
            await target.execute(
              `INSERT INTO langgraph.snapshot_references(instance_id,root_task_id,snapshot_id,object_sha256,mime_type,byte_length)
             VALUES (:instance,$1,$2,decode($3,'hex'),'image/png',$4) ON CONFLICT DO NOTHING`,
              [
                input.targetTaskId,
                reference.snapshot_id,
                reference.hash,
                reference.byte_length,
              ],
            );
            const row = await target.queryOne(
              `SELECT snapshot_id FROM langgraph.snapshot_references WHERE instance_id=:instance AND root_task_id=$1 AND snapshot_id=$2
             AND object_sha256=decode($3,'hex') AND byte_length=$4`,
              [
                input.targetTaskId,
                reference.snapshot_id,
                reference.hash,
                reference.byte_length,
              ],
            );
            if (!row) throw new Error("目标 Task 截图引用冲突。");
          }
        };
        if (input.preparationId) {
          const preparation = await scoped.queryOne(
            "SELECT id FROM public.code_history_preparations WHERE instance_id=:instance AND id=$1 AND target_task_id=$2 AND published=false FOR UPDATE",
            [input.preparationId, input.targetTaskId],
          );
          if (!preparation) throw new Error("截图准备租约已失效。");
          // 准备期间目标 Task 尚不可读，别名保护正文直到发布或丢弃。
          await publish(scoped);
        }
        return publish;
      });
    });
  };
}
