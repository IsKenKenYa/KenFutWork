import {
  type CanvasContent,
  createEmptyCanvasDocument,
} from "@kenfutwork/shared";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CanvasDraftInput,
  createCanvasDraftStore,
} from "../src/lib/canvas-draft-store";
import { canvasSceneKey } from "../src/lib/canvas-scene-state";

const base: CanvasContent = {
  ...createEmptyCanvasDocument({ id: "canvas-a", title: "画布 A" }),
  nodes: [
    {
      id: "node-a",
      type: "text",
      position: { x: 10, y: 20 },
      data: { label: "镜头一", params: { text: "初始文本" } },
    },
  ],
};

function makeLocalDoc(generation: number): CanvasContent {
  return {
    ...base,
    nodes: [
      {
        id: "node-a",
        type: "text",
        position: { x: 10 + generation * 10, y: 20 },
        data: { label: `镜头 ${generation}` },
      },
      {
        id: "local-image",
        type: "image",
        position: { x: 200, y: 20 },
        data: {
          outputs: {
            image: {
              id: "local-image",
              kind: "image",
              mimeType: "image/png",
              url: "data:image/png;base64,pending-bytes",
            },
          },
        },
      },
    ],
  };
}

function draft(generation = 1): CanvasDraftInput {
  const content = makeLocalDoc(generation);
  return {
    generation,
    content,
    base: { revision: "r1", content: base },
    submitted: { revision: "r1", sceneKey: canvasSceneKey(content) },
  };
}

const documentScope = { projectId: "project-a", canvasId: "canvas-a" };
const scope = { ...documentScope, clientId: "tab-a" };

