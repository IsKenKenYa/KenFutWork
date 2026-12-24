import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostWorkSurface } from "@/components/workbench/zcode/host/WorkSurface";
import {
  getWorkSurfaceView,
  openWorkEditors,
} from "@/components/workbench/zcode/host/workSurfaceState";
import { registerWorkSaveHandler } from "@/lib/workbench-host-bridge";

const host = vi.hoisted(() => ({
  surfaceJson: vi.fn(),
  surfaceFetch: vi.fn(),
}));
vi.mock("@/components/workbench/zcode/host/surfaceApi.js", () => ({
  surfaceFetch: host.surfaceFetch,
  surfaceJson: host.surfaceJson,
  getSurfaceApiBase: () => "http://127.0.0.1:3001",
}));

const STATUS = { enabled: true, registeredEditors: 2, reasons: [] };
const EDITOR = (overrides: Record<string, unknown>) => ({
  id: "gridcraft",
  title: "表格",
  category: "office",
  repo: "https://github.com/storytold/gridcraft",
  license: "MIT OR Apache-2.0",
  mount: "wasm-iframe",
  pinned: {
    version: "0.11.1",
    asset: "gridcraft-web-0.11.1.zip",
    bytes: 7571063,
    sha256: "b".repeat(64),
    url: "https://github.com/storytold/gridcraft/releases/download/v0.11.1/gridcraft-web-0.11.1.zip",
  },
  installed: false,
  ...overrides,
});
const EDITORS = (editors: unknown[], install = {}) => ({
  editors,
  dataDir: "D:/data/kenfutwork",
  install,
});

afterEach(() => {
  cleanup();
  openWorkEditors();
  officePayload = null;
  fontsPayload = null;
  host.surfaceJson.mockReset();
  host.surfaceFetch.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 办公工具区的清单；为 null 时接口返回空清单（区里显示读取中）。 */
let officePayload: unknown = null;

/** 字体区的清单；为 null 时接口返回空字体。 */
let fontsPayload: unknown = null;

/** 办公工具清单里的一项（字段与 shared 的 workOfficeToolSchema 一致）。 */
function officeTool(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: id,
    purpose: `用途 ${id}`,
    homepage: `https://example.invalid/${id}`,
    license: "Apache-2.0",
    pinned: {
      version: "1.0",
      kind: "zip",
      asset: `${id}.zip`,
      bytes: 28114690,
      installedBytes: 87320967,
      sha256: "c".repeat(64),
      url: `https://example.invalid/${id}.zip`,
      bin: "bin/tool",
    },
    installed: false,
    installedVersion: null,
    diskBytes: 0,
    preferBundled: true,
    systemAvailable: false,
    ...overrides,
  };
}

function mockData(editors: unknown[], install = {}, projects: unknown[] = []) {
  host.surfaceJson.mockImplementation(async (path: string) => {
    if (path.includes("/api/projects")) return { projects };
    if (path.includes("/office-tools"))
      return officePayload ?? { tools: [], preferences: {}, install: {} };
    if (path.includes("/host/fonts"))
      return fontsPayload ?? { dir: "D:/data/work/fonts", fonts: [] };
    return path.includes("/status") ? STATUS : EDITORS(editors, install);
  });
}

async function openInstalledEditor(projects: unknown[] = []) {
  mockData([EDITOR({ installed: true })], {}, projects);
  render(<HostWorkSurface />);
  await waitFor(() => expect(screen.getByText("打开")).toBeTruthy());
  fireEvent.click(screen.getByText("打开"));
  return screen.getByTitle("表格") as HTMLIFrameElement;
}

function postEditorMessage(
  frame: HTMLIFrameElement,
  data: Record<string, unknown>,
  origin = "http://127.0.0.1:3001",
) {
  fireEvent(
    window,
    new MessageEvent("message", {
      origin,
      source: frame.contentWindow,
      data,
    }),
  );
}

function workSaveCalls(post: ReturnType<typeof vi.spyOn>) {
  return post.mock.calls.filter(
    ([data]: [unknown, ...unknown[]]) =>
      (data as { type?: string }).type === "kenfutwork:work-save",
  );
}

function postSaveResult(
  saveId: string,
  ok: boolean,
  error?: string | null,
  path?: string | null,
  relativePath?: string,
) {
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: window.location.origin,
      source: window.parent,
      data: {
        type: "kenfutwork:work-save-result",
        saveId,
        ok,
        error,
        path,
        relativePath,
      },
    }),
  );
}

