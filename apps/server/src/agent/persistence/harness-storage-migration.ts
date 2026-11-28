import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  AGENT_GOVERNANCE_LIMITS,
} from "@kenfutwork/shared";
import { MemorySaver } from "@langchain/langgraph-checkpoint";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import type pg from "pg";
import { createLocalFsBlobStore } from "../../features/blob/providers/local-fs.js";
import { HARNESS_CONTENT_BUCKET } from "../../features/blob/types.js";
import { CONTENT_TYPE, ContentCodec } from "./content-codec.js";
import { ContentGc } from "./content-gc.js";
import { withHarnessInstanceLock } from "./content-lock.js";
import { ContentStorage, contentHash } from "./content-storage.js";

const defaults = AGENT_GOVERNANCE_DEFAULTS;
const native = new MemorySaver().serde;
const snapshotBucket = "computer-use-snapshots";
const relations = [
  "checkpoint_blobs",
  "checkpoint_writes",
  "checkpoints",
] as const;
type RowKind = "blob" | "write" | "checkpoint" | "snapshot";
type Key = [RowKind, ...string[]];
type Queryable = pg.Pool | pg.PoolClient;
type JsonRecord = Record<string, unknown>;
type Envelope = { type: string; data: string };
type Ledger = {
  migration_key: string;
  instance_id: string;
  source_digest: Buffer;
  value_digest: Buffer;
  target_digest: Buffer;
  target_node_hash: Buffer | null;
};
type Reference = {
  thread_id: string;
  instance_id: string;
  root_task_id: string | null;
  ref_kind: string;
  ref_id: string;
};
type Owner = {
  thread_id: string;
  instance_id: string;
  root_task_id: string | null;
  status: string;
  cleanup: boolean;
};
type PhysicalRow = {
  type: string;
  blob: Buffer | null;
  channel: string;
  parent_checkpoint_id: string | null;
  checkpoint: JsonRecord;
  metadata: JsonRecord;
  content_format: number;
};
type Snapshot = {
  instanceId: string;
  taskId: string;
  digest: string;
  path: string;
  length: number;
};

export function migrationKey(key: Key): string {
  return JSON.stringify(["v1", ...key]);
}

export function parseHarnessStorageArgs(args: string[]) {
  const operation = args[0];
  if (
    operation !== "inspect" &&
    operation !== "convert" &&
    operation !== "verify"
  )
    throw new Error("请指定 harness-storage inspect、convert 或 verify。");
  let blobDir: string | undefined;
  let batchSize: number = defaults.harnessGcBatchSize;
  let reclaim = false;
  const seen = new Set<string>();
  for (let index = 1; index < args.length; index++) {
    const flag = args[index];
    if (!flag || seen.has(flag)) throw new Error("重复的维护参数。");
    seen.add(flag);
    if (flag === "--blob-dir") blobDir = args[++index];
    else if (flag === "--batch-size" && operation === "convert") {
      const value = args[++index] ?? "";
      if (!/^\d+$/u.test(value)) throw new Error("批次大小无效。");
      batchSize = Number(value);
    } else if (flag === "--reclaim" && operation === "convert") reclaim = true;
    else throw new Error(`未知维护参数 ${flag}。`);
  }
  if (!blobDir || !isAbsolute(blobDir))
    throw new Error("请提供绝对路径 --blob-dir。");
  assertBatchSize(batchSize);
  return { operation, blobDir, batchSize, reclaim } as const;
}

function assertBatchSize(batchSize: number) {
  const { min, max } = AGENT_GOVERNANCE_LIMITS.harnessGcBatchSize;
  if (!Number.isInteger(batchSize) || batchSize < min || batchSize > max)
    throw new Error(`批次大小必须为 ${min} 至 ${max} 的整数。`);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (entry && typeof entry === "object" && !Array.isArray(entry))
      return Object.fromEntries(
        Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      );
    return entry;
  });
}

function digest(value: unknown): Buffer {
  return Buffer.from(contentHash(Buffer.from(canonical(value))), "hex");
}

async function valueDigest(value: unknown): Promise<Buffer> {
  const [type, bytes] = await native.dumpsTyped(value);
  return digest([
    type,
    type === "json"
      ? JSON.parse(Buffer.from(bytes).toString("utf8"))
      : Buffer.from(bytes).toString("base64"),
  ]);
}

export function assertMigrationReplay(
  key: string,
  actual: Buffer,
  expected: Buffer,
) {
  if (!actual.equals(expected))
    throw new Error(`迁移源摘要或还原内容冲突 ${key}。`);
}

export function uniqueThreadOwner(references: Reference[], owner?: Owner) {
  if (!references.length || owner?.status === "revoked") return undefined;
  const instances = new Set(references.map((ref) => ref.instance_id));
  const roots = new Set(
    references.flatMap((ref) => (ref.root_task_id ? [ref.root_task_id] : [])),
  );
  const instanceId = references[0]?.instance_id;
  const rootTaskId = [...roots][0] ?? owner?.root_task_id ?? null;
  if (
    !instanceId ||
    instances.size !== 1 ||
    roots.size > 1 ||
    (owner &&
      (owner.instance_id !== instanceId ||
        (owner.root_task_id && owner.root_task_id !== rootTaskId)))
  )
    return undefined;
  return { instanceId, rootTaskId };
}

