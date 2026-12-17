import { createCanvasStore, KenFutCanvas } from "@kenfut/canvas/engine";
import { createNodeRegistry } from "@kenfut/canvas/registry";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PREVIS3D_NODE_TYPE,
  Previs3DNodeCard,
  readSceneFromNode,
  registerPrevis3DNode,
} from "../src/node/index.js";
import { createDefaultPrevis3DScene } from "../src/schema/index.js";

describe("Previs3DNodeCard UI", () => {
  it("renders collapsed state, expands to interactive viewport, updates camera/sun, and exports storyboard", async () => {
    const registry = createNodeRegistry();
    registerPrevis3DNode(registry);

    const store = createCanvasStore({
      registry,
      initialDocument: {
        schemaVersion: 1,
        id: "previs-doc",
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          {
            id: "previs-ui-1",
            type: PREVIS3D_NODE_TYPE,
            position: { x: 40, y: 40 },
            size: { width: 320, height: 240 },
            data: {
              label: "Scene 1 Previs",
              expanded: false,
              params: {
                scene: createDefaultPrevis3DScene(),
              },
            },
          },
        ],
        edges: [],
      },
    });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          nodeTypes={{ previs3d: Previs3DNodeCard }}
          onlyRenderVisibleElements={false}
        />
      </div>,
    );

    expect(screen.getByTestId("previs3d-node-previs-ui-1")).toBeInTheDocument();
    expect(
      screen.getByTestId("previs3d-camera-badge-previs-ui-1"),
    ).toHaveTextContent("2 机位");
    expect(
      screen.getByTestId("previs3d-collapsed-preview-previs-ui-1"),
    ).toBeInTheDocument();

    // Expand node via click
    fireEvent.click(screen.getByTestId("previs3d-expand-toggle-previs-ui-1"));
    expect(
      screen.getByTestId("previs3d-expanded-panel-previs-ui-1"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("previs3d-viewport-fallback"),
    ).toBeInTheDocument();

    // Switch camera
    fireEvent.click(screen.getByTestId("previs3d-cam-cam-ms"));
    const afterCam = readSceneFromNode(
      store.getState().document.nodes.find((n) => n.id === "previs-ui-1"),
    );
    expect(afterCam.activeCameraId).toBe("cam-ms");

    // Adjust sun time slider to night
    const slider = screen.getByTestId("previs3d-sun-slider-previs-ui-1");
    fireEvent.change(slider, { target: { value: "23" } });
    expect(
      screen.getByTestId("previs3d-sun-phase-previs-ui-1"),
    ).toHaveTextContent("night");

    // Export storyboard to canvas
    fireEvent.click(screen.getByTestId("previs3d-export-canvas-previs-ui-1"));
    await waitFor(() => {
      expect(store.getState().document.nodes.length).toBe(4);
    });
    const finalDoc = store.getState().document;
    expect(finalDoc.edges.length).toBe(3);
    expect(
      screen.getByTestId("previs3d-export-status-previs-ui-1"),
    ).toHaveTextContent("2 镜 + EDL");
  });
});
