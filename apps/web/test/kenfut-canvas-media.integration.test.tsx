import "@testing-library/jest-dom/vitest";
import { createEmptyCanvasDocument } from "@kenfutwork/shared";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { KenFutCanvasHost } from "../src/components/canvas/kenfut-canvas-host";
import { useWebSocket } from "../src/hooks/use-websocket";
import { fetchMediaProcessCapabilities } from "../src/lib/server-api";
import { startGovernanceUiServer } from "./setup/governance-ui-server-client.fixture";

it.skipIf(process.env.RUN_GOVERNANCE_UI_INTEGRATION !== "1")(
  "媒体检测请求失败后重新打开剪辑可恢复检测并保留片段",
  async () => {
    const server = await startGovernanceUiServer();
    const canvasId = "canvas-recheck";
    const doc = createEmptyCanvasDocument({ id: canvasId });
    doc.nodes.push({
      id: "still",
      type: "image",
      position: { x: 0, y: 0 },
      size: { width: 260, height: 200 },
      data: {
        label: "片头",
        status: "succeeded",
        outputs: {
          image: {
            id: "out-still",
            kind: "image",
            url: "/api/canvases/canvas-recheck/nodes/still/assets/intro.png",
          },
        },
      },
    });
    function Editor() {
      const ws = useWebSocket({ documentScope: canvasId });
      return (
        <KenFutCanvasHost
          canvasId={canvasId}
          projectId="project-1"
          revision="rev-1"
          accessToken={null}
          initialContent={doc}
          remoteSnapshot={null}
          onRemoteSnapshotHandled={() => {}}
          onRevisionChanged={() => {}}
          onPrepareAssetOperation={() => {}}
          ws={ws}
        />
      );
    }
    try {
      // 真实服务的错误地址返回 404，切回正确地址时不重新挂载画布。
      vi.stubEnv(
        "NEXT_PUBLIC_SERVER_BASE_URL",
        `${server.baseUrl}/api/offline`,
      );
      render(<Editor />);
      fireEvent.click(screen.getByRole("tab", { name: "剪辑" }));
      await screen.findByText(/检测失败.*重新打开剪辑/);
      expect(screen.queryByText(/请检查 FFmpeg 和 FFprobe/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "将 片头 加入轨道" }));
      const exportButton = screen.getByRole("button", { name: "导出成片" });
      expect(exportButton).toBeDisabled();
      fireEvent.click(screen.getByRole("tab", { name: "画布" }));
      vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", server.baseUrl);
      fireEvent.click(screen.getByRole("tab", { name: "剪辑" }));
      await waitFor(() => {
        expect(screen.queryByText(/检测失败.*重新打开剪辑/)).toBeNull();
        expect(screen.queryByText("正在检测导出工具")).toBeNull();
        expect(screen.getByTestId("timeline-track-video")).toHaveTextContent(
          "片头",
        );
      });
      const probes = (await server.inspect()).requests.filter(({ path }) =>
        path.endsWith("/api/media-process/capabilities"),
      );
      expect(probes.map(({ status }) => status)).toEqual([404, 200]);
      const tools = await fetchMediaProcessCapabilities(null);
      if (tools.available) {
        await waitFor(() => expect(exportButton).toBeEnabled());
      } else {
        await screen.findByText(/请检查 FFmpeg 和 FFprobe/);
        expect(exportButton).toBeDisabled();
      }
    } finally {
      cleanup();
      vi.unstubAllEnvs();
      await server.stop();
    }
  },
  180_000,
);