const physicalThreads = `SELECT thread_id FROM langgraph.checkpoint_blobs
  UNION SELECT thread_id FROM langgraph.checkpoint_writes
  UNION SELECT thread_id FROM langgraph.checkpoints`;

async function threadInventory(sql: Queryable) {
  const threads = (
    await sql.query<{ thread_id: string }>(
      `${physicalThreads} ORDER BY thread_id`,
    )
  ).rows;
  const owners = new Map(
    (
      await sql.query<Owner>(`SELECT o.*, EXISTS(
    SELECT 1 FROM langgraph.storage_cleanup_jobs j WHERE j.instance_id=o.instance_id AND j.target_kind='thread' AND j.target_key=o.thread_id
  ) AS cleanup FROM langgraph.thread_owners o`)
    ).rows.map((row) => [row.thread_id, row]),
  );
  const references = (
    await sql.query<Reference>(`WITH chats AS (
    SELECT c.thread_id,c.instance_id,COALESCE(s.root_session_id,c.id) AS root_task_id,c.id AS ref_id,s.root_session_id AS task_id
    FROM public.chat_sessions c LEFT JOIN public.code_ui_sessions s ON s.instance_id=c.instance_id AND s.chat_session_id=c.id
    WHERE c.thread_id IS NOT NULL AND (s.id IS NULL OR s.deleted_at IS NULL)
  ) SELECT thread_id,instance_id,root_task_id,'chat' AS ref_kind,ref_id FROM chats
  UNION SELECT thread_id,instance_id,root_task_id,'task',task_id FROM chats WHERE task_id IS NOT NULL
  UNION SELECT target_thread_id,instance_id,NULL,'preparation',id FROM public.code_history_preparations
  UNION SELECT c.thread_id,p.instance_id,c.root_task_id,'preparation',p.id FROM public.code_history_preparations p JOIN chats c ON c.instance_id=p.instance_id AND c.task_id=p.source_task_id
  UNION SELECT o.thread_id,o.instance_id,o.root_task_id,'task',s.id FROM langgraph.thread_owners o JOIN public.code_ui_sessions s
    ON s.instance_id=o.instance_id AND s.id=o.root_task_id WHERE o.status='active' AND s.root_session_id=s.id AND s.deleted_at IS NULL
  UNION SELECT o.thread_id,p.instance_id,o.root_task_id,'preparation',p.id FROM public.code_history_preparations p JOIN langgraph.thread_owners o
    ON o.instance_id=p.instance_id AND o.root_task_id=p.source_task_id WHERE o.status='active'
  UNION SELECT r.thread_id,r.instance_id,o.root_task_id,r.ref_kind,r.ref_id FROM langgraph.thread_references r JOIN langgraph.thread_owners o USING(instance_id,thread_id) WHERE o.status='active'`)
  ).rows;
  const byThread = new Map<string, Reference[]>();
  for (const ref of references) {
    const existing = byThread.get(ref.thread_id) ?? [];
    existing.push(ref);
    byThread.set(ref.thread_id, existing);
  }
  return threads.map(({ thread_id }) => {
    const refs = byThread.get(thread_id) ?? [];
    const owner = owners.get(thread_id);
    return {
      threadId: thread_id,
      refs,
      owner,
      resolved: uniqueThreadOwner(refs, owner),
      revoked: owner?.status === "revoked" && owner.cleanup && !refs.length,
    };
  });
}

async function sizes(sql: Queryable) {
  const result = await sql.query<{ relation: string; bytes: string }>(
    `SELECT name AS relation,pg_total_relation_size(('langgraph.'||name)::regclass) AS bytes FROM unnest($1::text[]) AS name`,
    [relations],
  );
  return Object.fromEntries(
    result.rows.map((row) => [row.relation, Number(row.bytes)]),
  );
}

async function directories(path: string) {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error(`维护目录无效 ${path}。`);
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return [];
    throw error;
  }
}

async function snapshots(root: string) {
  const found: Snapshot[] = [];
  const base = join(root, snapshotBucket);
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
  for (const instance of await directories(base)) {
    if (!uuid.test(instance.name) || !instance.isDirectory())
      throw new Error(`无法确认旧截图实例目录 ${instance.name}。`);
    for (const task of await directories(join(base, instance.name))) {
      if (!uuid.test(task.name) || !task.isDirectory())
        throw new Error(`无法确认旧截图 Task 目录 ${task.name}。`);
      for (const file of await directories(
        join(base, instance.name, task.name),
      )) {
        if (!file.isFile() || !/^[a-f0-9]{64}\.png$/u.test(file.name))
          throw new Error(`无法确认旧截图文件 ${file.name}。`);
        const path = `${instance.name}/${task.name}/${file.name}`;
        found.push({
          instanceId: instance.name,
          taskId: task.name,
          digest: file.name.slice(0, -4),
          path,
          length: (await lstat(join(base, path))).size,
        });
      }
    }
  }
  return found;
}

