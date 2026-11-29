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
  | { type: "turn_end"; payload: { reason: string } };
export type EngineEvent = EngineEventInput & {
  id: string;
  threadId: string;
  seq: number;
  parentEventId: string | null;
  createdAt: string;
};
export type EngineReference = { threadId: string; headEventId: string | null };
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
  readMessages(threadId: string): Promise<EngineMessage[]>;
  readOriginalHistory(
    threadId: string,
    offset: number,
    limit: number,
  ): Promise<EngineEvent[]>;
  captureReference(threadId: string): Promise<EngineReference>;
  cloneBranch(reference: EngineReference, threadId: string): Promise<void>;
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
    { headEventId: string | null; seq: number; revoked?: boolean }
  >();

  private branch(threadId: string) {
    let branch = this.branches.get(threadId);
    if (!branch) {
      branch = { headEventId: null, seq: 0 };
      this.branches.set(threadId, branch);
    }
    if (branch.revoked) throw new Error("会话已撤销。");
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
    const branch = this.branch(threadId);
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
  async readOriginalHistory(threadId: string, offset: number, limit: number) {
    return structuredClone(
      this.history(this.branch(threadId).headEventId).slice(
        offset,
        offset + limit,
      ),
    );
  }
  async readMessages(threadId: string) {
    return project(await this.readOriginalHistory(threadId, 0, Infinity));
  }
  async captureReference(threadId: string) {
    return { threadId, headEventId: this.branch(threadId).headEventId };
  }
  async cloneBranch(reference: EngineReference, threadId: string) {
    const source = this.branch(reference.threadId);
    if (
      this.branches.has(threadId) ||
      (reference.headEventId &&
        !this.history(source.headEventId).some(
          (e) => e.id === reference.headEventId,
        ))
    )
      throw new Error("分支引用无效。");
    this.branches.set(threadId, { headEventId: reference.headEventId, seq: 0 });
  }
  async revokeThread(threadId: string) {
    this.branches.set(threadId, { headEventId: null, seq: 0, revoked: true });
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
      return this.transaction(async (client) => {
        let parentEventId = await this.branch(client, threadId, true);
        checkExpectedHead(parentEventId, expectedHeadEventId);
        const events: EngineEvent[] = [];
        for (const { input, refs, payload } of prepared) {
          const id = randomUUID();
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
      });
    });
  }
  private async history(
    threadId: string,
    offset: number,
    limit: number | null,
  ) {
    // 回放时先读定分支游标及引用，再释放事务连接；文件读取继续持有共享 GC 锁。
    return this.contentStore.withSharedLock(this.instanceId, async () => {
      const { rows, refs } = await this.transaction(async (client) => {
        const head = await this.branch(client, threadId);
        const result = await client.query<EventRow>(historySql, [
          this.instanceId,
          head,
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
  async readOriginalHistory(threadId: string, offset: number, limit: number) {
    return this.history(threadId, offset, limit);
  }
  async readMessages(threadId: string) {
    return project(await this.history(threadId, 0, null));
  }
  async captureReference(threadId: string) {
    return this.transaction(async (client) => ({
      threadId,
      headEventId: await this.branch(client, threadId),
    }));
  }
  async cloneBranch(reference: EngineReference, threadId: string) {
    if (reference.threadId === threadId) throw new Error("分支引用无效。");
    await this.transaction(async (client) => {
      await this.checkOwner(client, threadId);
      const head = await this.branch(client, reference.threadId);
      if (reference.headEventId) {
        const result = await client.query(
          `WITH RECURSIVE chain AS (SELECT id,parent_event_id FROM public.agent_session_events WHERE instance_id=$1 AND id=$2 UNION ALL SELECT e.id,e.parent_event_id FROM public.agent_session_events e JOIN chain c ON e.id=c.parent_event_id WHERE e.instance_id=$1) SELECT 1 FROM chain WHERE id=$3`,
          [this.instanceId, head, reference.headEventId],
        );
        if (!result.rowCount) throw new Error("分支引用无效。");
      }
      await client.query(
        "INSERT INTO public.agent_session_branches(instance_id,thread_id,head_event_id,source_thread_id) VALUES ($1,$2,$3,$4)",
        [this.instanceId, threadId, reference.headEventId, reference.threadId],
      );
    });
  }
  async revokeThread(threadId: string) {
    await this.transaction(async (client) => {
      await client.query(
        "INSERT INTO public.agent_session_branches(instance_id,thread_id,status) VALUES ($1,$2,'revoked') ON CONFLICT(instance_id,thread_id) DO UPDATE SET status='revoked',head_event_id=NULL,updated_at=now()",
        [this.instanceId, threadId],
      );
    });
  }
}