describe("HostWorkSurface 信息页", () => {
  it("锚定已落位 → 「打开」；锚定未落位 → 「下载」；未锚定 → 如实标「未锚定」无按钮", async () => {
    mockData([
      EDITOR({ installed: true }),
      EDITOR({
        id: "deckcraft",
        title: "演示",
        repo: "https://github.com/storytold/deckcraft",
        installed: false,
      }),
      EDITOR({
        id: "wordcraft",
        title: "文档",
        repo: "https://github.com/storytold/wordcraft",
        pinned: null,
      }),
    ]);
    render(<HostWorkSurface />);
    await waitFor(() => expect(screen.getByText("表格")).toBeTruthy());
    expect(screen.getByText("打开")).toBeTruthy();
    expect(screen.getByText("下载")).toBeTruthy();
    expect(screen.getByText("未锚定")).toBeTruthy();
    expect(screen.getAllByText("v0.11.1").length).toBe(2);
    expect(screen.queryByText("已就绪")).toBeNull();
  });

  it("办公工具区：状态、版本与占用、开关和安装 / 删除动作如实呈现", async () => {
    officePayload = {
      tools: [
        officeTool("qpdf", {
          installed: true,
          installedVersion: "12.4.3",
          diskBytes: 9437184,
        }),
        officeTool("pandoc"),
        officeTool("poppler", { pinned: null, systemAvailable: true }),
        officeTool("libreoffice"),
      ],
      preferences: {
        setupDone: true,
        preferBundled: {
          qpdf: true,
          pandoc: true,
          poppler: true,
          libreoffice: true,
        },
      },
      dataDir: "D:/data/work/office-tools",
      install: {
        libreoffice: {
          state: "installing",
          logTail: ["下载中"],
          receivedBytes: 10485760,
          totalBytes: 376311808,
        },
      },
    };
    host.surfaceFetch.mockImplementation(
      async (_path: string, init?: RequestInit) =>
        init?.method === "DELETE"
          ? new Response(JSON.stringify(officePayload), { status: 200 })
          : new Response("{}", { status: 200 }),
    );
    mockData([EDITOR({ installed: true })]);
    render(<HostWorkSurface />);
    await waitFor(() => expect(screen.getByText("办公工具")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("已就绪")).toBeTruthy());
    // 已安装：版本与占用
    expect(screen.getByText(/版本 12\.4\.3 · 占用 9 MB/u)).toBeTruthy();
    // 未安装：显示大概占用空间（pandoc 与 libreoffice 各一处）
    expect(screen.getAllByText(/· 占用约 83 MB$/u).length).toBe(2);
    // 当前平台没有提供下载：如实说明
    expect(screen.getByText("本平台未提供")).toBeTruthy();
    // 不再显示「已安装于本机」徽章
    expect(screen.queryByText("已安装于本机")).toBeNull();
    // 只有尚未开始安装的 pandoc 标「未安装」；libreoffice 正在进行中
    expect(screen.getAllByText("未安装").length).toBe(1);
    // 安装进行中：状态与下载进度
    expect(
      screen.getByText("安装中", { selector: "span.rounded-full" }),
    ).toBeTruthy();
    expect(screen.getByText("已下载 10 MB / 359 MB")).toBeTruthy();

    // 未安装的工具：安装；已安装的工具：内置开关与删除，没有安装按钮
    const enabledButtons = (name: string) =>
      screen
        .getAllByRole("button", { name })
        .filter((button) => !button.hasAttribute("disabled"));
    expect(enabledButtons("安装").length).toBe(1);
    expect(screen.queryByRole("switch", { name: /pandoc/u })).toBeNull();
    expect(
      screen.getByRole("switch", { name: "Agent 使用内置版本 qpdf" }),
    ).toBeTruthy();

    fireEvent.click(enabledButtons("安装")[0] as HTMLElement);
    await waitFor(() =>
      expect(host.surfaceFetch).toHaveBeenCalledWith(
        "/api/work/host/office-tools/pandoc/install",
        { method: "POST" },
      ),
    );

    fireEvent.click(
      screen.getByRole("switch", { name: "Agent 使用内置版本 qpdf" }),
    );
    await waitFor(() =>
      expect(host.surfaceFetch).toHaveBeenCalledWith(
        "/api/work/host/office-tools/preferences",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ preferBundled: { qpdf: false } }),
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(host.surfaceFetch).toHaveBeenCalledWith(
        "/api/work/host/office-tools/qpdf",
        { method: "DELETE" },
      ),
    );
  });

  it("字体区：内置字体也有删除按钮，服务端拒绝时显示可读原因", async () => {
    fontsPayload = {
      dir: "D:/data/work/fonts",
      fonts: [
        {
          fileName: "bundled-Inter-Regular.ttf",
          family: "Inter",
          format: "ttf",
          bytes: 411640,
          builtin: true,
        },
      ],
    };
    host.surfaceFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "invalid_input",
            message: "字体名不合法 请刷新字体列表",
          },
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      ),
    );
    mockData([EDITOR({ installed: true })]);
    render(<HostWorkSurface />);
    await waitFor(() => expect(screen.getByText("Inter")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(screen.getByText("字体名不合法 请刷新字体列表")).toBeTruthy(),
    );
    expect(host.surfaceFetch).toHaveBeenCalledWith(
      "/api/work/host/fonts/bundled-Inter-Regular.ttf",
      { method: "DELETE" },
    );
  });

  it("点「下载」→ POST install 且出现安装中状态行；error 态给可读原因与重试", async () => {
    mockData([EDITOR({ installed: false })]);
    host.surfaceFetch.mockResolvedValue(new Response("{}", { status: 200 }));
    render(<HostWorkSurface />);
    await waitFor(() => expect(screen.getByText("下载")).toBeTruthy());
    fireEvent.click(screen.getByText("下载"));
    await waitFor(() =>
      expect(host.surfaceFetch).toHaveBeenCalledWith(
        "/api/work/host/editors/gridcraft/install",
        { method: "POST" },
      ),
    );
    expect(screen.queryByText("打开")).toBeNull();

    // error 态：原因 + 重试
    cleanup();
    host.surfaceJson.mockImplementation(async (path: string) =>
      path.includes("/status")
        ? STATUS
        : {
            editors: [EDITOR({ installed: false })],
            dataDir: "D:/data",
            install: {
              gridcraft: {
                state: "error",
                logTail: ["安装失败：校验和不匹配"],
                error: "校验和不匹配：下载内容与锚定发布不一致，已丢弃。",
              },
            },
          },
    );
    render(<HostWorkSurface />);
    await waitFor(() =>
      expect(
        screen.getByText(/校验和不匹配：下载内容与锚定发布不一致/),
      ).toBeTruthy(),
    );
    expect(screen.getByText("重试")).toBeTruthy();
  });

  it("点「打开」→ 切到编辑器面：iframe 指向静态托管 + 顶部可返回信息页", async () => {
    mockData([EDITOR({ installed: true })]);
    render(<HostWorkSurface />);
    await waitFor(() => expect(screen.getByText("打开")).toBeTruthy());
    fireEvent.click(screen.getByText("打开"));
    expect(getWorkSurfaceView().kind).toBe("editor");
    // 顶栏是返回图标 + 注册表中的中文标题（编辑器面不再重复显示英文 id）。
    const frame = screen.getByTitle("表格") as HTMLIFrameElement;
    expect(frame.src).toBe(
      "http://127.0.0.1:3001/api/work/host/editors/gridcraft/index.html?theme=light",
    );
    fireEvent.click(screen.getByLabelText("返回编辑器列表"));
    expect(getWorkSurfaceView().kind).toBe("editors");
    await waitFor(() => expect(screen.getByText("打开")).toBeTruthy());
  });

  it("探针失败 → 可读报错；适配层 disabled → 原因透出（fail loud）", async () => {
    host.surfaceJson.mockImplementation(async (path: string) => {
      // 字体区也在信息页里请求；这里只让探针/注册表失败，错误提示保持唯一。
      if (path.includes("/fonts"))
        return { dir: "D:/data/work/fonts", fonts: [] };
      throw new Error("HTTP 404");
    });
    render(<HostWorkSurface />);
    await waitFor(() => expect(screen.getByText("HTTP 404")).toBeTruthy());

    cleanup();
    host.surfaceJson.mockImplementation(async (path: string) =>
      path.includes("/status")
        ? { enabled: false, registeredEditors: 0, reasons: ["缺什么。"] }
        : { editors: [], dataDir: "D:/data", install: {} },
    );
    render(<HostWorkSurface />);
    await waitFor(() => expect(screen.getByText("缺什么。")).toBeTruthy());
    expect(screen.getByText("未启用")).toBeTruthy();
  });
});