const locations = {
  blob: {
    table: "checkpoint_blobs",
    where: "thread_id=$1 AND checkpoint_ns=$2 AND channel=$3 AND version=$4",
  },
  write: {
    table: "checkpoint_writes",
    where:
      "thread_id=$1 AND checkpoint_ns=$2 AND checkpoint_id=$3 AND task_id=$4 AND idx=$5",
  },
  checkpoint: {
    table: "checkpoints",
    where: "thread_id=$1 AND checkpoint_ns=$2 AND checkpoint_id=$3",
  },
} as const;
type CheckpointKey = ["blob" | "write" | "checkpoint", ...string[]];

async function orderedKeys(
  sql: Queryable,
  thread: string,
): Promise<CheckpointKey[]> {
  const checkpoints = (
    await sql.query<{
      checkpoint_ns: string;
      checkpoint_id: string;
      parent_checkpoint_id: string | null;
      versions: Record<string, string | number>;
    }>(
      `SELECT checkpoint_ns,checkpoint_id,parent_checkpoint_id,checkpoint->'channel_versions' AS versions FROM langgraph.checkpoints WHERE thread_id=$1 ORDER BY checkpoint_ns,checkpoint_id`,
      [thread],
    )
  ).rows;
  const blobs = (
    await sql.query<{
      checkpoint_ns: string;
      channel: string;
      version: string;
    }>(
      "SELECT checkpoint_ns,channel,version FROM langgraph.checkpoint_blobs WHERE thread_id=$1 ORDER BY checkpoint_ns,channel,version",
      [thread],
    )
  ).rows;
  const writes = (
    await sql.query<{
      checkpoint_ns: string;
      checkpoint_id: string;
      task_id: string;
      idx: number;
    }>(
      "SELECT checkpoint_ns,checkpoint_id,task_id,idx FROM langgraph.checkpoint_writes WHERE thread_id=$1 ORDER BY checkpoint_ns,checkpoint_id,task_id,idx",
      [thread],
    )
  ).rows;
  const checkpointId = (ns: string, id: string) => JSON.stringify([ns, id]);
  const byId = new Map(
    checkpoints.map((row) => [
      checkpointId(row.checkpoint_ns, row.checkpoint_id),
      row,
    ]),
  );
  const blobKeys = new Map(
    blobs.map((row) => {
      const key: CheckpointKey = [
        "blob",
        thread,
        row.checkpoint_ns,
        row.channel,
        row.version,
      ];
      return [migrationKey(key), key];
    }),
  );
  const allBlobKeys = new Set(blobKeys.keys());
  const writeKeys = new Map<string, CheckpointKey[]>();
  for (const row of writes) {
    const id = checkpointId(row.checkpoint_ns, row.checkpoint_id);
    const keys = writeKeys.get(id) ?? [];
    keys.push([
      "write",
      thread,
      row.checkpoint_ns,
      row.checkpoint_id,
      row.task_id,
      String(row.idx),
    ]);
    writeKeys.set(id, keys);
  }
  const processed = new Set<string>();
  const result: CheckpointKey[] = [];
  for (const row of checkpoints) {
    const chain: typeof checkpoints = [];
    const visited = new Set<string>();
    let current: (typeof checkpoints)[number] | undefined = row;
    while (current) {
      const id = checkpointId(current.checkpoint_ns, current.checkpoint_id);
      if (processed.has(id)) break;
      if (visited.has(id)) throw new Error(`checkpoint 父链循环 ${thread}。`);
      visited.add(id);
      chain.push(current);
      current = current.parent_checkpoint_id
        ? byId.get(
            checkpointId(current.checkpoint_ns, current.parent_checkpoint_id),
          )
        : undefined;
    }
    for (const checkpoint of chain.reverse()) {
      const { checkpoint_ns: ns, checkpoint_id: id, versions } = checkpoint;
      for (const [channel, version] of Object.entries(versions ?? {})) {
        const key: CheckpointKey = [
          "blob",
          thread,
          ns,
          channel,
          String(version),
        ];
        if (blobKeys.delete(migrationKey(key))) result.push(key);
        else if (!allBlobKeys.has(migrationKey(key)))
          throw new Error(`checkpoint 通道版本缺失 ${migrationKey(key)}。`);
      }
      result.push(["checkpoint", thread, ns, id]);
      const identity = checkpointId(ns, id);
      result.push(...(writeKeys.get(identity) ?? []));
      writeKeys.delete(identity);
      processed.add(identity);
    }
  }
  result.push(...blobKeys.values());
  for (const keys of writeKeys.values()) result.push(...keys);
  return result;
}

async function readRow(sql: Queryable, key: CheckpointKey, lock = false) {
  const { table, where } = locations[key[0]];
  const row = (
    await sql.query<PhysicalRow>(
      `SELECT * FROM langgraph.${table} WHERE ${where}${lock ? " FOR UPDATE" : ""}`,
      key.slice(1),
    )
  ).rows[0];
  if (!row) throw new Error(`迁移源记录缺失 ${migrationKey(key)}。`);
  return row;
}

