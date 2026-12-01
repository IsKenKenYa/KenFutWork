import { randomUUID } from "node:crypto";
import type {
  AgentTeamMessage,
  AgentTeamMessageInput,
  AgentTeamRepository,
  AgentTeamScope,
  AgentTeamTask,
  AgentTeamTaskCreateInput,
  AgentTeamTaskPatch,
} from "./types.js";

/**
 * 任务板的内存 Provider：接口与 Postgres Provider 完全一致，供单元测试与
 * 本地临时装配使用。认领检查与状态写入在同一同步区段完成，保留「并发只有一个
 * 调用者拿到任务」的真实语义，避免测试依赖先读后写的假实现。
 */
export function createInMemoryAgentTeamRepository(
  options: { now?: () => Date } = {},
): AgentTeamRepository {
  const tasks = new Map<string, AgentTeamTask>();
  const messages = new Map<string, AgentTeamMessage>();
  const now = options.now ?? (() => new Date());

  const taskKey = (scope: AgentTeamScope, taskId: string) =>
    `${scope.instanceId}/${scope.rootTaskId}/${taskId}`;

  /**
   * 任务行本身不带归属字段；内存实现用键里的归属前缀过滤，
   * 每次读取都从同一键复原，防止跨板串读。
   */
  function scopeKey(scope: AgentTeamScope): string {
    return `${scope.instanceId}/${scope.rootTaskId}`;
  }

  return {
    async insertTask(scope, input: AgentTeamTaskCreateInput) {
      const createdAt = now().toISOString();
      const task: AgentTeamTask = {
        id: randomUUID(),
        title: input.title,
        description: input.description ?? "",
        status: "pending",
        ownerAgentId: null,
        dependsOn: [...(input.dependsOn ?? [])],
        writePaths: [...(input.writePaths ?? [])],
        resultSummary: null,
        createdAt,
        updatedAt: createdAt,
      };
      tasks.set(taskKey(scope, task.id), task);
      return task;
    },

    async findTask(scope, taskId) {
      return tasks.get(taskKey(scope, taskId)) ?? null;
    },

    async listTasks(scope) {
      const prefix = `${scopeKey(scope)}/`;
      const matches: AgentTeamTask[] = [];
      for (const key of tasks.keys())
        if (key.startsWith(prefix)) {
          const task = tasks.get(key);
          if (task) matches.push(task);
        }
      return matches.sort((left, right) =>
        left.createdAt.localeCompare(right.createdAt),
      );
    },

    async claimTask(scope, taskId, ownerAgentId) {
      const key = taskKey(scope, taskId);
      const current = tasks.get(key);
      if (!current) return null;
      if (current.ownerAgentId !== null) return null;
      if (current.status !== "pending" && current.status !== "blocked")
        return null;
      const claimed: AgentTeamTask = {
        ...current,
        status: "in_progress",
        ownerAgentId,
        updatedAt: now().toISOString(),
      };
      tasks.set(key, claimed);
      return claimed;
    },

    async updateTask(scope, taskId, patch: AgentTeamTaskPatch, guard) {
      const key = taskKey(scope, taskId);
      const current = tasks.get(key);
      if (!current) return null;
      if (guard && current.ownerAgentId !== guard.ownerAgentId) return null;
      const updated: AgentTeamTask = {
        ...current,
        ...(patch.status === undefined
          ? {}
          : {
              status: patch.status,
              ownerAgentId:
                patch.status === "pending" ? null : current.ownerAgentId,
            }),
        ...(patch.description === undefined
          ? {}
          : { description: patch.description }),
        ...(patch.resultSummary === undefined
          ? {}
          : { resultSummary: patch.resultSummary }),
        ...(patch.writePaths === undefined
          ? {}
          : { writePaths: [...patch.writePaths] }),
        updatedAt: now().toISOString(),
      };
      tasks.set(key, updated);
      return updated;
    },

    async insertMessage(scope, input: AgentTeamMessageInput) {
      const createdAt = now().toISOString();
      const message: AgentTeamMessage = {
        id: randomUUID(),
        fromAgentId: input.fromAgentId,
        toAgentId: input.toAgentId ?? null,
        kind: input.kind ?? "note",
        body: input.body,
        createdAt,
      };
      messages.set(`${scopeKey(scope)}/${message.id}`, message);
      return message;
    },

    async listInbox(scope, agentId, limit) {
      const prefix = `${scopeKey(scope)}/`;
      const matches: AgentTeamMessage[] = [];
      for (const [key, message] of messages)
        if (
          key.startsWith(prefix) &&
          (message.toAgentId === null || message.toAgentId === agentId)
        )
          matches.push(message);
      matches.sort((left, right) =>
        left.createdAt.localeCompare(right.createdAt),
      );
      return matches.slice(Math.max(0, matches.length - limit));
    },
  };
}