describe("HostWorkSurface 统一保存桥", () => {
  it("保存成功：校验 origin/source 并交付字节，同 saveId 并发与完成后重放只转发一次", async () => {
    const post = vi.spyOn(window.parent, "postMessage");
    const frame = await openInstalledEditor();
    const bytes = new TextEncoder().encode("workbook").buffer;
    const message = {
      type: "kenfutwork:editor-save",
      saveId: "save-1",
      fileName: "Book1.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      bytes,
    };

    postEditorMessage(frame, message);
    postEditorMessage(frame, message);
    await waitFor(() => expect(workSaveCalls(post)).toHaveLength(1));
    postEditorMessage(frame, message);
    postEditorMessage(frame, message, "http://evil.local");
    expect(workSaveCalls(post)).toHaveLength(1);

    const [request, targetOrigin, transfer] = workSaveCalls(post)[0] as [
      Record<string, unknown>,
      string,
      ArrayBuffer[],
    ];
    expect(request).toMatchObject({
      type: "kenfutwork:work-save",
      saveId: "save-1",
      fileName: "Book1.xlsx",
      bytes,
    });
    expect(targetOrigin).toBe(window.location.origin);
    expect(transfer).toEqual([bytes]);
    postSaveResult("save-1", true, undefined, "D:\\Desktop\\test\\Book1.xlsx");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    // 成功必须说清落到哪：以前只清错误态，用户点了保存没有任何反馈。
    await waitFor(() =>
      expect(screen.getByText(/已保存.*Book1\.xlsx/)).toBeTruthy(),
    );
  });

  it("保存失败可读：同 saveId 不重复失败，新 saveId 允许显式重试", async () => {
    const post = vi.spyOn(window.parent, "postMessage");
    const frame = await openInstalledEditor();
    const message = {
      type: "kenfutwork:editor-save",
      saveId: "save-failed",
      fileName: "Book1.xlsx",
      bytes: new ArrayBuffer(1),
    };

    postEditorMessage(frame, message);
    postSaveResult("save-failed", false, "磁盘不可写");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("磁盘不可写"),
    );
    postEditorMessage(frame, message);
    expect(workSaveCalls(post)).toHaveLength(1);

    postEditorMessage(frame, { ...message, saveId: "save-retry" });
    await waitFor(() => expect(workSaveCalls(post)).toHaveLength(2));
    postSaveResult("save-retry", true);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    // 浏览器形态拿不到落盘路径，也要给一句「已保存」，不能静默。
    await waitFor(() => expect(screen.getByText("已保存")).toBeTruthy());
  });
});

