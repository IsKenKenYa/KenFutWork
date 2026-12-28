import type { StreamEvent } from "@kenfutwork/shared";
import { surfaceRequest } from "@zui/host/surfaceApi.js";

/** 群聊由成员分别执行。发送回执提供成员运行 ID，结束事件从同一实例的 WebSocket 到达。 */
export function createGroupRunTracker() {
  const active = new Map<string, string>();
  const open = new Map<symbol, string>();
  const listeners = new Set<() => void>();
  const pending = new Set<Set<string>>();
  const publish = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    watch(groupId: string) {
      const pane = Symbol();
      open.set(pane, groupId);
      publish();
      return () => {
        open.delete(pane);
        publish();
      };
    },
    needsEvents: () => open.size + active.size + pending.size > 0,
    isRunning: (id: string) => [...active.values()].includes(id),
    async track<T extends { runIds: string[] } | { ok: false }>(
      groupId: string,
      request: Promise<T>,
    ) {
      // 成员可能在发送回执返回前结束，仅在请求期间记住这些终态。
      const finished = new Set<string>();
      pending.add(finished);
      try {
        const result = await request;
        if ("runIds" in result) {
          for (const id of result.runIds) {
            if (!finished.has(id)) active.set(id, groupId);
          }
        }
        return result;
      } finally {
        pending.delete(finished);
        publish();
      }
    },
    receive(event: StreamEvent) {
      if (event.type === "run.started") {
        if (![...open.values()].includes(event.conversationId)) return;
        active.set(event.runId, event.conversationId);
        publish();
      } else if (
        event.type === "run.completed" ||
        event.type === "run.canceled" ||
        event.type === "run.failed"
      ) {
        for (const finished of pending) finished.add(event.runId);
        if (active.delete(event.runId)) publish();
      }
    },
    async stop(groupId: string) {
      const current = [...active].filter(([, id]) => id === groupId);
      if (!current.length) return;
      await surfaceRequest(
        `/api/group-chats/${encodeURIComponent(groupId)}/stop`,
        { method: "POST" },
      );
      for (const [id] of current) active.delete(id);
      publish();
    },
  };
}

export const groupChatRuns = createGroupRunTracker();
