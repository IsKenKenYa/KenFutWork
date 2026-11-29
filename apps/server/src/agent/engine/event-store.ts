import { randomUUID } from "node:crypto";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import type pg from "pg";
import type { ContentStorage } from "../persistence/content-storage.js";
import type { EngineMessage } from "./types.js";

export type EngineEventInput =
  | {
      type: "user_message" | "system_note";
      payload: Extract<EngineMessage, { role: "user" }>;
    }
  | {
      type: "assistant_message";
      payload: Extract<EngineMessage, { role: "assistant" }> & {
        discardToolCalls?: true;
      };
    }
  | {
      type: "tool_result";
      payload: Extract<EngineMessage, { role: "toolResult" }>;
    }
  | {
      type: "prune";
      payload: { replacements: { index: number; message: EngineMessage }[] };
    }
  | { type: "compaction"; payload: { messages: EngineMessage[] } }
  | { type: "turn_end"; payload: { reason: string } }
  | {
      type: "task_state";
      payload: {
        taskId: string;
        name: string;
        status: "running" | "completed" | "failed" | "canceled";
        summary?: string;
      };
    };
export type EngineEvent = EngineEventInput & {
  id: string;
  threadId: string;
  seq: number;
  parentEventId: string | null;
  createdAt: string;
};
export type EngineReference = { threadId: string; headEventId: string | null };
export type EngineBranchOptions =
  | {
      preparation: true;
      boundaries: readonly string[];
      rebind?: (
        event: EngineEventInput,
        ids: ReadonlyMap<string, string>,
      ) => EngineEventInput;
    }
  | { child: true };
type BranchPreparation = { headEventId: string | null };
const invalidPreparation =
  "目标不属于本次尚未发布的上下文分支，或目标已被继续使用。";
export interface AgentEventStore {
  append(
    threadId: string,
    event: EngineEventInput,
    expectedHeadEventId?: string | null,
  ): Promise<EngineEvent>;
  appendBatch(
    threadId: string,
    events: readonly EngineEventInput[],
    expectedHeadEventId?: string | null,
  ): Promise<EngineEvent[]>;
  readMessages(
    threadId: string,
    at?: { headEventId: string },
  ): Promise<EngineMessage[]>;
  readOriginalHistory(
    threadId: string,
    offset: number,
    limit: number,
    at?: { headEventId: string },
  ): Promise<EngineEvent[]>;
  captureReference(threadId: string): Promise<EngineReference>;
  cloneBranch(
    reference: EngineReference,
    threadId: string,
    options?: EngineBranchOptions,
  ): Promise<ReadonlyMap<string, string>>;
  preparation(threadId: string): Promise<BranchPreparation | null>;
  finishPreparation(
    reference: EngineReference,
    action: "discard" | "release",
  ): Promise<void>;
  revokeThread(threadId: string): Promise<void>;
}

/** 回放及实时前缀共用投影规则；被拒绝的工具参数只保留在原始事件。 */
export function applyEngineEvent(
  messages: EngineMessage[],
  event: EngineEventInput,
): EngineMessage[] {
  switch (event.type) {
    case "compaction":
      return [...event.payload.messages];
    case "prune":
      for (const { index, message } of event.payload.replacements)
        messages[index] = message;
      break;
    case "turn_end":
    case "task_state":
      break;
    case "assistant_message": {
      const { discardToolCalls, ...assistant } = event.payload;
      if (discardToolCalls)
        assistant.content = assistant.content.filter(
          (part) => part.type !== "toolCall",
        );
      if (assistant.content.length) messages.push(assistant);
      break;
    }
    default:
      messages.push(event.payload);
  }
  return messages;
}
function project(events: EngineEvent[]): EngineMessage[] {
  return events.reduce(
    (messages, event) => applyEngineEvent(messages, event),
    [] as EngineMessage[],
  );
}

function checkExpectedHead(actual: string | null, expected?: string | null) {
  if (expected !== undefined && actual !== expected)
    throw new Error("会话事件头已变化，拒绝并发追加。");
}

export class MemoryAgentEventStore implements AgentEventStore {
  private readonly events = new Map<string, EngineEvent>();
  private readonly branches = new Map<
    string,
    {
      headEventId: string | null;
      seq: number;
      revoked?: boolean;
      prepared?: BranchPreparation;
      owner?: string;
    }
  >();