describe("HostWorkSurface 主题桥", () => {
  it("editor-ready 前不发送主题，ready 后发送当前主题", async () => {
    const post = vi.fn();
    vi.spyOn(
      HTMLIFrameElement.prototype,
      "contentWindow",
      "get",
    ).mockReturnValue({ postMessage: post } as unknown as Window);
    const frame = await openInstalledEditor();

    expect(post).not.toHaveBeenCalled();
    fireEvent.load(frame);
    expect(post).not.toHaveBeenCalled();
    postEditorMessage(frame, { type: "kenfutwork:editor-ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith(
      { type: "kenfutwork:editor-theme", theme: "light" },
      "http://127.0.0.1:3001",
    );
  });
});

const WORK_PROJECT = {
  id: "44444444-4444-4444-8444-444444444444",
  kind: "work",
  name: "书本项目",
  workDir: "D:\\work\\books",
  updatedAt: "2026-11-07T00:00:00Z",
  enabledModes: ["work"],
};

describe("Work 保存落到绑定项目目录", () => {
  // 目录绑定是模块级存储，本条必须在绑定类用例之前跑，否则拿到的是上一条的绑定。
  it("没绑定项目时维持原来的下载目录交付，不带项目字段", async () => {
    const post = vi.spyOn(window.parent, "postMessage");
    const frame = await openInstalledEditor();
    postEditorMessage(frame, {
      type: "kenfutwork:editor-save",
      saveId: "save-download",
      fileName: "Book1.xlsx",
      mimeType: "application/vnd.ms-excel",
      bytes: new ArrayBuffer(8),
    });
    const calls = workSaveCalls(post);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).not.toHaveProperty("projectId");
    postSaveResult("save-download", true, null, "C:\\Downloads\\Book1.xlsx");
    await waitFor(() =>
      expect(screen.getByText("已保存 C:\\Downloads\\Book1.xlsx")).toBeTruthy(),
    );
  });

  it("带上项目身份与项目内相对路径", async () => {
    vi.stubGlobal("crypto", {
      randomUUID: () => "55555555-5555-5555-8555-555555555555",
    });
    const post = vi.spyOn(window.parent, "postMessage");
    const frame = await openInstalledEditor([WORK_PROJECT]);
    await waitFor(() =>
      expect(
        host.surfaceJson.mock.calls.some((call) =>
          String(call[0]).includes("/api/projects?kind=work"),
        ),
      ).toBe(true),
    );
    postEditorMessage(frame, {
      type: "kenfutwork:editor-save",
      saveId: "save-project",
      fileName: "Book1.xlsx",
      mimeType: "application/vnd.ms-excel",
      bytes: new ArrayBuffer(8),
    });
    const calls = workSaveCalls(post);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toMatchObject({
      type: "kenfutwork:work-save",
      projectId: WORK_PROJECT.id,
      assetId: "55555555-5555-5555-8555-555555555555",
      relativePath: "Book1.xlsx",
    });
  });

  it("回显说清落在项目里的哪个文件", async () => {
    const post = vi.spyOn(window.parent, "postMessage");
    const frame = await openInstalledEditor([WORK_PROJECT]);
    await waitFor(() =>
      expect(
        host.surfaceJson.mock.calls.some((call) =>
          String(call[0]).includes("/api/projects?kind=work"),
        ),
      ).toBe(true),
    );
    postEditorMessage(frame, {
      type: "kenfutwork:editor-save",
      saveId: "save-note",
      fileName: "Book1.xlsx",
      mimeType: "application/vnd.ms-excel",
      bytes: new ArrayBuffer(8),
    });
    expect(workSaveCalls(post)).toHaveLength(1);
    postSaveResult("save-note", true, null, null, "Book1.xlsx");
    await waitFor(() =>
      expect(
        screen.getByText("已保存 D:\\work\\books\\Book1.xlsx"),
      ).toBeTruthy(),
    );
  });

  it("注册同页保存处理器时直接走强类型桥接，不经window.parent.postMessage", async () => {
    const post = vi.spyOn(window.parent, "postMessage");
    const handler = vi.fn(async (request) => ({
      saveId: request.saveId,
      ok: true,
      error: null,
      path: null,
      relativePath: "Book1.xlsx",
    }));
    const release = registerWorkSaveHandler(handler);
    try {
      const frame = await openInstalledEditor([WORK_PROJECT]);
      await waitFor(() =>
        expect(
          host.surfaceJson.mock.calls.some((call) =>
            String(call[0]).includes("/api/projects?kind=work"),
          ),
        ).toBe(true),
      );
      postEditorMessage(frame, {
        type: "kenfutwork:editor-save",
        saveId: "save-direct",
        fileName: "Book1.xlsx",
        mimeType: "application/vnd.ms-excel",
        bytes: new ArrayBuffer(8),
      });
      await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
      expect(workSaveCalls(post)).toHaveLength(0);
      await waitFor(() =>
        expect(
          screen.getByText("已保存 D:\\work\\books\\Book1.xlsx"),
        ).toBeTruthy(),
      );
    } finally {
      release();
    }
  });
});
