import {
  type CanvasContent,
  type CanvasSaveResponse,
  createEmptyCanvasDocument,
} from "@kenfutwork/shared";
import { describe, expect, it, vi } from "vitest";
import {
  createCanvasSaveSession,
  initialCanvasFileReferences,
  serializeCanvasSaveContent,
} from "../src/lib/canvas-save-session";

const content: CanvasContent = {
  ...createEmptyCanvasDocument({ id: "canvas-1" }),
  nodes: [
    {
      id: "node-1",
      type: "image",
      position: { x: 10, y: 20 },
      data: {
        label: "图像",
        outputs: {
          image: {
            id: "img-1",
            kind: "image",
            url: "data:image/png;base64,new-image",
            mimeType: "image/png",
          },
        },
      },
    },
  ],
};

describe("createCanvasSaveSession", () => {
  it("extracts initial storageRef file references from node outputs", () => {
    const doc: CanvasContent = {
      ...createEmptyCanvasDocument({ id: "canvas-1" }),
      nodes: [
        {
          id: "n1",
          type: "image",
          position: { x: 0, y: 0 },
          data: {
            outputs: {
              image: {
                id: "a1",
                kind: "image",
                url: "https://example.test/signed",
                metadata: { storageRef: "oss://bucket/key.png" },
              },
            },
          },
        },
      ],
    };
    expect(initialCanvasFileReferences(doc)).toEqual({
      "n1:image": "oss://bucket/key.png",
    });
  });

  it("chains compare-and-swap revisions and strips transient selected field", async () => {
    const session = createCanvasSaveSession({
      revision: "revision-1",
      fileReferences: {},
    });
    const send = vi.fn(
      async (_payload: CanvasContent, revision: string | null) => ({
        ok: true as const,
        revision: revision === "revision-1" ? "revision-2" : "revision-3",
        fileReferences: {
          "node-1:image": "oss://stable-image",
        },
      }),
    );

    const firstNode = content.nodes[0];
    if (!firstNode) throw new Error("missing node");
    const withSelected: CanvasContent = {
      ...content,
      nodes: [{ ...firstNode, selected: true }],
    };

    const first = await session.save(withSelected, send);
    const second = await session.save(withSelected, send);

    expect(first.revision).toBe("revision-2");
    expect(second.revision).toBe("revision-3");
    expect(send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ schemaVersion: 1 }),
      "revision-1",
    );
    expect(send.mock.calls[0]?.[0]?.nodes[0]?.selected).toBeUndefined();
    expect(send).toHaveBeenNthCalledWith(2, expect.any(Object), "revision-2");
    expect(send.mock.calls[1]?.[0]?.nodes[0]?.data.outputs?.image?.url).toBe(
      "oss://stable-image",
    );
    expect(
      send.mock.calls[1]?.[0]?.nodes[0]?.data.outputs?.image?.metadata
        ?.storageRef,
    ).toBe("oss://stable-image");
  });

  it("preserves known outputs metadata omitted during partial save", async () => {
    const initialDoc: CanvasContent = {
      ...createEmptyCanvasDocument({ id: "canvas-1" }),
      nodes: [
        {
          id: "node-1",
          type: "image",
          position: { x: 0, y: 0 },
          data: {
            outputs: {
              image: {
                id: "existing",
                kind: "image",
                mimeType: "image/png",
                metadata: { width: 1024 },
              },
            },
          },
        },
      ],
    };
    const session = createCanvasSaveSession({
      revision: "revision-1",
      fileReferences: { "node-1:image": "oss://stable" },
      content: initialDoc,
    });
    const send = vi.fn(async (_content: CanvasContent) => ({
      ok: true as const,
      revision: "revision-2",
      fileReferences: {},
    }));
    const partialDoc: CanvasContent = {
      ...initialDoc,
      nodes: [
        {
          id: "node-1",
          type: "image",
          position: { x: 0, y: 0 },
          data: {
            outputs: {
              image: {
                id: "existing",
                kind: "image",
              },
            },
          },
        },
      ],
    };
    await session.save(partialDoc, send);
    expect(
      send.mock.calls[0]?.[0]?.nodes[0]?.data.outputs?.image,
    ).toMatchObject({
      id: "existing",
      mimeType: "image/png",
      url: "oss://stable",
      metadata: { width: 1024, storageRef: "oss://stable" },
    });
  });

  it("latches a revision conflict and does not send queued or later saves", async () => {
    const session = createCanvasSaveSession({
      revision: "revision-1",
      fileReferences: {},
    });
    const conflict = Object.assign(new Error("画布已改变请刷新"), {
      code: "canvas_revision_conflict",
    });
    const send = vi.fn(async () => {
      throw conflict;
    });
    const onConflict = vi.fn();

    const first = session.save(content, send, onConflict);
    const queued = session.save(content, send, onConflict);
    await expect(first).rejects.toBe(conflict);
    await expect(queued).rejects.toBe(conflict);
    await expect(session.save(content, send, onConflict)).rejects.toBe(
      conflict,
    );
    session.saveKeepalive(content, send);

    expect(send).toHaveBeenCalledTimes(1);
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(session.revision).toBe("revision-1");
  });

  it("keepalive sends immediately with the current revision", async () => {
    const session = createCanvasSaveSession({
      revision: "revision-1",
      fileReferences: {},
    });
    const send = vi.fn(
      async (_content: CanvasContent, revision: string | null) => ({
        ok: true as const,
        revision: revision === "revision-1" ? "revision-2" : "revision-3",
        fileReferences: {},
      }),
    );

    await session.save(content, send);
    session.saveKeepalive(content, send);
    await Promise.resolve();

    expect(send).toHaveBeenNthCalledWith(1, expect.any(Object), "revision-1");
    expect(send).toHaveBeenNthCalledWith(2, expect.any(Object), "revision-2");
    expect(
      send.mock.calls[1]?.[0]?.nodes[0]?.data.outputs?.image?.url,
    ).toContain("data:image/png");
  });

  it("keepalive racing an in-flight save uses the same compare-and-swap revision", async () => {
    const session = createCanvasSaveSession({
      revision: "revision-1",
      fileReferences: {},
    });
    const calls: Array<string | null> = [];
    let finishSave: ((result: CanvasSaveResponse) => void) | undefined;
    const inFlight = new Promise<CanvasSaveResponse>((resolve) => {
      finishSave = resolve;
    });
    const send = async (
      _content: CanvasContent,
      revision: string | null,
    ): Promise<CanvasSaveResponse> => {
      calls.push(revision);
      if (calls.length === 1) return inFlight;
      return {
        ok: true,
        revision: "revision-2",
        fileReferences: {},
      };
    };

    const regularSave = session.save(content, send);
    await Promise.resolve();
    session.saveKeepalive(content, send);
    await Promise.resolve();

    expect(calls).toEqual(["revision-1", "revision-1"]);
    if (!finishSave) throw new Error("regular save did not start");
    finishSave({
      ok: true,
      revision: "revision-2",
      fileReferences: {},
    });
    await regularSave;
  });

  it("defers new saves until remote acceptance and reads latest merged content when resumed", async () => {
    const session = createCanvasSaveSession({
      revision: "r1",
      fileReferences: {},
    });
    const release = session.beginRemoteSnapshot();
    let latest = content;
    const send = vi.fn(async () => ({
      ok: true as const,
      revision: "r3",
      fileReferences: {},
    }));
    const save = session.save(() => latest, send);
    await session.waitForIdle();
    expect(send).not.toHaveBeenCalled();
    expect(session.isIdle).toBe(true);
    expect(session.saveKeepalive(content, send)).toBe(false);
    latest = {
      ...content,
      nodes: [
        ...content.nodes,
        {
          id: "remote-node",
          type: "text",
          position: { x: 80, y: 80 },
          data: { label: "远端节点" },
        },
      ],
    };
    expect(
      session.acceptRemoteSnapshot({
        revision: "r2",
        fileReferences: {},
        content: latest,
      }),
    ).toBe(true);
    release();
    await save;
    expect(send).toHaveBeenCalledWith(
      serializeCanvasSaveContent(latest, {}),
      "r2",
    );
    expect(session.isAcceptingRemote).toBe(false);
  });

  it("drains an already submitted save without waiting on saves deferred by the remote window", async () => {
    const session = createCanvasSaveSession({
      revision: "r1",
      fileReferences: {},
    });
    let complete = (_value: CanvasSaveResponse) => {};
    const first = session.save(
      content,
      () =>
        new Promise<CanvasSaveResponse>((resolve) => {
          complete = resolve;
        }),
    );
    await Promise.resolve();
    const release = session.beginRemoteSnapshot();
    const send = vi.fn(async () => ({
      ok: true as const,
      revision: "r4",
      fileReferences: {},
    }));
    const deferred = session.save(() => content, send);
    complete({ ok: true, revision: "r2", fileReferences: {} });
    await first;
    await session.waitForIdle();
    expect(send).not.toHaveBeenCalled();
    expect(
      session.acceptRemoteSnapshot({
        revision: "r3",
        fileReferences: {},
        content,
      }),
    ).toBe(true);
    release();
    await deferred;
    expect(send).toHaveBeenCalledWith(expect.any(Object), "r3");
  });

  it("releases overlapping remote windows once and never resumes a conflicted save", async () => {
    const session = createCanvasSaveSession({
      revision: "r1",
      fileReferences: {},
    });
    const firstRelease = session.beginRemoteSnapshot();
    const finalRelease = session.beginRemoteSnapshot();
    const send = vi.fn();
    const source = vi.fn(() => content);
    const pending = session.save(source, send);
    firstRelease();
    firstRelease();
    await Promise.resolve();
    expect(session.isAcceptingRemote).toBe(true);
    expect(send).not.toHaveBeenCalled();
    session.conflict("草稿冲突");
    const rejected = expect(pending).rejects.toMatchObject({
      code: "canvas_revision_conflict",
    });
    finalRelease();
    await rejected;
    expect(source).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(
      session.acceptRemoteSnapshot({
        revision: "r2",
        fileReferences: {},
        content,
      }),
    ).toBe(false);
    expect(session.revision).toBe("r1");
  });
});