  private branch(threadId: string, create = false) {
    const current = this.branches.get(threadId);
    if (current?.revoked) throw new Error("会话已撤销。");
    const branch = current ?? { headEventId: null, seq: 0 };
    if (create && !current) this.branches.set(threadId, branch);
    return branch;
  }
  private history(head: string | null): EngineEvent[] {
    const events: EngineEvent[] = [];
    while (head) {
      const event = this.events.get(head);
      if (!event) throw new Error("会话事件缺失。");
      events.push(event);
      head = event.parentEventId;
    }
    return events.reverse();
  }
  async append(
    threadId: string,
    input: EngineEventInput,
    expectedHeadEventId?: string | null,
  ) {
    const [event] = await this.appendBatch(
      threadId,
      [input],
      expectedHeadEventId,
    );
    return event as EngineEvent;
  }
  async appendBatch(
    threadId: string,
    inputs: readonly EngineEventInput[],
    expectedHeadEventId?: string | null,
  ) {
    const branch = this.branch(threadId, true);
    checkExpectedHead(branch.headEventId, expectedHeadEventId);
    let head = branch.headEventId;
    const events = inputs.map((input, index) => {
      const event = {
        ...structuredClone(input),
        id: randomUUID(),
        threadId,
        seq: branch.seq + index + 1,
        parentEventId: head,
        createdAt: new Date().toISOString(),
      };
      head = event.id;
      return event;
    });
    for (const event of events) this.events.set(event.id, event);
    branch.seq += events.length;
    branch.headEventId = head;
    return structuredClone(events);
  }
  async readOriginalHistory(
    threadId: string,
    offset: number,
    limit: number,
    at?: { headEventId: string },
  ) {
    const events = this.history(this.branch(threadId).headEventId);
    if (at) {
      const index = events.findIndex(({ id }) => id === at.headEventId);
      if (index < 0) throw new Error("分支引用无效。");
      return structuredClone(
        events.slice(0, index + 1).slice(offset, offset + limit),
      );
    }
    return structuredClone(events.slice(offset, offset + limit));
  }
  async readMessages(threadId: string, at?: { headEventId: string }) {
    return project(await this.readOriginalHistory(threadId, 0, Infinity, at));
  }
  async captureReference(threadId: string) {
    return { threadId, headEventId: this.branch(threadId).headEventId };
  }
  async cloneBranch(
    reference: EngineReference,
    threadId: string,
    options?: EngineBranchOptions,
  ) {
    const source = this.branch(reference.threadId);
    const ids = new Set(this.history(source.headEventId).map(({ id }) => id));
    if (
      reference.threadId === threadId ||
      this.branches.has(threadId) ||
      (reference.headEventId && !ids.has(reference.headEventId))
    )
      throw new Error("分支引用无效。");
    if (options && "preparation" in options) {
      const ancestorIds = new Set(
        this.history(reference.headEventId).map(({ id }) => id),
      );
      if (options.boundaries.some((id) => !ancestorIds.has(id)))
        throw new Error("上下文历史边界不在所选上下文的祖先链。");
    }
    const copied = new Map<string, string>();
    let head = reference.headEventId;
    let seq = 0;
    if (options && "preparation" in options && options.rebind) {
      const rebind = options.rebind;
      const history = this.history(head);
      head = null;
      for (const event of history) copied.set(event.id, randomUUID());
      const events = history.map((event) => {
        const id = copied.get(event.id)!;
        const next = {
          ...rebind(structuredClone(event), copied),
          id,
          threadId,
          seq: ++seq,
          parentEventId: head,
          createdAt: event.createdAt,
        };
        head = id;
        return next;
      });
      for (const event of events) this.events.set(event.id, event);
    }
    this.branches.set(threadId, {
      headEventId: head,
      seq,
      ...(options && "preparation" in options
        ? { prepared: { headEventId: head } }
        : {}),
      ...(options && "child" in options
        ? { owner: source.owner ?? reference.threadId }
        : {}),
    });
    return copied;
  }
  async preparation(threadId: string) {
    const branch = this.branches.get(threadId);
    return branch?.revoked ? null : structuredClone(branch?.prepared ?? null);
  }
  async finishPreparation(
    reference: EngineReference,
    action: "discard" | "release",
  ) {
    const branch = this.branches.get(reference.threadId);
    if (
      !branch ||
      branch.revoked ||
      branch.prepared?.headEventId !== reference.headEventId ||
      (action === "discard" && branch.headEventId !== reference.headEventId)
    )
      throw new Error(invalidPreparation);
    if (action === "discard") await this.revokeThread(reference.threadId);
    else delete branch.prepared;
  }
  async revokeThread(threadId: string) {
    this.branches.set(threadId, { headEventId: null, seq: 0, revoked: true });
    for (const [id, branch] of this.branches) {
      if (branch.owner === threadId)
        this.branches.set(id, { headEventId: null, seq: 0, revoked: true });
    }
    const retained = new Set(
      [...this.branches.values()].flatMap((branch) =>
        this.history(branch.headEventId).map((event) => event.id),
      ),
    );
    for (const id of this.events.keys())
      if (!retained.has(id)) this.events.delete(id);
  }
}

