import { ToolMessage } from "@langchain/core/messages";
import { type AgentMiddleware, tool } from "langchain";
import {
  catalogue,
  searchDescription,
  searchSchema,
  type ToolActivation,
} from "../features/tool-catalog/catalogue.js";
import { promptExecutionContext } from "../kernel/prompt-execution.js";
import {
  jsonSchemaToZod,
  kernelToolToStructuredTool,
} from "./kernel-tools-bridge.js";
import type { AgentRunExtensionContext } from "./run-extension.js";
export function createToolCatalogueMiddleware(
  context: AgentRunExtensionContext,
  activation: ToolActivation,
  resolveLimit: () => Promise<number>,
): AgentMiddleware {
  const state = catalogue(context, activation, resolveLimit);
  const { refresh, available } = state;
  const discover = tool(state.discover, {
    name: "ToolSearch",
    description: searchDescription,
    schema: searchSchema,
  });
  return {
    name: "ToolCatalogue",
    tools: [discover],
    async wrapModelCall(request, handler) {
      const policy = await refresh();
      const systemPrompt = context.prompt
        ? await context.prompt.registry.compose({
            ...context.prompt.composition,
            execution: promptExecutionContext(context.execution),
            executionScope: context.execution.scopeHandle?.describe(),
            executionRole: context.execution.scopeHandle?.role,
            approvalMode: policy?.mode,
            approvalCeiling: context.execution.codeApproval?.ceiling,
            planEnabled: policy?.planEnabled,
          })
        : request.systemPrompt;
      const definitions = available().filter(
        (definition) =>
          definition.exposure !== "deferred" ||
          activation.names.has(definition.name),
      );
      // SDK preserves registered Runnable identity. Advertise fresh model schemas;
      // wrapToolCall below supplies the current receipt-bound execution implementation.
      const bound = definitions.map((definition) => ({
        name: definition.name,
        description: definition.description,
        schema: definition.zodSchema ?? jsonSchemaToZod(definition.parameters),
      }));
      // SDK todo 工具仍由共同 scaffold 提供；其它工具全部从当前注册事实组装。
      const scaffold = request.tools.filter(
        (candidate) => candidate.name === "write_todos",
      );
      return handler({
        ...request,
        systemPrompt,
        tools: [...bound, discover, ...scaffold],
      });
    },
    async wrapToolCall(request, handler) {
      await refresh();
      if (request.toolCall.name === "ToolSearch")
        return handler({ ...request, tool: discover });
      const definition = available().find(
        (candidate) => candidate.name === request.toolCall.name,
      );
      if (!definition) {
        if (request.toolCall.name === "write_todos") return handler(request);
        return new ToolMessage({
          tool_call_id: request.toolCall.id ?? "",
          status: "error",
          content: `工具未注册、已卸载或当前${state.approvalMode ?? ""}模式/角色/目录权限拒绝访问，请重新 ToolSearch。`,
        });
      }
      if (
        definition.exposure === "deferred" &&
        !activation.names.has(definition.name)
      )
        return new ToolMessage({
          tool_call_id: request.toolCall.id ?? "",
          status: "error",
          content:
            "可选工具尚未激活，请先用 ToolSearch 发现；发现不会自动批准执行。",
        });
      return handler({
        ...request,
        tool: kernelToolToStructuredTool(
          {
            ...definition,
            execute: (args, execCtx) =>
              context.registry.executeDefinition(definition, args, execCtx),
          },
          context.execution,
        ),
      });
    },
  };
}
