import { HumanMessage } from "@langchain/core/messages";
import type { AgentMiddleware } from "langchain";
import {
  readMailbox,
  type TaskWorkBinding,
} from "../features/task-work/model-mailbox.js";
export function createTaskWorkNotificationMiddleware(
  binding: TaskWorkBinding,
): AgentMiddleware {
  return {
    name: "TaskWorkMailbox",
    async beforeModel() {
      const message = await readMailbox(binding);
      return message ? { messages: [new HumanMessage(message)] } : {};
    },
  };
}