describe("canvas-draft-store", () => {
  let factory: IDBFactory;
  const stores: Array<ReturnType<typeof createCanvasDraftStore>> = [];
  const open = () => {
    const store = createCanvasDraftStore({ indexedDB: factory });
    stores.push(store);
    return store;
  };

  beforeEach(() => {
    factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
  });

  afterEach(async () => {
    await Promise.all(stores.splice(0).map((store) => store.close()));
    vi.unstubAllGlobals();
  });

  it("isolates drafts by project, canvas, and clientId", async () => {
    const store = open();
    const scopes = [
      scope,
      { ...scope, clientId: "tab-b" },
      { ...scope, projectId: "project-b" },
      { ...scope, canvasId: "canvas-b" },
      { projectId: "project:a", canvasId: "b", clientId: "tab-a" },
      { projectId: "project", canvasId: "a:b", clientId: "tab-a" },
    ];
    const saved = await Promise.all(
      scopes.map((item, index) => store.write(item, draft(index + 1))),
    );

    expect(await store.list(documentScope)).toEqual([saved[0], saved[1]]);
    for (let index = 2; index < scopes.length; index++) {
      const targetScope = scopes[index];
      if (!targetScope) continue;
      expect(await store.list(targetScope)).toEqual([saved[index]]);
    }
  });

  it("atomically keeps the newer generation across independent connections", async () => {
    const first = open();
    const second = open();
    const [newer, older] = await Promise.all([
      first.write(scope, draft(2)),
      second.write(scope, draft(1)),
    ]);

    expect(older).toBeNull();
    expect(await first.list(documentScope)).toEqual([newer]);
    expect(await second.write(scope, draft(2))).toBeNull();
    expect(await second.list(documentScope)).toEqual([newer]);
  });

  it("treats A to B to A as a new edit and does not let B's acknowledgement clear the reverted A", async () => {
    const store = open();
    const a = draft(1);
    const b = draft(2);
    await store.write(scope, a);
    const submittedB = await store.write(scope, b);
    const revertedA = await store.write(scope, {
      ...a,
      generation: 3,
      submitted: b.submitted,
    });
    if (!submittedB || !revertedA) throw new Error("draft was not persisted");

    expect(revertedA.content).toEqual(a.content);
    expect(await store.acknowledge(scope, submittedB.token)).toBe(false);
    expect(await store.write(scope, b)).toBeNull();
    expect(await store.list(documentScope)).toEqual([revertedA]);
    expect(await store.acknowledge(scope, revertedA.token)).toBe(true);
    expect(await store.list(documentScope)).toEqual([]);
  });

  it("persists stable storageRef references across draft snapshots", async () => {
    const store = open();
    const contentWithRefs: CanvasContent = {
      ...base,
      nodes: [
        {
          id: "stored",
          type: "image",
          position: { x: 0, y: 0 },
          data: {
            outputs: {
              image: {
                id: "stored",
                kind: "image",
                mimeType: "image/png",
                url: "https://example.test/signed?sig=temp",
                metadata: { storageRef: "oss://stable-image" },
              },
            },
          },
        },
        {
          id: "pending",
          type: "image",
          position: { x: 20, y: 0 },
          data: {
            outputs: {
              image: {
                id: "pending",
                kind: "image",
                mimeType: "image/png",
                url: "data:image/png;base64,pending-bytes",
              },
            },
          },
        },
      ],
    };
    const saved = await store.write(scope, {
      ...draft(),
      content: contentWithRefs,
      base: { revision: "r1", content: contentWithRefs },
    });

    expect(saved?.content.nodes[0]?.data.outputs?.image?.url).toBe(
      "oss://stable-image",
    );
    expect(saved?.base.content.nodes[0]?.data.outputs?.image?.url).toBe(
      "oss://stable-image",
    );
    expect(saved?.content.nodes[1]?.data.outputs?.image?.url).toBe(
      "data:image/png;base64,pending-bytes",
    );
    expect(JSON.stringify(await store.list(documentScope))).not.toContain(
      "sig=temp",
    );
  });

  it("a stale or foreign acknowledgement cannot remove newer edits or another client's draft", async () => {
    const first = open();
    const second = open();
    const older = await first.write(scope, draft(1));
    const otherScope = { ...scope, clientId: "tab-b" };
    const other = await second.write(otherScope, draft(1));
    const newer = await second.write(scope, draft(2));
    if (!older || !newer || !other) throw new Error("draft was not persisted");

    expect(await first.acknowledge(scope, older.token)).toBe(false);
    expect(await first.acknowledge(scope, other.token)).toBe(false);
    expect(await first.acknowledge(otherScope, newer.token)).toBe(false);
    expect(await first.list(documentScope)).toEqual([newer, other]);
  });

  it("clears only the matching draft and prevents a late old write from reviving it after reopening", async () => {
    const first = open();
    const saved = await first.write(scope, draft(2));
    if (!saved) throw new Error("draft was not persisted");
    expect(await first.acknowledge(scope, saved.token)).toBe(true);
    expect(await first.acknowledge(scope, saved.token)).toBe(false);
    expect(await first.list(documentScope)).toEqual([]);
    await first.close();

    const reopened = open();
    expect(await reopened.write(scope, draft(1))).toBeNull();
    expect(await reopened.write(scope, draft(2))).toBeNull();
    expect(await reopened.list(documentScope)).toEqual([]);
    const newer = await reopened.write(scope, draft(3));
    expect(newer?.token).not.toBe(saved.token);
    expect(await reopened.acknowledge(scope, saved.token)).toBe(false);
    expect(await reopened.list(documentScope)).toEqual([newer]);
  });

  it("keeps an intentional empty scene as a recoverable draft", async () => {
    const store = open();
    const empty = createEmptyCanvasDocument({ id: "canvas-a" });
    const input = {
      ...draft(),
      content: empty,
    };
    const saved = await store.write(scope, input);
    await store.close();

    expect(await open().list(documentScope)).toEqual([saved]);
    expect(saved?.content).toEqual(empty);
  });

  it("reports unavailable storage instead of treating an unsaved scene as durable", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const store = createCanvasDraftStore({
      databaseName: "unavailable-drafts",
    });

    await expect(store.write(scope, draft())).rejects.toThrow();
    await expect(store.list(documentScope)).rejects.toThrow();
    await store.close();
  });

  it("reports IndexedDB opening failures and leaves existing records recoverable", async () => {
    const first = open();
    const saved = await first.write(scope, draft(1));
    await first.close();
    const failure = new DOMException("storage denied", "SecurityError");
    const openRequest = vi
      .spyOn(indexedDB, "open")
      .mockImplementationOnce(() => {
        throw failure;
      });
    const failed = open();
    await expect(failed.write(scope, draft(2))).rejects.toBe(failure);
    await failed.close();
    openRequest.mockRestore();

    expect(await open().list(documentScope)).toEqual([saved]);
  });

  it("does not replace the previous recoverable draft when a new snapshot cannot be cloned", async () => {
    const store = open();
    const saved = await store.write(scope, draft(1));
    const invalid: CanvasContent = {
      ...base,
      nodes: [
        {
          id: "bad-node",
          type: "text",
          position: { x: 0, y: 0 },
          data: {
            params: { uncloneable: () => "not persistable" },
          },
        },
      ],
    };

    await expect(
      store.write(scope, { ...draft(2), content: invalid }),
    ).rejects.toMatchObject({ name: "DataCloneError" });
    expect(await store.list(documentScope)).toEqual([saved]);
  });
});