type EventRow = {
  id: string;
  thread_id: string;
  seq: string;
  parent_event_id: string | null;
  event_type: EngineEventInput["type"];
  created_at: Date | string;
  payload: unknown;
};
type BranchRow = { head_event_id: string | null; status: string };
const historySql = `WITH RECURSIVE history AS (
  SELECT e.*, 0 AS depth FROM public.agent_session_events e WHERE e.instance_id=$1 AND e.id=$2
  UNION ALL SELECT e.*,h.depth+1 FROM history h JOIN public.agent_session_events e ON e.instance_id=$1 AND e.id=h.parent_event_id
) SELECT * FROM history ORDER BY depth DESC OFFSET $3 LIMIT $4`;

type ObjectReference = { slot: string; hash: string };
// 仅对实际消息内容的图片解码；工具参数中类似的 JSON 对象必须保持原样。
function imageSlots(event: EngineEventInput): Set<string> {
  const slots = new Set<string>();
  function scan(message: EngineMessage, path: string[]) {
    if (typeof message.content === "string") return;
    for (const [index, part] of message.content.entries()) {
      if (part.type === "image" && "data" in part)
        slots.add(JSON.stringify([...path, "content", String(index), "data"]));
    }
  }
  switch (event.type) {
    case "turn_end":
    case "task_state":
      break;
    case "compaction":
      for (const [index, message] of event.payload.messages.entries())
        scan(message, ["messages", String(index)]);
      break;
    case "prune":
      for (const [index, { message }] of event.payload.replacements.entries())
        scan(message, ["replacements", String(index), "message"]);
      break;
    default:
      scan(event.payload, []);
  }
  return slots;
}
// 引用路径由关系表决定，工具参数中同名 JSON 字段不能被当作引用解释。
async function transform(
  value: unknown,
  visit: (value: unknown, slot: string) => Promise<unknown>,
  path: string[] = [],
): Promise<unknown> {
  const next = await visit(value, JSON.stringify(path));
  if (next !== value) return next;
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const [index, item] of value.entries())
      items.push(await transform(item, visit, [...path, String(index)]));
    return items;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries: [string, unknown][] = [];
    for (const key of Object.keys(record).sort())
      entries.push([key, await transform(record[key], visit, [...path, key])]);
    return Object.fromEntries(entries);
  }
  return value;
}