function rowDigest(key: CheckpointKey, row: PhysicalRow) {
  return digest(
    key[0] === "checkpoint"
      ? [row.parent_checkpoint_id, row.checkpoint, row.metadata]
      : [row.channel, row.type, row.blob?.toString("base64") ?? null],
  );
}

function rowRoot(key: CheckpointKey, row: PhysicalRow): Buffer | null {
  if (key[0] !== "checkpoint")
    return row.type === CONTENT_TYPE ? row.blob : null;
  const envelope = row.metadata.serialized as Envelope | undefined;
  return row.content_format === 1 && envelope?.type === CONTENT_TYPE
    ? Buffer.from(envelope.data, "hex")
    : null;
}

function pack([type, bytes]: [string, Uint8Array]): Envelope {
  return { type, data: Buffer.from(bytes).toString("hex") };
}

export class HarnessStorageMigration {
  private readonly blob;
  private readonly contentStore;
  private readonly codec;

  constructor(
    private readonly pool: pg.Pool,
    private readonly lockPool: pg.Pool,
    private readonly blobDir: string,
  ) {
    this.blob = createLocalFsBlobStore({
      rootDir: blobDir,
      publicBaseUrl: "http://localhost",
      signingSecret: "harness-maintenance",
    });
    this.contentStore = new ContentStorage(pool, this.blob, lockPool);
    this.codec = new ContentCodec(this.contentStore, native);
  }

  private async root() {
    const path = await realpath(this.blobDir);
    if (!isAbsolute(this.blobDir) || !(await lstat(path)).isDirectory())
      throw new Error("Blob 维护目录无效。");
    // 内容库的三个目录层级均须位于显式指定的本地目录内。
    const bucket = join(path, HARNESS_CONTENT_BUCKET);
    for (const instance of await directories(bucket)) {
      if (!instance.isDirectory())
        throw new Error(`内容库实例目录无效 ${instance.name}。`);
      for (const namespace of await directories(join(bucket, instance.name))) {
        if (
          !namespace.isDirectory() ||
          namespace.name !== HARNESS_CONTENT_BUCKET
        )
          throw new Error(`内容库命名空间无效 ${namespace.name}。`);
        for (const file of await directories(
          join(bucket, instance.name, namespace.name),
        ))
          if (!file.isFile()) throw new Error(`内容库文件无效 ${file.name}。`);
      }
    }
    return path;
  }

  async inspect() {
    const root = await this.root();
    const threads = await threadInventory(this.pool);
    const counts = (
      await this.pool.query<{
        relation: string;
        rows: string;
        legacy: string;
      }>(`SELECT 'checkpoint_blobs' AS relation,count(*) AS rows,count(*) FILTER (WHERE type<>'kfw-value-v1') AS legacy FROM langgraph.checkpoint_blobs
      UNION ALL SELECT 'checkpoint_writes',count(*),count(*) FILTER (WHERE type<>'kfw-value-v1') FROM langgraph.checkpoint_writes
      UNION ALL SELECT 'checkpoints',count(*),count(*) FILTER (WHERE content_format=0) FROM langgraph.checkpoints`)
    ).rows;
    const progress = (
      await this.pool.query(
        "SELECT row_kind,status,count(*)::integer AS count FROM langgraph.storage_migration_progress GROUP BY row_kind,status ORDER BY row_kind,status",
      )
    ).rows;
    return {
      counts,
      relationSizes: await sizes(this.pool),
      unownedThreads: threads
        .filter((t) => !t.resolved && !t.revoked)
        .map((t) => t.threadId),
      revokedThreads: threads.filter((t) => t.revoked).map((t) => t.threadId),
      legacySnapshots: (await snapshots(root)).length,
      progress,
    };
  }

