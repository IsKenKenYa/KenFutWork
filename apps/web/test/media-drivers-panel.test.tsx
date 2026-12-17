import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ServiceProvider } from "@zui/hooks/useServices";
import { afterEach, expect, it, vi } from "vitest";
import { CodeHttpChannelClient } from "../src/components/workbench/zcode/host/httpChannelClient";
import { MediaDriversPanel } from "../src/components/workbench/zcode/host/MediaDriversPanel";
import { codeHostNotificationResponse } from "./setup/code-host-http";

let client: CodeHttpChannelClient | undefined;
afterEach(() => {
  cleanup();
  client?.dispose();
  vi.unstubAllGlobals();
});

it("媒体驱动面板列出已启用与已停用驱动，并支持预览审批后安装新驱动", async () => {
  const installBodies: unknown[] = [];
  const drivers = [
    {
      id: "apimart-gpt-image",
      installationId: "11111111-1111-4111-8111-111111111111",
      generation: 1,
      revision: 1,
      enabled: false,
      currentVersion: {
        id: "22222222-2222-4222-8222-222222222222",
        installationId: "11111111-1111-4111-8111-111111111111",
        generation: 1,
        revision: 1,
        sourceDigest: "a".repeat(64),
        compiledDigest: "b".repeat(64),
        sourceBytes: 128,
        approvedOrigins: ["https://apimart.example.test"],
        methods: ["submit", "query"],
        createdAt: "2026-12-18T00:00:00.000Z",
        manifest: {
          apiVersion: 1,
          id: "apimart-gpt-image",
          version: "1.0.0",
          name: "APIMart GPT Image",
          origins: ["https://apimart.example.test"],
          connectionFields: [
            { key: "apiKey", label: "API Key", secret: true, required: true },
          ],
          models: [
            {
              id: "gpt-image-1",
              name: "GPT Image 1",
              capability: "image",
              execution: "async",
              parameters: [],
            },
          ],
        },
      },
    },
  ];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/events"))
        return codeHostNotificationResponse(init?.signal);
      if (
        url.endsWith("/api/media-drivers") &&
        (!init?.method || init.method === "GET")
      ) {
        return Response.json({ drivers });
      }
      if (url.includes("/connections/")) {
        return Response.json({ connection: null });
      }
      if (url.endsWith("/api/media-drivers/preview")) {
        return Response.json({
          manifest: {
            apiVersion: 1,
            id: "yunwu-gpt-image",
            version: "1.0.0",
            name: "云雾 GPT Image",
            origins: ["https://yunwu.example.test"],
            connectionFields: [],
            models: [
              {
                id: "gpt-image-1",
                name: "GPT Image 1（异步）",
                capability: "image",
                execution: "async",
                parameters: [],
              },
            ],
          },
          methods: ["submit", "query"],
          sourceDigest: "c".repeat(64),
          compiledDigest: "d".repeat(64),
          sourceBytes: 256,
          maxBytes: 262144,
          validation: "format_only",
        });
      }
      if (url.endsWith("/api/media-drivers") && init?.method === "POST") {
        installBodies.push(JSON.parse(String(init.body)));
        return Response.json(
          { driver: drivers[0], replayed: false },
          { status: 201 },
        );
      }
      return Response.json({
        result: {
          revision: 1,
          providerTemplates: [],
          providerOrder: [],
          providers: [],
        },
      });
    }),
  );

  client = new CodeHttpChannelClient({ apiBase: "http://localhost:3001" });
  render(
    <ServiceProvider services={client.services}>
      <MediaDriversPanel />
    </ServiceProvider>,
  );

  expect(
    (await screen.findAllByText("APIMart GPT Image")).length,
  ).toBeGreaterThan(0);
  expect(screen.getByText("已停用")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "导入媒体驱动" }));
  fireEvent.change(screen.getByLabelText("驱动源码"), {
    target: { value: "export const manifest = {};" },
  });
  await userEvent.click(screen.getByRole("button", { name: "安全预览" }));

  expect(await screen.findByText("静态预览通过")).toBeTruthy();
  const installBtn = screen.getByRole("button", { name: "确认安装" });
  expect(installBtn).toHaveProperty("disabled", true);

  await userEvent.click(screen.getByRole("checkbox"));
  expect(installBtn).toHaveProperty("disabled", false);

  await userEvent.click(installBtn);
  await waitFor(() => expect(installBodies).toHaveLength(1));
});
