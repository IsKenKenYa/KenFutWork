import { z } from "zod";
import type {
  PluginDefinition,
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import { createAgentTeamRepository } from "./repository.js";
import { createAgentTeamService } from "./service.js";
import type { AgentTeamScope, AgentTeamService } from "./types.js";

const createTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(4000).optional(),
    depends_on: z.array(z.uuid()).max(50).optional(),
    write_paths: z.array(z.string().trim().min(1).max(400)).max(50).optional(),
  })
  .strict();

const claimTaskSchema = z.object({ task_id: z.uuid() }).strict();

const updateTaskSchema = z
  .object({
    task_id: z.uuid(),
    status: z.enum(["pending", "completed", "failed", "blocked"]).optional(),
    description: z.string().max(4000).optional(),
    result_summary: z.string().max(4000).nullable().optional(),
    write_paths: z.array(z.string().trim().min(1).max(400)).max(50).optional(),
  })
  .strict();

const listTasksSchema = z
  .object({
    status: z
      .enum(["pending", "in_progress", "completed", "failed", "blocked"])
      .optional(),
  })
  .strict();

const sendMessageSchema = z
  .object({
    to_agent_id: z.string().trim().min(1).max(120).nullable().optional(),
    kind: z.string().trim().min(1).max(32).optional(),
    body: z.string().trim().min(1).max(8000),
  })
  .strict();

const readMessagesSchema = z
  .object({ limit: z.number().int().min(1).max(200).optional() })
  .strict();

/**
 * 工具身份一律取自可信执行作用域：instanceId 与根任务 id 来自原 Run 的 Task 句柄，
 * agentId 是同一句柄上的代理身份。模型参数里没有这些字段，不能伪造或跨树读取。
 */
function resolveBoardIdentity(context: ToolExecutionContext): {
  scope: AgentTeamScope;
  agentId: string;
} {
  const handle = context.scopeHandle;
  if (!handle) throw new Error("团队任务工具需要任务执行作用域。");
  const scope = handle.describe();
  return {
    scope: { instanceId: scope.instanceId, rootTaskId: scope.taskId },
    agentId: handle.agentId,
  };
}

export function createTeamTools(service: AgentTeamService): ToolDefinition[] {
  return [
    {
      name: "team_task_create",
      scope: "shared",
      access: "write",
      description:
        "Create a task on the shared team board for this root task tree. Record the files you intend to write in write_paths; overlapping paths with other active tasks are returned as warnings so parallel subagents do not edit the same file. Use depends_on with task ids that must be completed first.",
      parameters: z.toJSONSchema(createTaskSchema),
      zodSchema: createTaskSchema,
      async execute(raw, context) {
        const input = createTaskSchema.parse(raw);
        const { scope } = resolveBoardIdentity(context);
        return service.createTask(scope, {
          title: input.title,
          ...(input.description === undefined
            ? {}
            : { description: input.description }),
          ...(input.depends_on === undefined
            ? {}
            : { dependsOn: input.depends_on }),
          ...(input.write_paths === undefined
            ? {}
            : { writePaths: input.write_paths }),
        });
      },
    },
    {
      name: "team_task_claim",
      scope: "shared",
      access: "write",
      description:
        "Claim a pending task for the current agent. If a dependency is not completed the response lists blockedBy and the task stays unclaimed. If another agent claims first, contended is true. Claim again with the same agent id is idempotent.",
      parameters: z.toJSONSchema(claimTaskSchema),
      zodSchema: claimTaskSchema,
      async execute(raw, context) {
        const input = claimTaskSchema.parse(raw);
        const { scope, agentId } = resolveBoardIdentity(context);
        return service.claimTask(scope, input.task_id, agentId);
      },
    },
    {
      name: "team_task_update",
      scope: "shared",
      access: "write",
      description:
        "Update a claimed task: set status completed/failed/blocked/pending, record a result_summary, adjust description or write_paths. Only the owner or the main agent can update. Use team_task_claim to start working; in_progress cannot be set here.",
      parameters: z.toJSONSchema(updateTaskSchema),
      zodSchema: updateTaskSchema,
      async execute(raw, context) {
        const input = updateTaskSchema.parse(raw);
        const { scope, agentId } = resolveBoardIdentity(context);
        return service.updateTask(scope, input.task_id, agentId, {
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(input.description === undefined
            ? {}
            : { description: input.description }),
          ...(input.result_summary === undefined
            ? {}
            : { resultSummary: input.result_summary }),
          ...(input.write_paths === undefined
            ? {}
            : { writePaths: input.write_paths }),
        });
      },
    },
    {
      name: "team_task_list",
      scope: "shared",
      access: "read",
      description:
        "List the shared team board for this root task tree, including owner, readiness, unmet dependencies and whether each task is owned by the current agent.",
      parameters: z.toJSONSchema(listTasksSchema),
      zodSchema: listTasksSchema,
      async execute(raw, context) {
        const input = listTasksSchema.parse(raw);
        const { scope, agentId } = resolveBoardIdentity(context);
        const views = await service.listTasks(scope, agentId);
        return input.status
          ? views.filter((view) => view.task.status === input.status)
          : views;
      },
    },
    {
      name: "team_message_send",
      scope: "shared",
      access: "write",
      description:
        "Send a structured message to another agent in this root task tree, or broadcast to every agent by leaving to_agent_id empty. kind is a short label such as note, request or result.",
      parameters: z.toJSONSchema(sendMessageSchema),
      zodSchema: sendMessageSchema,
      async execute(raw, context) {
        const input = sendMessageSchema.parse(raw);
        const { scope, agentId } = resolveBoardIdentity(context);
        return service.sendMessage(scope, {
          fromAgentId: agentId,
          toAgentId: input.to_agent_id ?? null,
          ...(input.kind ? { kind: input.kind } : {}),
          body: input.body,
        });
      },
    },
    {
      name: "team_message_read",
      scope: "shared",
      access: "read",
      description:
        "Read messages addressed to the current agent plus broadcasts in this root task tree, oldest first. Messages between other agents are not visible.",
      parameters: z.toJSONSchema(readMessagesSchema),
      zodSchema: readMessagesSchema,
      async execute(raw, context) {
        const input = readMessagesSchema.parse(raw);
        const { scope, agentId } = resolveBoardIdentity(context);
        return service.readMessages(scope, agentId, input.limit);
      },
    },
  ];
}

/**
 * agent-teams 插件：共享任务板与代理间消息板。
 *
 * 服务实例在本插件内构造并直接交给工具消费；不新增 ctx key（§4.2 是稳定接口清单，
 * 本能力目前没有第二个消费者）。所有状态按 (instance_id, root_task_id) 隔离。
 */
export function createAgentTeamsPlugin(): PluginDefinition {
  return {
    name: "agent-teams",
    inject: ["persistence", "tools"],
    apply(ctx) {
      const service = createAgentTeamService({
        repository: createAgentTeamRepository(ctx.get("persistence")),
      });
      for (const tool of createTeamTools(service))
        ctx.effect(() => ctx.get("tools").register(tool));
    },
  };
}
