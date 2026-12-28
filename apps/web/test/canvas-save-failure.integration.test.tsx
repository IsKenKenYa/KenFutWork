import "@testing-library/jest-dom/vitest";
import type { CanvasStoreApi } from "@kenfut/canvas";
import { canvasCreateResponseSchema } from "@kenfutwork/shared";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, vi } from "vitest";
import { KenFutCanvasHost } from "../src/components/canvas/kenfut-canvas-host";
import { useWebSocket } from "../src/hooks/use-websocket";
import { createProject, fetchCanvas, saveCanvas } from "../src/lib/server-api";
import { startGovernanceUiServer } from "./setup/governance-ui-server-client.fixture";

it.skipIf(process.env.RUN_GOVERNANCE_UI_INTEGRATION !== "1")(
  "画布自动保存失败后继续编辑并重试，版本冲突时保留远端内容",
  async () => {
    const server = await startGovernanceUiServer();
    try {
      vi.stubGlobal("indexedDB", new IDBFactory());
      vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", server.baseUrl);
      const { project } = await createProject(null, { name: "保存测试" });
      const created = await fetch(
        `${server.baseUrl}/api/projects/${project.id}/canvases`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "编辑画布" }),
        },
      );
      const { canvas } = canvasCreateResponseSchema.parse(await created.json());
      let store: CanvasStoreApi | null = null;
      function Editor() {
        const ws = useWebSocket({ documentScope: canvas.id });
        return (
          <KenFutCanvasHost
            canvasId={canvas.id}
            projectId={project.id}
            revision={canvas.revision}
            initialContent={canvas.content}
            remoteSnapshot={null}
            accessToken={null}
            onRemoteSnapshotHandled={() => {}}
            onRevisionChanged={() => {}}
            onPrepareAssetOperation={() => {}}
            onStoreReady={(value) => {
              store = value;
            }}
            ws={ws}
          />
        );
      }
      render(<Editor />);
      const addText = (id: string) => {
        act(() => {
          if (!store) throw new Error("画布未打开");
          store.getState().dispatch({
            type: "addNode",
            node: {
              id,
              type: "text",
              position: { x: 0, y: 0 },
              data: { label: id },
            },
          });
        });
      };
      vi.stubEnv(
        "NEXT_PUBLIC_SERVER_BASE_URL",
        `${server.baseUrl}/api/offline`,
      );
      addText("first");
      const retry = await screen.findByRole(
        "button",
        { name: "重新保存" },
        { timeout: 5000 },
      );
      expect(screen.getByRole("alert")).toHaveTextContent("画布保存失败");
      vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", server.baseUrl);
      addText("second");
      fireEvent.click(retry);
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      const { canvas: saved } = await fetchCanvas(null, canvas.id);
      expect(saved.content.nodes.map((node) => node.id)).toEqual([
        "first",
        "second",
      ]);
      await saveCanvas(
        null,
        canvas.id,
        { ...saved.content, title: "另一个窗口" },
        saved.revision,
      );
      addText("third");
      fireEvent.keyDown(window, { key: "s", ctrlKey: true });
      await screen.findByText(/画布版本冲突/);
      expect(screen.queryByRole("button", { name: "重新保存" })).toBeNull();
      expect((await fetchCanvas(null, canvas.id)).canvas.content.title).toBe(
        "另一个窗口",
      );
    } finally {
      cleanup();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await server.stop();
    }
  },
  180_000,
);
