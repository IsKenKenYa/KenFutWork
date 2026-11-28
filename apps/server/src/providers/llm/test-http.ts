import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach } from "vitest";
import type {
  LlmClient,
  LlmContentPart,
  LlmRequest,
  LlmStreamEvent,
} from "./types.js";

export const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=";
export const pdf = "JVBERi0xLjQKJSVFT0Y=";
export const toolMedia: LlmContentPart[] = [
  { type: "text", text: "Screenshot and PDF" },
  { type: "image", mimeType: "image/png", data: png },
  { type: "document", mimeType: "application/pdf", data: pdf },
];

export interface Hit {
  url: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
export async function stub(handle: (hit: Hit, res: ServerResponse) => void) {
  const hits: Hit[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const hit = {
      url: req.url ?? "",
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    };
    hits.push(hit);
    handle(hit, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
  };
}
export function sse(res: ServerResponse, events: object[], end = true) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) {
    if ("type" in event) res.write(`event: ${event.type}\n`);
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  if (end) res.end();
}
export function json(res: ServerResponse, body: object, status = 200) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
export async function collect(client: LlmClient, request: LlmRequest) {
  const events: LlmStreamEvent[] = [];
  for await (const event of client.stream(request)) events.push(event);
  const done = events.at(-1);
  if (done?.type !== "done") throw new Error("Missing done event");
  return { events, done };
}
export const request: LlmRequest = {
  systemPrompt: "stable",
  dynamicSystemContext: "dynamic",
  messages: [{ role: "user", content: "ping" }],
  cacheKey: "thread-1",
  tools: [
    { name: "search", description: "Search", parameters: { type: "object" } },
  ],
};