export class PgAgentEventStore implements AgentEventStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly contentStore: ContentStorage,
    private readonly instanceId: string,
    private readonly offloadBytes: number = AGENT_GOVERNANCE_DEFAULTS.harnessContentOffloadBytes,
  ) {
    contentStore.assertIndependentLockPool(pool);
  }

  forInstance(instanceId: string): PgAgentEventStore {
    return new PgAgentEventStore(
      this.pool,
      this.contentStore,
      instanceId,
      this.offloadBytes,
    );
  }

  private async transaction<T>(
    operation: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    return this.contentStore.withSharedLock(this.instanceId, async () => {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        const result = await operation(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    });
  }
  private async checkOwner(client: pg.PoolClient, threadId: string) {
    const owner = await client.query<{ status: string }>(
      "SELECT status FROM langgraph.thread_owners WHERE instance_id=$1 AND thread_id=$2 FOR SHARE",
      [this.instanceId, threadId],
    );
    if (owner.rows[0]?.status === "revoked") throw new Error("会话已撤销。");
  }
  private async branch(client: pg.PoolClient, threadId: string, write = false) {
    await this.checkOwner(client, threadId);
    if (write) {
      await client.query(
        "INSERT INTO public.agent_session_branches(instance_id,thread_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
        [this.instanceId, threadId],
      );
    }
    const result = await client.query<BranchRow>(
      `SELECT head_event_id,status FROM public.agent_session_branches WHERE instance_id=$1 AND thread_id=$2 ${write ? "FOR UPDATE" : "FOR SHARE"}`,
      [this.instanceId, threadId],
    );
    const branch = result.rows[0];
    if (branch?.status === "revoked") throw new Error("会话已撤销。");
    return branch?.head_event_id ?? null;
  }
  async append(
    threadId: string,
    input: EngineEventInput,
    expectedHeadEventId?: string | null,
  ): Promise<EngineEvent> {
    const [event] = await this.appendBatch(
      threadId,
      [input],
      expectedHeadEventId,
    );
    return event as EngineEvent;
  }
  async appendBatch(
    threadId: string,
    inputs: readonly EngineEventInput[],
    expectedHeadEventId?: string | null,
  ): Promise<EngineEvent[]> {
    return this.contentStore.withSharedLock(this.instanceId, async () => {
      const prepared = await this.prepareInputs(inputs);
      return this.transaction(async (client) => {
        const head = await this.branch(client, threadId, true);
        checkExpectedHead(head, expectedHeadEventId);
        return this.writeInputs(client, threadId, head, prepared);
      });
    });
  }
  private async prepareInputs(inputs: readonly EngineEventInput[]) {
    const prepared: {
      input: EngineEventInput;
      refs: ObjectReference[];
      payload: unknown;
    }[] = [];
    for (const input of inputs) {
      const refs: ObjectReference[] = [];
      const images = imageSlots(input);
      const payload = await transform(input.payload, async (value, slot) => {
        const imageData = images.has(slot);
        if (
          typeof value !== "string" ||
          (!imageData &&
            Buffer.byteLength(value) <= this.offloadBytes &&
            !value.includes("\0"))
        )
          return value;
        const decoded = imageData ? Buffer.from(value, "base64") : undefined;
        const encoding =
          decoded?.toString("base64") === value ? "base64" : "utf8";
        const hash = await this.contentStore.putObject(
          this.instanceId,
          encoding === "base64" && decoded ? decoded : Buffer.from(value),
        );
        refs.push({ slot, hash });
        return {
          version: 1,
          sha256: hash,
          encoding,
        };
      });
      prepared.push({ input, refs, payload });
    }
    return prepared;
  }
  private async writeInputs(
    client: pg.PoolClient,
    threadId: string,
    parentEventId: string | null,
    prepared: Awaited<ReturnType<PgAgentEventStore["prepareInputs"]>>,
    ids?: readonly string[],
  ) {
    const events: EngineEvent[] = [];
    for (const { input, refs, payload } of prepared) {
      const id = ids?.[events.length] ?? randomUUID();
      const result = await client.query<{
        seq: string;
        created_at: Date | string;
      }>(
        `INSERT INTO public.agent_session_events(id,instance_id,thread_id,seq,parent_event_id,event_type,payload)
        VALUES ($1,$2,$3,(SELECT COALESCE(MAX(seq),0)+1 FROM public.agent_session_events WHERE instance_id=$2 AND thread_id=$3),$4,$5,$6::jsonb) RETURNING seq,created_at`,
        [
          id,
          this.instanceId,
          threadId,
          parentEventId,
          input.type,
          JSON.stringify(payload),
        ],
      );
      const row = result.rows[0];
      if (!row) throw new Error("会话事件追加失败。");
      for (const ref of refs)
        await client.query(
          "INSERT INTO public.agent_event_content_refs(instance_id,event_id,slot,object_sha256) VALUES ($1,$2,$3,decode($4,'hex'))",
          [this.instanceId, id, ref.slot, ref.hash],
        );
      await client.query(
        "UPDATE public.agent_session_branches SET head_event_id=$3,updated_at=now() WHERE instance_id=$1 AND thread_id=$2",
        [this.instanceId, threadId, id],
      );
      events.push({
        ...(JSON.parse(
          JSON.stringify(input, (_key, item) =>
            item && typeof item === "object" && !Array.isArray(item)
              ? Object.fromEntries(
                  Object.keys(item)
                    .sort()
                    .map((key) => [key, item[key]]),
                )
              : item,
          ),
        ) as EngineEventInput),
        id,
        threadId,
        parentEventId,
        seq: Number(row.seq),
        createdAt: new Date(row.created_at).toISOString(),
      });
      parentEventId = id;
    }
    return events;
  }
  private async validateAncestors(
    client: pg.PoolClient,
    head: string | null,
    ids: readonly string[],
  ) {
    if (!ids.length) return;
    const distinct = [...new Set(ids)];
    const result = await client.query(
      `WITH RECURSIVE chain AS (
        SELECT id,parent_event_id FROM public.agent_session_events WHERE instance_id=$1 AND id=$2
        UNION ALL SELECT e.id,e.parent_event_id FROM public.agent_session_events e JOIN chain c ON e.id=c.parent_event_id WHERE e.instance_id=$1
      ) SELECT 1 FROM chain WHERE id=ANY($3::uuid[])`,
      [this.instanceId, head, distinct],
    );
    if (result.rowCount !== distinct.length)
      throw new Error("分支引用无效：上下文历史边界不在所选上下文的祖先链。");
  }
  private async history(
    threadId: string,
    offset: number,
    limit: number | null,
    at?: { headEventId: string },
  ) {
    // 回放时先读定分支游标及引用，再释放事务连接；文件读取继续持有共享 GC 锁。
    return this.contentStore.withSharedLock(this.instanceId, async () => {
      const { rows, refs } = await this.transaction(async (client) => {
        const current = await this.branch(client, threadId);
        if (at) await this.validateAncestors(client, current, [at.headEventId]);
        const result = await client.query<EventRow>(historySql, [
          this.instanceId,
          at?.headEventId ?? current,
          offset,
          limit,
        ]);
        const refs = await client.query<{
          event_id: string;
          slot: string;
          hash: string;
        }>(
          "SELECT event_id,slot,encode(object_sha256,'hex') AS hash FROM public.agent_event_content_refs WHERE instance_id=$1 AND event_id=ANY($2::uuid[])",
          [this.instanceId, result.rows.map((row) => row.id)],
        );
        return { rows: result.rows, refs: refs.rows };
      });
      const bySlot = new Map(
        refs.map((ref) => [`${ref.event_id}:${ref.slot}`, ref.hash]),
      );
      const objects = await this.contentStore.getObjects(this.instanceId, [
        ...new Set(refs.map((ref) => ref.hash)),
      ]);
      return Promise.all(
        rows.map(
          async (row) =>
            ({
              id: row.id,
              threadId: row.thread_id,
              seq: Number(row.seq),
              parentEventId: row.parent_event_id,
              createdAt: new Date(row.created_at).toISOString(),
              type: row.event_type,
              payload: await transform(row.payload, async (value, slot) => {
                const hash = bySlot.get(`${row.id}:${slot}`);
                if (!hash) return value;
                const ref = value as {
                  version: number;
                  sha256: string;
                  encoding: "base64" | "utf8";
                };
                const bytes = objects.get(hash);
                if (!bytes || ref.version !== 1 || ref.sha256 !== hash)
                  throw new Error("会话内容引用无效。");
                return Buffer.from(bytes).toString(ref.encoding);
              }),
            }) as EngineEvent,
        ),
      );
    });
  }
  async readOriginalHistory(
    threadId: string,
    offset: number,
    limit: number,
    at?: { headEventId: string },
  ) {
    return this.history(
      threadId,
      offset,
      limit === Infinity ? null : limit,
      at,
    );
  }
  async readMessages(threadId: string, at?: { headEventId: string }) {
    return project(await this.history(threadId, 0, null, at));
  }
  async captureReference(threadId: string) {
    return this.transaction(async (client) => ({
      threadId,
      headEventId: await this.branch(client, threadId),
    }));
  }
  async cloneBranch(
    reference: EngineReference,
    threadId: string,
    options?: EngineBranchOptions,
  ) {
    if (reference.threadId === threadId) throw new Error("分支引用无效。");
    return this.contentStore.withSharedLock(this.instanceId, async () => {
      const preparation =
        options && "preparation" in options ? options : undefined;
      const source =
        preparation?.rebind && reference.headEventId
          ? await this.history(reference.threadId, 0, null, {
              headEventId: reference.headEventId,
            })
          : [];
      const copied = new Map<string, string>(
        source.map((event) => [event.id, randomUUID()]),
      );
      const rebind = preparation?.rebind;
      const prepared = rebind
        ? await this.prepareInputs(source.map((event) => rebind(event, copied)))
        : [];
      return this.transaction(async (client) => {
        await this.checkOwner(client, threadId);
        const head = await this.branch(client, reference.threadId);
        if (reference.headEventId)
          await this.validateAncestors(client, head, [reference.headEventId]);
        if (preparation)
          await this.validateAncestors(
            client,
            reference.headEventId,
            preparation.boundaries,
          );
        await client.query(
          `INSERT INTO public.agent_session_branches(instance_id,thread_id,head_event_id,source_thread_id,prepared,preparation_head_event_id,owner_thread_id)
         VALUES ($1,$2,$3::uuid,$4,$5,CASE WHEN $5 THEN $3::uuid ELSE NULL END,
           CASE WHEN $6 THEN COALESCE((SELECT owner_thread_id FROM public.agent_session_branches WHERE instance_id=$1 AND thread_id=$4),$4) END)`,
          [
            this.instanceId,
            threadId,
            prepared.length ? null : reference.headEventId,
            reference.threadId,
            !!preparation,
            !!options && "child" in options,
          ],
        );
        if (prepared.length) {
          const events = await this.writeInputs(
            client,
            threadId,
            null,
            prepared,
            [...copied.values()],
          );
          for (const [index, event] of events.entries()) {
            const original = source[index];
            if (!original) throw new Error("会话事件复制边界缺失。");
            copied.set(original.id, event.id);
          }
          await client.query(
            "UPDATE public.agent_session_branches SET preparation_head_event_id=head_event_id WHERE instance_id=$1 AND thread_id=$2",
            [this.instanceId, threadId],
          );
        }
        return copied;
      });
    });
  }
  async preparation(threadId: string) {
    const result = await this.pool.query<{
      preparation_head_event_id: string | null;
    }>(
      "SELECT preparation_head_event_id FROM public.agent_session_branches WHERE instance_id=$1 AND thread_id=$2 AND status='active' AND prepared",
      [this.instanceId, threadId],
    );
    const row = result.rows[0];
    return row ? { headEventId: row.preparation_head_event_id } : null;
  }
  async finishPreparation(
    reference: EngineReference,
    action: "discard" | "release",
  ) {
    await this.transaction(async (client) => {
      await this.checkOwner(client, reference.threadId);
      // The UPDATE rechecks the lease and current head under the same row lock used by append.
      const result = await client.query(
        `UPDATE public.agent_session_branches SET prepared=false,preparation_head_event_id=NULL,updated_at=now(),
          status=CASE WHEN $4 THEN 'revoked' ELSE status END, head_event_id=CASE WHEN $4 THEN NULL ELSE head_event_id END,
          source_thread_id=CASE WHEN $4 THEN NULL ELSE source_thread_id END
        WHERE instance_id=$1 AND thread_id=$2 AND status='active' AND prepared AND preparation_head_event_id IS NOT DISTINCT FROM $3::uuid
        AND (NOT $4 OR (head_event_id IS NOT DISTINCT FROM $3::uuid AND NOT EXISTS (
          SELECT 1 FROM public.chat_sessions WHERE instance_id=$1 AND thread_id=$2
        )))`,
        [
          this.instanceId,
          reference.threadId,
          reference.headEventId,
          action === "discard",
        ],
      );
      if (!result.rowCount) throw new Error(invalidPreparation);
    });
  }
  async revokeThread(threadId: string) {
    await this.transaction(async (client) => {
      await client.query(
        "INSERT INTO public.agent_session_branches(instance_id,thread_id,status) VALUES ($1,$2,'revoked') ON CONFLICT(instance_id,thread_id) DO UPDATE SET status='revoked',head_event_id=NULL,prepared=false,preparation_head_event_id=NULL,updated_at=now()",
        [this.instanceId, threadId],
      );
      await client.query(
        "UPDATE public.agent_session_branches SET status='revoked',head_event_id=NULL,updated_at=now() WHERE instance_id=$1 AND owner_thread_id=$2 AND status='active'",
        [this.instanceId, threadId],
      );
    });
  }
}
