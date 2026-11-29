import type { ServerResponse } from "node:http";
import { createFirstPartyLlmClient } from "../../providers/llm/resolve.js";
import { type Hit, json, sse, stub } from "../../providers/llm/test-http.js";

const chunk = (delta: object, finish_reason: string | null = null) => ({
  id: "fixture",
  object: "chat.completion.chunk",
  choices: [{ index: 0, delta, finish_reason }],
});
export const fixtureUsage = {
  prompt_tokens: 100,
  completion_tokens: 10,
  prompt_tokens_details: { cached_tokens: 90 },
};
export async function modelFixture(
  handle: (hit: Hit, res: ServerResponse, index: number) => void,
) {
  let index = 0;
  const server = await stub((hit, res) => handle(hit, res, index++));
  const llm = createFirstPartyLlmClient({
    protocol: "openai-compatible",
    model: "fixture",
    credentials: { apiKey: "fixture", baseUrl: server.baseUrl },
  });
  return { ...server, llm };
}
export function reply(res: ServerResponse, text = "完成") {
  sse(res, [
    chunk({ content: text }),
    chunk({}, "stop"),
    { choices: [], usage: fixtureUsage },
  ]);
}
export function summary(res: ServerResponse, text = "会话摘要") {
  json(res, {
    choices: [
      { message: { role: "assistant", content: text }, finish_reason: "stop" },
    ],
    usage: fixtureUsage,
  });
}
export function calls(
  res: ServerResponse,
  tools: { id: string; name: string; args: string }[],
  reason = "tool_calls",
) {
  sse(res, [
    chunk({
      tool_calls: tools.map((tool, index) => ({
        index,
        id: tool.id,
        type: "function",
        function: { name: tool.name, arguments: tool.args },
      })),
    }),
    chunk({}, reason),
    { choices: [], usage: fixtureUsage },
  ]);
}
export function hang(res: ServerResponse) {
  sse(res, [chunk({ content: "partial" })], false);
}