  private async transaction<T>(
    client: pg.PoolClient,
    operation: () => Promise<T>,
  ): Promise<T> {
    await client.query("BEGIN");
    try {
      const result = await operation();
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }

  private async ledger(sql: Queryable, key: Key) {
    return (
      await sql.query<Ledger>(
        "SELECT * FROM langgraph.storage_migration_progress WHERE migration_key=$1",
        [migrationKey(key)],
      )
    ).rows[0];
  }

  private async record(
    sql: Queryable,
    key: Key,
    instanceId: string,
    source: Buffer,
    value: Buffer,
    target: Buffer,
    node: Buffer | null,
  ) {
    await sql.query(
      `INSERT INTO langgraph.storage_migration_progress(migration_key,instance_id,row_kind,thread_id,source_digest,value_digest,target_digest,target_node_hash,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'converted')`,
      [
        migrationKey(key),
        instanceId,
        key[0],
        key[1],
        source,
        value,
        target,
        node,
      ],
    );
  }

  private async semantic(
    instanceId: string,
    key: CheckpointKey,
    row: PhysicalRow,
  ) {
    if (key[0] !== "checkpoint") {
      if (row.type === "empty") return digest([row.channel, "empty"]);
      if (!row.blob) throw new Error(`持久化正文缺失 ${migrationKey(key)}。`);
      return digest([
        row.channel,
        (
          await valueDigest(
            await this.codec.decode(instanceId, row.type, row.blob),
          )
        ).toString("hex"),
      ]);
    }
    let metadata: unknown = row.metadata;
    let checkpoint = row.checkpoint;
    if (row.content_format === 1) {
      const envelope = row.metadata.serialized as Envelope;
      metadata = await this.codec.decode(
        instanceId,
        envelope.type,
        Buffer.from(envelope.data, "hex"),
      );
      const { kfw_extra, ...control } = checkpoint;
      if (kfw_extra) {
        const extra = kfw_extra as Envelope;
        checkpoint = {
          ...control,
          ...((await this.codec.decode(
            instanceId,
            extra.type,
            Buffer.from(extra.data, "hex"),
          )) as JsonRecord),
        };
      }
    } else {
      metadata = await native.loadsTyped(
        "json",
        Buffer.from(JSON.stringify(metadata)),
      );
    }
    return digest([
      row.parent_checkpoint_id,
      checkpoint,
      (await valueDigest(metadata)).toString("hex"),
    ]);
  }

  private async previousRoot(
    sql: Queryable,
    key: CheckpointKey,
    channel: string,
  ) {
    const [, thread, ns, id, version] = key;
    const row = (
      await sql.query<{ hash: string }>(
        `SELECT encode(b.blob,'hex') AS hash FROM langgraph.checkpoints c
      JOIN langgraph.checkpoints p ON p.thread_id=c.thread_id AND p.checkpoint_ns=c.checkpoint_ns AND p.checkpoint_id=c.parent_checkpoint_id
      JOIN langgraph.checkpoint_blobs b ON b.thread_id=p.thread_id AND b.checkpoint_ns=p.checkpoint_ns AND b.channel=$3 AND b.version=p.checkpoint->'channel_versions'->>$3
      WHERE c.thread_id=$1 AND c.checkpoint_ns=$2 AND b.type=$5 AND ${key[0] === "blob" ? "c.checkpoint->'channel_versions'->>$3=$4 AND b.version<>$4" : "c.checkpoint_id=$4"} ORDER BY c.checkpoint_id LIMIT 1`,
        [thread, ns, channel, key[0] === "blob" ? version : id, CONTENT_TYPE],
      )
    ).rows[0];
    return row?.hash;
  }

  private async checkRow(
    sql: Queryable,
    instanceId: string,
    key: CheckpointKey,
    row: PhysicalRow,
    ledger: Ledger | undefined,
  ) {
    const current = rowDigest(key, row);
    if (ledger) {
      if (ledger.instance_id !== instanceId)
        throw new Error(`迁移归属冲突 ${migrationKey(key)}。`);
      assertMigrationReplay(
        ledger.migration_key,
        current,
        ledger.target_digest,
      );
    }
    const semantic = await this.semantic(instanceId, key, row);
    if (ledger) {
      assertMigrationReplay(
        ledger.migration_key,
        semantic,
        ledger.value_digest,
      );
      const root = rowRoot(key, row);
      if (
        root
          ? !ledger.target_node_hash?.equals(root)
          : ledger.target_node_hash !== null
      )
        throw new Error(`迁移目标根冲突 ${ledger.migration_key}。`);
    }
    const root = rowRoot(key, row);
    if (root) {
      const [, thread, ns, id, versionOrTask, idx] = key;
      const result = await sql.query(
        `SELECT 1 FROM langgraph.checkpoint_storage_roots WHERE instance_id=$1 AND thread_id=$2 AND checkpoint_ns=$3 AND row_kind=$4 AND checkpoint_id=$5 AND channel=$6 AND version=$7 AND task_id=$8 AND idx=$9 AND node_hash=$10`,
        [
          instanceId,
          thread,
          ns,
          key[0] === "checkpoint" ? "metadata" : key[0],
          key[0] === "blob" ? "" : id,
          key[0] === "checkpoint" ? "" : row.channel,
          key[0] === "blob" ? versionOrTask : "",
          key[0] === "write" ? versionOrTask : "",
          key[0] === "write" ? idx : 0,
          root,
        ],
      );
      if (!result.rowCount)
        throw new Error(`迁移根引用缺失 ${migrationKey(key)}。`);
    }
    if (key[0] === "checkpoint" && row.content_format === 1) {
      const extra = row.checkpoint.kfw_extra as Envelope | undefined;
      if (extra?.type === CONTENT_TYPE) {
        const result = await sql.query(
          `SELECT 1 FROM langgraph.checkpoint_storage_roots WHERE instance_id=$1 AND row_kind='checkpoint' AND thread_id=$2 AND checkpoint_ns=$3 AND checkpoint_id=$4 AND node_hash=$5`,
          [instanceId, ...key.slice(1), Buffer.from(extra.data, "hex")],
        );
        if (!result.rowCount)
          throw new Error(
            `checkpoint 额外内容根引用缺失 ${migrationKey(key)}。`,
          );
      }
    }
    return semantic;
  }

  private async convertRow(
    client: pg.PoolClient,
    instanceId: string,
    key: CheckpointKey,
  ) {
    const row = await readRow(client, key, true);
    const ledger = await this.ledger(client, key);
    const semantic = await this.checkRow(client, instanceId, key, row, ledger);
    if (
      ledger ||
      rowRoot(key, row) ||
      (key[0] === "checkpoint" && row.content_format === 1)
    )
      return false;
    const source = rowDigest(key, row);
    const { table, where } = locations[key[0]];
    const parameters = key.slice(1);
    const next = parameters.length + 1;
    const threshold = defaults.harnessContentOffloadBytes;
    if (key[0] === "checkpoint") {
      const metadata = await native.loadsTyped(
        "json",
        Buffer.from(JSON.stringify(row.metadata)),
      );
      const wrapped = {
        kfw_format: 1,
        serialized: pack(
          await this.codec.encode(instanceId, metadata, threshold, {
            forceNode: true,
          }),
        ),
      };
      // 原生 checkpoint 顶层由 SDK 直接读取，保持其控制字段与额外字段的 JSON 语义。
      if (Object.hasOwn(row.checkpoint, "kfw_extra"))
        throw new Error(`原生 checkpoint 包含保留字段 ${migrationKey(key)}。`);
      await client.query(
        `UPDATE langgraph.${table} SET metadata=$${next} WHERE ${where}`,
        [...parameters, wrapped],
      );
    } else if (row.type !== "empty") {
      if (!row.blob) throw new Error(`持久化正文缺失 ${migrationKey(key)}。`);
      const value = await this.codec.decode(instanceId, row.type, row.blob);
      const [type, bytes] = await this.codec.encode(
        instanceId,
        value,
        threshold,
        {
          messages: row.channel === "messages",
          previousRoot: await this.previousRoot(client, key, row.channel),
          rememberSequence: key[0] === "blob",
          forceNode: true,
        },
      );
      await client.query(
        `UPDATE langgraph.${table} SET type=$${next},blob=$${next + 1} WHERE ${where}`,
        [...parameters, type, Buffer.from(bytes)],
      );
    }
    const converted = await readRow(client, key);
    assertMigrationReplay(
      migrationKey(key),
      await this.checkRow(client, instanceId, key, converted, undefined),
      semantic,
    );
    await this.record(
      client,
      key,
      instanceId,
      source,
      semantic,
      rowDigest(key, converted),
      rowRoot(key, converted),
    );
    return true;
  }

  private async snapshotOwned(sql: Queryable, snapshot: Snapshot) {
    return Boolean(
      (
        await sql.query(
          `SELECT 1 FROM public.code_ui_sessions WHERE instance_id=$1 AND id=$2 AND deleted_at IS NULL AND execution_state<>'revoking'
      UNION SELECT 1 FROM public.code_history_preparations WHERE instance_id=$1 AND target_task_id=$2 AND published=false`,
          [snapshot.instanceId, snapshot.taskId],
        )
      ).rowCount,
    );
  }

  private async readSnapshot(snapshot: Snapshot) {
    const bytes = await this.blob
      .bucket(snapshotBucket)
      .download(snapshot.path, { maxBytes: snapshot.length });
    if (
      bytes.byteLength !== snapshot.length ||
      !Buffer.from(bytes)
        .subarray(0, 8)
        .equals(Buffer.from("89504e470d0a1a0a", "hex"))
    )
      throw new Error(`旧截图正文无效 ${snapshot.path}。`);
    return bytes;
  }

  private async convertSnapshot(client: pg.PoolClient, snapshot: Snapshot) {
    const { instanceId, taskId, digest: alias } = snapshot;
    const key: Key = ["snapshot", taskId, instanceId, alias];
    const bytes = await this.readSnapshot(snapshot);
    const source = Buffer.from(contentHash(bytes), "hex");
    const ledger = await this.ledger(client, key);
    if (ledger)
      assertMigrationReplay(migrationKey(key), source, ledger.source_digest);
    await this.contentStore.putObject(instanceId, bytes);
    await client.query(
      `INSERT INTO langgraph.snapshot_references(instance_id,root_task_id,snapshot_id,object_sha256,mime_type,byte_length) VALUES($1,$2,$3,$4,'image/png',$5) ON CONFLICT DO NOTHING`,
      [instanceId, taskId, alias, source, bytes.byteLength],
    );
    const reference = await client.query(
      "SELECT 1 FROM langgraph.snapshot_references WHERE instance_id=$1 AND root_task_id=$2 AND snapshot_id=$3 AND object_sha256=$4 AND byte_length=$5",
      [instanceId, taskId, alias, source, bytes.byteLength],
    );
    if (!reference.rowCount)
      throw new Error(`旧截图别名冲突 ${snapshot.path}。`);
    if (!ledger)
      await this.record(client, key, instanceId, source, source, source, null);
    return !ledger;
  }

  private async currentInline(
    sql: Queryable,
    key: CheckpointKey,
    row: PhysicalRow,
  ) {
    if (key[0] === "checkpoint") return row.content_format === 1;
    if (row.type === CONTENT_TYPE || row.type === "empty") return true;
    // 正常运行时的小值仍可采用原生 bytes/JSON 格式，新版 checkpoint 可以引用这些值。
    const [, thread, ns, id, version] = key;
    const rows = await sql.query<{ current: boolean }>(
      `SELECT count(*)>0 AND bool_and(content_format=1 AND NOT EXISTS(
      SELECT 1 FROM langgraph.storage_migration_progress p WHERE p.row_kind='checkpoint' AND p.thread_id=c.thread_id
        AND p.migration_key::jsonb->>3=c.checkpoint_ns AND p.migration_key::jsonb->>4=c.checkpoint_id
    )) AS current FROM langgraph.checkpoints c WHERE thread_id=$1 AND checkpoint_ns=$2 AND ${key[0] === "blob" ? "checkpoint->'channel_versions'->>$3=$4" : "checkpoint_id=$3"}`,
      key[0] === "blob" ? [thread, ns, id, version] : [thread, ns, id],
    );
    return rows.rows[0]?.current === true;
  }

  private async verifyInstance(
    client: Queryable,
    instanceId: string,
    inventory: Awaited<ReturnType<typeof threadInventory>>,
    files: Snapshot[],
  ) {
    const checked = new Set<string>();
    let rows = 0;
    for (const thread of inventory.filter(
      (t) => t.resolved?.instanceId === instanceId,
    )) {
      for (const key of await orderedKeys(client, thread.threadId)) {
        const row = await readRow(client, key);
        const ledger = await this.ledger(client, key);
        if (!ledger && !(await this.currentInline(client, key, row)))
          throw new Error(`仍有待转换记录 ${migrationKey(key)}。`);
        await this.checkRow(client, instanceId, key, row, ledger);
        if (ledger) checked.add(ledger.migration_key);
        rows++;
      }
    }
    const references = (
      await client.query<{
        root_task_id: string;
        snapshot_id: string;
        hash: string;
        byte_length: string;
      }>(
        "SELECT root_task_id,snapshot_id,encode(object_sha256,'hex') AS hash,byte_length FROM langgraph.snapshot_references WHERE instance_id=$1",
        [instanceId],
      )
    ).rows;
    const known = new Set<string>();
    for (const ref of references) {
      const key: Key = [
        "snapshot",
        ref.root_task_id,
        instanceId,
        ref.snapshot_id,
      ];
      const bytes = await this.contentStore.getObject(instanceId, ref.hash);
      if (bytes.byteLength !== Number(ref.byte_length))
        throw new Error(`截图长度冲突 ${migrationKey(key)}。`);
      const file = files.find(
        (entry) =>
          entry.instanceId === instanceId &&
          entry.taskId === ref.root_task_id &&
          entry.digest === ref.snapshot_id,
      );
      if (file && !Buffer.from(await this.readSnapshot(file)).equals(bytes))
        throw new Error(`旧截图字节冲突 ${file.path}。`);
      const ledger = await this.ledger(client, key);
      if (ledger) {
        const hash = Buffer.from(ref.hash, "hex");
        assertMigrationReplay(migrationKey(key), hash, ledger.source_digest);
        assertMigrationReplay(migrationKey(key), hash, ledger.target_digest);
        assertMigrationReplay(migrationKey(key), hash, ledger.value_digest);
        checked.add(ledger.migration_key);
      }
      known.add(migrationKey(key));
    }
    for (const file of files.filter(
      (entry) => entry.instanceId === instanceId,
    )) {
      if (
        (await this.snapshotOwned(client, file)) &&
        !known.has(
          migrationKey(["snapshot", file.taskId, instanceId, file.digest]),
        )
      )
        throw new Error(`旧截图尚未转换 ${file.path}。`);
    }
    const ledger = (
      await client.query<Ledger>(
        "SELECT migration_key FROM langgraph.storage_migration_progress WHERE instance_id=$1",
        [instanceId],
      )
    ).rows;
    for (const entry of ledger)
      if (!checked.has(entry.migration_key))
        throw new Error(`迁移账本对应记录缺失 ${entry.migration_key}。`);
    const objects = await this.verifyObjects(client, instanceId);
    return { rows, snapshots: references.length, objects };
  }

  private async verifyObjects(client: Queryable, instanceId: string) {
    const objects = (
      await client.query<{ hash: string }>(
        "SELECT encode(sha256,'hex') AS hash FROM langgraph.content_objects WHERE instance_id=$1 AND deleting_at IS NULL",
        [instanceId],
      )
    ).rows;
    for (const object of objects)
      await this.contentStore.getObject(instanceId, object.hash);
    return objects.length;
  }

  async verify() {
    const files = await snapshots(await this.root());
    const inventory = await threadInventory(this.pool);
    const instances = (
      await this.pool.query<{ id: string }>(
        "SELECT id FROM public.local_instances ORDER BY id",
      )
    ).rows;
    const verified = [];
    for (const { id } of instances)
      verified.push(
        await withHarnessInstanceLock(this.lockPool, id, true, (client) =>
          this.verifyInstance(client, id, inventory, files),
        ),
      );
    const unownedSnapshots = [];
    for (const file of files)
      if (!(await this.snapshotOwned(this.pool, file)))
        unownedSnapshots.push(file.path);
    return {
      verified,
      unownedThreads: inventory
        .filter((t) => !t.resolved && !t.revoked)
        .map((t) => t.threadId),
      unownedSnapshots,
    };
  }

  async convert(options: { batchSize?: number; reclaim?: boolean } = {}) {
    const batchSize = options.batchSize ?? defaults.harnessGcBatchSize;
    assertBatchSize(batchSize);
    let converted = 0;
    const maintenance = await this.lockPool.connect();
    try {
      await maintenance.query(
        "SELECT pg_advisory_lock(hashtextextended('harness-storage-migration',0))",
      );
      const root = await this.root();
      const before = await sizes(this.pool);
      const files = await snapshots(root);
      const instances = (
        await this.pool.query<{ id: string }>(
          "SELECT id FROM public.local_instances ORDER BY id",
        )
      ).rows;
      // 停机维护，每个实例独占锁覆盖所有物理行、对象和别名发布。
      for (const { id } of instances)
        await withHarnessInstanceLock(
          this.lockPool,
          id,
          true,
          async (client) => {
            const inventory = await threadInventory(client);
            await this.verifyObjects(client, id);
            for (const thread of inventory.filter(
              (t) => t.resolved?.instanceId === id,
            )) {
              await this.transaction(client, async () => {
                for (const ref of thread.refs)
                  await client.query(
                    "SELECT langgraph.hold_thread_reference($1,$2,$3,$4,$5)",
                    [
                      id,
                      ref.ref_kind,
                      ref.ref_id,
                      thread.threadId,
                      thread.resolved?.rootTaskId,
                    ],
                  );
              });
              const keys = await orderedKeys(client, thread.threadId);
              for (let offset = 0; offset < keys.length; offset += batchSize) {
                converted += await this.transaction(client, async () => {
                  let count = 0;
                  for (const key of keys.slice(offset, offset + batchSize))
                    if (await this.convertRow(client, id, key)) count++;
                  return count;
                });
              }
            }
            const owned: Snapshot[] = [];
            for (const file of files.filter((entry) => entry.instanceId === id))
              if (await this.snapshotOwned(client, file)) owned.push(file);
            for (let offset = 0; offset < owned.length; offset += batchSize) {
              converted += await this.transaction(client, async () => {
                let count = 0;
                for (const file of owned.slice(offset, offset + batchSize))
                  if (await this.convertSnapshot(client, file)) count++;
                return count;
              });
            }
            await this.verifyInstance(
              client,
              id,
              await threadInventory(client),
              files,
            );
          },
        );
      let verification = await this.verify();
      const gcSkippedInstances: string[] = [];
      if (options.reclaim) {
        const gc = new ContentGc({
          pool: this.pool,
          lockPool: this.lockPool,
          blob: this.blob,
          deleteThread: (thread) =>
            new PostgresSaver(this.pool, undefined, {
              schema: "langgraph",
            }).deleteThread(thread),
        });
        for (const { id } of instances)
          await withHarnessInstanceLock(
            this.lockPool,
            id,
            true,
            async (client) => {
              const current = await threadInventory(client);
              await this.verifyInstance(client, id, current, files);
              for (const file of files.filter(
                (entry) => entry.instanceId === id,
              ))
                if (await this.snapshotOwned(client, file))
                  await this.blob.bucket(snapshotBucket).remove([file.path]);
              // 未确认归属的旧数据保留，GC 仅处理已有撤销记录和无引用内容。
              if (
                current.some(
                  (thread) =>
                    !thread.resolved &&
                    !thread.revoked &&
                    thread.owner?.instance_id === id,
                )
              ) {
                gcSkippedInstances.push(id);
                return;
              }
              for (;;) {
                const result = await gc.collect(id, {
                  harnessGcBatchSize: batchSize,
                  harnessOrphanGraceMs: defaults.harnessOrphanGraceMs,
                });
                if (!Object.values(result).some(Boolean)) break;
              }
            },
          );
        for (const table of relations.slice(0, 2))
          await maintenance.query(`VACUUM (FULL, ANALYZE) langgraph.${table}`);
        verification = await this.verify();
      }
      return {
        converted,
        verification,
        before,
        after: await sizes(this.pool),
        reclaimed: Boolean(options.reclaim),
        gcSkippedInstances,
      };
    } finally {
      try {
        await maintenance.query(
          "SELECT pg_advisory_unlock(hashtextextended('harness-storage-migration',0))",
        );
      } finally {
        maintenance.release();
      }
    }
  }
}
