import { randomUUID } from "node:crypto";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HostAgentGovernanceSection } from "@zui/host/AgentGovernanceSection.js";
import { setSurfaceApiBase } from "@zui/host/surfaceApi.js";
import { expect, it } from "vitest";
import { createCodeUiTestClient } from "../../server/src/features/code-ui/host-client.fixture.js";
import { startGovernanceUiServer } from "./setup/governance-ui-server-client.fixture";

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "智能体认证仅列出启用的对话模型，按供应商和模型保存，切回自带配置不传宿主模型",
  async () => {
    const server = await startGovernanceUiServer();
    const client = createCodeUiTestClient({
      baseUrl: server.baseUrl,
      origin: "http://localhost:3300",
    });
    setSurfaceApiBase(server.baseUrl);
    try {
      const installed = await client.request("/api/plugins/install", {
        builtin: "kenfutwork-local-agents",
        allowLifecycleScripts: false,
      });
      expect(installed.status).toBe(201);
      const model = { id: "vendor/chat:v2", name: "聊天", capability: "chat" };
      const create = async (name: string, enabled = true) => {
        const response = await client.request("/api/provider-instances", {
          name,
          enabled,
          protocol: "openai-compatible",
          apiKey: randomUUID(),
          baseUrl: "http://127.0.0.1:1/v1",
          ...(name === "乙" ? { headers: { "X-Client": "local" } } : {}),
          models: [
            model,
            { ...model, id: "responses", name: "响应", chatApi: "responses" },
            { ...model, id: "gemini", name: "谷歌", chatApi: "gemini" },
            { id: "hidden", name: "隐藏", capability: "chat", enabled: false },
            { id: "paint", name: "绘画", capability: "image" },
          ],
        });
        expect(response.status).toBe(201);
        return response.body.id;
      };
      await create("甲");
      const providerInstanceId = await create("乙");
      await create("停用", false);
      const user = userEvent.setup({ document });
      const view = render(<HostAgentGovernanceSection />);
      const auth = () =>
        view.findByRole(
          "combobox",
          { name: "OpenCode 认证模式" },
          { timeout: 15_000 },
        );
      const modelField = { name: "OpenCode 对话模型" };
      const save = async () => {
        await user.click(view.getByRole("button", { name: "保存" }));
        await view.findByText("已保存");
        const read = await client.request("/api/instance/settings");
        return read.body.settings.cliDriverPreferences.opencode;
      };
      (await auth()).focus();
      const qoder = { name: "Qoder 认证模式" };
      expect(view.queryByRole("combobox", qoder)).toBeNull();
      await user.keyboard("[Space][End][Enter]");
      const selector = await view.findByRole("combobox", modelField);
      await waitFor(() =>
        expect(selector.hasAttribute("disabled")).toBe(false),
      );
      selector.focus();
      await user.keyboard("[Space]");
      const selected = await view.findByRole("option", { name: "乙 / 聊天" });
      expect(
        view
          .getAllByRole("option")
          .map((row) => row.textContent)
          .sort(),
      ).toEqual(["乙 / 聊天", "甲 / 聊天"]);
      await user.click(selected);
      expect(view.getByRole("status").textContent).toBe("有未保存修改");
      expect(await save()).toEqual({
        authMode: "host-provider",
        providerInstanceId,
        model: model.id,
      });
      view.rerender(<HostAgentGovernanceSection key="reopen" />);
      await auth();
      await waitFor(() =>
        expect(view.getByRole("combobox", modelField).textContent).toContain(
          "乙 / 聊天",
        ),
      );
      (await auth()).focus();
      await user.keyboard("[Space][Home][Enter]");
      expect(view.queryByRole("combobox", modelField)).toBeNull();
      (await auth()).focus();
      await user.keyboard("[Space][End][Enter]");
      await waitFor(() =>
        expect(view.getByRole("combobox", modelField).textContent).toContain(
          "乙 / 聊天",
        ),
      );
      expect(view.queryByText("有未保存修改")).toBeNull();
      (await auth()).focus();
      await user.keyboard("[Space][Home][Enter]");
      expect(await save()).toEqual({ authMode: "native" });

      view.getByRole("combobox", { name: "Codex 认证模式" }).focus();
      await user.keyboard("[Space][End][Enter]");
      const codex = await view.findByRole("combobox", {
        name: "Codex 对话模型",
      });
      await waitFor(() => expect(codex.hasAttribute("disabled")).toBe(false));
      codex.focus();
      await user.keyboard("[Space]");
      await view.findByRole("option", { name: "甲 / 响应" });
      expect(view.getAllByRole("option")).toHaveLength(1);
      await user.keyboard("[Escape]");

      const previous = await client.request(
        "/api/instance/settings",
        {
          cliDriverPreferences: {
            qoder: {
              authMode: "host-provider",
              providerInstanceId,
              model: model.id,
            },
          },
        },
        "PATCH",
      );
      expect(previous.status).toBe(200);
      view.rerender(<HostAgentGovernanceSection key="previous" />);
      const previousAuth = await view.findByRole("combobox", qoder, {
        timeout: 15_000,
      });
      expect(
        view.queryByRole("combobox", { name: "Qoder 对话模型" }),
      ).toBeNull();
      previousAuth.focus();
      await user.keyboard("[Space][Home][Enter]");
      await save();
      const read = await client.request("/api/instance/settings");
      expect(read.body.settings.cliDriverPreferences.qoder).toEqual({
        authMode: "native",
      });
      expect(view.queryByRole("combobox", qoder)).toBeNull();
    } finally {
      cleanup();
      setSurfaceApiBase("");
      await client.close();
      await server.stop();
    }
  },
  90_000,
);
