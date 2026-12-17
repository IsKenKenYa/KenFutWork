import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  createDemoCanvasDocument,
  createDemoNodeRegistry,
  KenFutCanvasDemo,
} from "../src/demo/KenFutCanvasDemo.js";
import { useNodeInputs, useNodeOutputs } from "../src/engine/flow.js";
import { KenFutCanvas } from "../src/engine/KenFutCanvas.js";
import { createCanvasStore } from "../src/engine/store.js";

function FlowHooksProbe(props: {
  store: ReturnType<typeof createCanvasStore>;
  nodeId: string;
}) {
  const inputs = useNodeInputs(props.store, props.nodeId);
  const outputs = useNodeOutputs(props.store, props.nodeId);
  return (
    <div>
      <span data-testid="probe-input-text">
        {inputs.byHandle.prompt?.[0]?.output?.text ?? "empty"}
      </span>
      <span data-testid="probe-output-url">{outputs.image?.url ?? "none"}</span>
    </div>
  );
}

describe("KenFutCanvas UI, GroupNode, hooks & standalone demo", () => {
  it("renders KenFutCanvas with GroupNode, live hook propagation, and undo/redo keyboard shortcuts", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
        <FlowHooksProbe store={store} nodeId="image-1" />
      </div>,
    );

    expect(screen.getByTestId("kenfut-canvas-root")).toBeInTheDocument();
    expect(screen.getByTestId("kenfut-group-node")).toBeInTheDocument();
    expect(screen.getByTestId("probe-input-text")).toHaveTextContent(
      "Rainy neon alley in wide anamorphic shot",
    );

    // 推送上游 prompt 新输出与本节点输出，Hook 应实时刷新。
    act(() => {
      store.getState().dispatch({
        type: "setNodeOutput",
        nodeId: "prompt-1",
        outputs: {
          text: { id: "p-new", kind: "text", text: "Updated neon scene" },
        },
      });
    });
    expect(screen.getByTestId("probe-input-text")).toHaveTextContent(
      "Updated neon scene",
    );

    // Ctrl+Z 撤销，Ctrl+Shift+Z 重做。
    const root = screen.getByTestId("kenfut-canvas-root");
    fireEvent.keyDown(root, { key: "z", ctrlKey: true });
    expect(screen.getByTestId("probe-input-text")).toHaveTextContent(
      "Rainy neon alley in wide anamorphic shot",
    );

    fireEvent.keyDown(root, { key: "z", ctrlKey: true, shiftKey: true });
    expect(screen.getByTestId("probe-input-text")).toHaveTextContent(
      "Updated neon scene",
    );
  });

  it("renders standalone KenFutCanvasDemo and executes add node, generate, and undo/redo", async () => {
    render(<KenFutCanvasDemo />);
    expect(screen.getByTestId("kenfut-canvas-demo")).toBeInTheDocument();
    expect(screen.getByText("Nodes: 4")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /add image node/i }));
    expect(screen.getByText("Nodes: 5")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /undo/i }));
    expect(screen.getByText("Nodes: 4")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /redo/i }));
    expect(screen.getByText("Nodes: 5")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /run demo gen/i }));
    await waitFor(() => {
      expect(screen.getAllByText("succeeded").length).toBeGreaterThanOrEqual(2);
    });
  });

  it("updates controlled viewport in store when Controls zoom button is clicked", async () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });
    const initialZoom = store.getState().document.viewport.zoom;

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    const zoomInButton = screen.getByRole("button", { name: /zoom in/i });
    fireEvent.click(zoomInButton);

    await waitFor(() => {
      expect(store.getState().document.viewport.zoom).toBeGreaterThan(
        initialZoom,
      );
    });
    // 视口缩放不污染撤销历史。
    expect(store.getState().canUndo()).toBe(false);
  });
});
