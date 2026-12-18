import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { MediaDriversPanel } from "../src/components/workbench/zcode/host/MediaDriversPanel";
import { setSurfaceApiBase } from "../src/components/workbench/zcode/host/surfaceApi";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("列出已安装与已停用驱动，并支持预览、域名授权与安装新驱动", async () => {
  const installedCalls: unknown[] = [];
  const drivers = [
    {
      id: "custom-gpt-image",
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
        sourceBytes: 120,
        manifest: {
          apiVersion: 1,
          id: "custom-gpt-image",
          version: "1.0.0",
          name: "中转 GPT Image",
          origins: ["https://relay.example.test"],
          connectionFields: [],
          models: [
            { id: "gpt-image-1", name: "GPT Image 1", capability: "image" },
          ],
        },
        methods: ["generateImage"],
        approvedOrigins: ["https://relay.example.test"],
        createdAt: "2026-12-18T00:00:00.000Z",
      },
    },
  ];

  setSurfaceApiBase("http://localhost:3001");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, options) => {
      const url = String(input);
      if (
        url.endsWith("/api/media-drivers") &&
        (!options?.method || options.method === "GET")
      ) {
        return Response.json({ drivers });
      }
      if (url.endsWith("/api/media-drivers/preview")) {
        return Response.json({
          manifest: {
            apiVersion: 1,
            id: "relay-kling",
            version: "1.0.0",
            name: "中转 Kling",
            origins: ["https://video.example.test"],
            connectionFields: [],
            models: [{ id: "kling-v2", name: "Kling V2", capability: "video" }],
          },
          methods: ["generateVideo"],
          sourceDigest: "c".repeat(64),
          compiledDigest: "d".repeat(64),
          sourceBytes: 90,
          maxBytes: 65536,
          validation: "format_only",
        });
      }
      if (url.endsWith("/api/media-drivers") && options?.method === "POST") {
        const body = JSON.parse(String(options.body));
        installedCalls.push(body);
        return Response.json(
          { driver: drivers[0], replayed: false },
          { status: 201 },
        );
      }
      return Response.json({}, { status: 404 });
    }),
  );

  render(<MediaDriversPanel providers={[]} />);

  // 已停用驱动也会完整显示。
  expect(await screen.findByText("中转 GPT Image")).toBeTruthy();
  expect(screen.getByText("已停用")).toBeTruthy();

  // 打开安装弹窗 → 预览 → 勾选域名授权 → 确认安装。
  await userEvent.click(screen.getByRole("button", { name: "安装驱动" }));
  fireEvent.change(screen.getByLabelText("驱动源码"), {
    target: { value: "export const manifest = {};" },
  });
  await userEvent.click(screen.getByRole("button", { name: "校验并预览" }));
  await screen.findByText("中转 Kling");

  const confirmBtn = screen.getByRole("button", { name: "确认安装" });
  expect(confirmBtn).toHaveProperty("disabled", true);
  await userEvent.click(screen.getByRole("checkbox"));
  expect(confirmBtn).toHaveProperty("disabled", false);
  await userEvent.click(confirmBtn);

  await waitFor(() => expect(installedCalls).toHaveLength(1));
  expect(installedCalls[0]).toMatchObject({
    approvedOrigins: ["https://video.example.test"],
    sourceDigest: "c".repeat(64),
  });
});
