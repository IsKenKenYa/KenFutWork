import { describe, expect, it } from "vitest";
import {
  type CanvasCommand,
  canvasCommandSchema,
  canvasDocumentSchema,
  canvasEdgeSchema,
  canvasNodeSchema,
  createEmptyCanvasDocument,
  nodeToolDescriptorSchema,
  PORT_DATA_TYPES,
  portDataTypeSchema,
} from "../src/schema/index.js";

describe("schema contracts", () => {
  it("validates all supported PortDataType values and rejects unknown types", () => {
    for (const kind of PORT_DATA_TYPES) {
      expect(portDataTypeSchema.parse(kind)).toBe(kind);
    }
    expect(() => portDataTypeSchema.parse("unknown")).toThrow();
  });

  it("creates and validates a version 1 CanvasDocument", () => {
    const empty = createEmptyCanvasDocument({ id: "c1", title: "Demo" });
    const parsed = canvasDocumentSchema.parse(empty);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.viewport).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(parsed.nodes).toEqual([]);
    expect(parsed.edges).toEqual([]);
  });

  it("rejects invalid schemaVersion and non-positive zoom", () => {
    expect(() =>
      canvasDocumentSchema.parse({
        schemaVersion: 2,
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [],
        edges: [],
      }),
    ).toThrow();

    expect(() =>
      canvasDocumentSchema.parse({
        schemaVersion: 1,
        viewport: { x: 0, y: 0, zoom: 0 },
        nodes: [],
        edges: [],
      }),
    ).toThrow();
  });

  it("defaults edge order and kind and rejects negative order", () => {
    const edge = canvasEdgeSchema.parse({
      id: "e1",
      source: "n1",
      sourceHandle: "out",
      target: "n2",
      targetHandle: "in",
    });
    expect(edge.order).toBe(0);
    expect(edge.kind).toBe("data");

    expect(() =>
      canvasEdgeSchema.parse({
        id: "e2",
        source: "n1",
        sourceHandle: "out",
        target: "n2",
        targetHandle: "in",
        order: -1,
      }),
    ).toThrow();
  });

  it("validates CanvasNode defaults and rejects empty type", () => {
    const node = canvasNodeSchema.parse({
      id: "n1",
      type: "prompt",
      position: { x: 10, y: 20 },
    });
    expect(node.data).toEqual({});

    expect(() =>
      canvasNodeSchema.parse({
        id: "n2",
        type: "",
        position: { x: 0, y: 0 },
      }),
    ).toThrow();
  });

  it("validates every atomic CanvasCommand variant", () => {
    const commands: CanvasCommand[] = [
      {
        type: "addNode",
        node: {
          id: "n1",
          type: "prompt",
          position: { x: 0, y: 0 },
          data: {},
        },
      },
      {
        type: "updateNode",
        nodeId: "n1",
        patch: { label: "Updated", expanded: true },
      },
      {
        type: "moveNodes",
        updates: [{ nodeId: "n1", position: { x: 100, y: 120 } }],
      },
      {
        type: "resizeNode",
        nodeId: "n1",
        size: { width: 320, height: 240 },
      },
      {
        type: "deleteNodes",
        nodeIds: ["n1"],
      },
      {
        type: "connectEdge",
        edge: {
          id: "e1",
          source: "n1",
          sourceHandle: "out",
          target: "n2",
          targetHandle: "in",
          order: 0,
          kind: "data",
        },
      },
      {
        type: "disconnectEdge",
        edgeId: "e1",
      },
      {
        type: "reorderIncomingEdges",
        targetNodeId: "n2",
        orderedEdgeIds: ["e2", "e1"],
      },
      {
        type: "groupNodes",
        groupId: "g1",
        nodeIds: ["n1", "n2"],
        label: "Shot 1",
      },
      {
        type: "ungroupNodes",
        groupId: "g1",
      },
      {
        type: "arrangeNodes",
        positions: [{ nodeId: "n1", position: { x: 40, y: 80 } }],
      },
      {
        type: "setNodeOutput",
        nodeId: "n1",
        outputs: {
          text: { id: "out-1", kind: "text", text: "Hello" },
        },
        status: "succeeded",
      },
      {
        type: "selectNodeHistory",
        nodeId: "n1",
        historyId: "hist-1",
      },
    ];

    for (const cmd of commands) {
      expect(canvasCommandSchema.parse(cmd)).toEqual(cmd);
    }
  });

  it("validates NodeToolDescriptor", () => {
    const tool = nodeToolDescriptorSchema.parse({
      nodeType: "imageGen",
      name: "generate",
      description: "Generate an image",
    });
    expect(tool.parameters).toEqual({ type: "object", properties: {} });
  });
});
