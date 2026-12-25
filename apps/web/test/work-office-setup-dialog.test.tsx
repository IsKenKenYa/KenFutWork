import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkOfficeSetupDialog } from "@/components/workbench/work-office-setup-dialog";

/**
 * 安装 Work 插件后的首启弹窗：office 引擎的选择（内置 LibreOffice、使用已安装的
 * LibreOffice、内置 Office 编辑器）与要安装的内置工具，先写偏好、再逐个发起安装；
 * 只问一次。请求走真实的 serverFetch，只替换 fetch。
 */

const calls: Array<{ url: string; method: string; body?: string }> = [];
let current: Record<string, unknown> = {};
let editorsCurrent: Record<string, unknown> = {};
let editorsUnavailable = false;

function tool(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title:
      id === "qpdf"
        ? "qpdf"
        : id === "pandoc"
          ? "Pandoc"
          : id === "poppler"
            ? "Poppler"
            : "LibreOffice",
    purpose: "用途",
    homepage: `https://example.invalid/${id}`,
    license: "Apache-2.0",
    pinned: {
      version: "1.0",
      kind: "zip",
      asset: `${id}.zip`,
      bytes: id === "libreoffice" ? 376311808 : 28114690,
      installedBytes: id === "libreoffice" ? 943718400 : 87320967,
      sha256: "a".repeat(64),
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

function editor(id: string, title: string) {
  const bytes =
    id === "wordcraft" ? 17532588 : id === "gridcraft" ? 7974995 : 11086170;
  return {
    id,
    title,
    category: "office",
    repo: `https://github.com/storytold/${id}`,
    license: "MIT OR Apache-2.0",
    mount: "wasm-iframe",
    pinned: {
      version: "0.11.0",
      asset: `${id}-web-0.11.0.zip`,
      bytes,
      sha256: "b".repeat(64),
      url: `https://example.invalid/${id}.zip`,
    },
    version: null,
    installed: false,
  };
}

function payload(
  options: {
    setupDone?: boolean;
    tools?: unknown[];
    install?: Record<string, unknown>;
  } = {},
) {
  return {
    tools: options.tools ?? [
      tool("qpdf"),
      tool("pandoc"),
      tool("poppler"),
      tool("libreoffice", { systemAvailable: true }),
    ],
    preferences: {
      setupDone: options.setupDone ?? false,
      officeEngine: null,
      preferBundled: {
        qpdf: true,
        pandoc: true,
        poppler: true,
        libreoffice: true,
      },
    },
    dataDir: "D:/data/work/office-tools",
    install: options.install ?? {},
  };
}

function editorsPayload(
  options: { editors?: unknown[]; install?: Record<string, unknown> } = {},
) {
  return {
    editors: options.editors ?? [
      editor("gridcraft", "表格"),
      editor("wordcraft", "文档"),
      editor("deckcraft", "演示"),
    ],
    dataDir: "D:/data/kenfutwork",
    install: options.install ?? {},
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  calls.length = 0;
  editorsUnavailable = false;
  current = payload();
  editorsCurrent = editorsPayload();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        ...(init?.body ? { body: String(init.body) } : {}),
      });
      if (method === "GET") {
        if (url.includes("/api/work/host/editors"))
          return editorsUnavailable ? json({}, 500) : json(editorsCurrent);
        return json(current);
      }
      if (method === "PATCH") {
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const preferences = current.preferences as Record<string, unknown>;
        current = {
          ...current,
          preferences: {
            ...preferences,
            ...patch,
            preferBundled: {
              ...(preferences.preferBundled as object),
              ...((patch.preferBundled as object) ?? {}),
            },
          },
        };
        return json(current.preferences);
      }
      const editorId = /editors\/([^/]+)\/install/u.exec(url)?.[1];
      if (editorId !== undefined) {
        editorsCurrent = {
          ...editorsCurrent,
          install: {
            ...(editorsCurrent.install as object),
            [editorId]: { state: "installing", logTail: ["下载中"] },
          },
        };
        return json({ state: "installing", logTail: ["下载中"] });
      }
      const toolId = /office-tools\/([^/]+)\/install/u.exec(url)?.[1] ?? "";
      current = {
        ...current,
        install: {
          ...(current.install as object),
          [toolId]: {
            state: "installing",
            logTail: ["下载中"],
            receivedBytes: 1048576,
            totalBytes: toolId === "libreoffice" ? 376311808 : 28114690,
          },
        },
      };
      return json({ state: "installing", logTail: ["下载中"] });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const posts = () => calls.filter((call) => call.method === "POST");
const patches = () => calls.filter((call) => call.method === "PATCH");
const installedIds = () =>
  posts().flatMap((call) => {
    const id = /office-tools\/([^/]+)\/install/u.exec(call.url)?.[1];
    return id === undefined ? [] : [id];
  });
const installedEditorIds = () =>
  posts().flatMap((call) => {
    const id = /editors\/([^/]+)\/install/u.exec(call.url)?.[1];
    return id === undefined ? [] : [id];
  });
const postOrder = () =>
  posts().map((call) => {
    const editorId = /editors\/([^/]+)\/install/u.exec(call.url)?.[1];
    if (editorId !== undefined) return `editor:${editorId}`;
    return `tool:${/office-tools\/([^/]+)\/install/u.exec(call.url)?.[1]}`;
  });

async function openDialog() {
  render(<WorkOfficeSetupDialog enabled />);
  const dialog = (
    await screen.findByText("选择 office 引擎")
  ).closest<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error("弹窗未渲染");
  return dialog;
}

describe("WorkOfficeSetupDialog", () => {
  it("首次进入弹出：默认内置引擎并勾选三个工具；「安装所选」先写偏好再逐个发起安装并显示进度", async () => {
    const dialog = await openDialog();
    const radio = (name: RegExp) =>
      within(dialog).getByRole("radio", { name }) as HTMLInputElement;
    const check = (name: RegExp) =>
      within(dialog).getByRole("checkbox", { name });
    expect(radio(/内置 LibreOffice/u).checked).toBe(true);
    expect(radio(/使用已安装的 LibreOffice/u).checked).toBe(false);
    expect(radio(/内置 Office 编辑器/u).checked).toBe(false);
    for (const name of ["qpdf", "Pandoc", "Poppler"])
      expect(check(new RegExp(name, "u")).getAttribute("aria-checked")).toBe(
        "true",
      );
    expect(within(dialog).getByText("下载 359 MB")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "安装所选" }));
    await screen.findByText("安装办公工具");
    expect(patches()).toHaveLength(1);
    expect(JSON.parse(patches()[0]?.body ?? "{}")).toEqual({
      setupDone: true,
      officeEngine: "bundled-libreoffice",
      preferBundled: { libreoffice: true },
    });
    expect(patches()[0]?.url).toMatch(
      /\/api\/work\/host\/office-tools\/preferences$/u,
    );
    expect(installedIds()).toEqual([
      "libreoffice",
      "qpdf",
      "pandoc",
      "poppler",
    ]);
    // 进度：已下载 / 总量
    expect(screen.getAllByText("已下载 1 MB / 27 MB").length).toBe(3);
    expect(screen.getByText("已下载 1 MB / 359 MB")).toBeTruthy();
  });

  it("选「使用已安装的 LibreOffice」：偏好记为不用内置副本，也不发起 LibreOffice 的安装", async () => {
    const dialog = await openDialog();
    fireEvent.click(
      within(dialog).getByRole("radio", {
        name: /使用已安装的 LibreOffice/u,
      }),
    );
    // 取消勾选 Poppler
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Poppler/u }));
    fireEvent.click(within(dialog).getByRole("button", { name: "安装所选" }));
    await screen.findByText("安装办公工具");
    expect(JSON.parse(patches()[0]?.body ?? "{}")).toEqual({
      setupDone: true,
      officeEngine: "system-libreoffice",
      preferBundled: { libreoffice: false },
    });
    expect(installedIds()).toEqual(["qpdf", "pandoc"]);
  });

  it("「暂不设置」只记录已完成选择：不发起安装，弹窗关闭", async () => {
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "暂不设置" }));
    await waitFor(() =>
      expect(screen.queryByText("选择 office 引擎")).toBeNull(),
    );
    expect(JSON.parse(patches()[0]?.body ?? "{}")).toEqual({
      setupDone: true,
    });
    expect(posts()).toHaveLength(0);
  });

  it("已完成选择或 Work 未启用时不弹窗", async () => {
    current = payload({ setupDone: true });
    const first = render(<WorkOfficeSetupDialog enabled />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.queryByText("选择 office 引擎")).toBeNull();
    first.unmount();

    calls.length = 0;
    render(<WorkOfficeSetupDialog enabled={false} />);
    expect(screen.queryByText("选择 office 引擎")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("服务端没有给出合规清单时不弹窗，也不抛错", async () => {
    let requests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        requests += 1;
        return json({});
      }),
    );
    render(<WorkOfficeSetupDialog enabled />);
    await waitFor(() => expect(requests).toBe(2));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("本平台没有 LibreOffice 下载时：内置选项不可选，默认使用已安装的", async () => {
    current = payload({
      tools: [
        tool("qpdf"),
        tool("pandoc"),
        tool("poppler"),
        tool("libreoffice", { pinned: null, systemAvailable: false }),
      ],
    });
    const dialog = await openDialog();
    expect(
      (
        within(dialog).getByRole("radio", {
          name: /内置 LibreOffice/u,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        within(dialog).getByRole("radio", {
          name: /使用已安装的 LibreOffice/u,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(within(dialog).getByText("本平台未提供")).toBeTruthy();
    expect(within(dialog).getByText("未检测到")).toBeTruthy();
  });

  it("已经装好的工具显示已就绪，不再重复发起安装", async () => {
    current = payload({
      tools: [
        tool("qpdf", {
          installed: true,
          installedVersion: "12.4.3",
          diskBytes: 8912896,
        }),
        tool("pandoc"),
        tool("poppler"),
        tool("libreoffice", {
          installed: true,
          installedVersion: "26.8.3",
          diskBytes: 905969664,
        }),
      ],
    });
    const dialog = await openDialog();
    expect(
      (
        within(dialog).getByRole("checkbox", {
          name: /qpdf/u,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    expect(within(dialog).getAllByText("已就绪").length).toBe(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "安装所选" }));
    await screen.findByText("安装办公工具");
    expect(installedIds()).toEqual(["pandoc", "poppler"]);
  });

  it("内置 Office 编辑器：选中后出现三个编辑器，先写引擎偏好再安装选中的编辑器与工具", async () => {
    const dialog = await openDialog();
    expect(
      within(dialog).getByText("文档 表格 演示 · 下载 35 MB"),
    ).toBeTruthy();
    // 默认引擎下不列编辑器
    expect(
      within(dialog).queryByRole("checkbox", { name: /演示/u }),
    ).toBeNull();

    fireEvent.click(
      within(dialog).getByRole("radio", { name: /内置 Office 编辑器/u }),
    );
    for (const name of ["表格GridCraft", "文档WordCraft", "演示DeckCraft"])
      expect(
        within(dialog)
          .getByRole("checkbox", {
            name: new RegExp(name, "u"),
          })
          .getAttribute("aria-checked"),
      ).toBe("true");
    // 取消勾选演示
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /演示/u }));
    fireEvent.click(within(dialog).getByRole("button", { name: "安装所选" }));
    await screen.findByText("安装办公工具");
    expect(JSON.parse(patches()[0]?.body ?? "{}")).toEqual({
      setupDone: true,
      officeEngine: "builtin-editors",
      preferBundled: { libreoffice: false },
    });
    // 不安装 LibreOffice；先编辑器后工具
    expect(postOrder()).toEqual([
      "editor:gridcraft",
      "editor:wordcraft",
      "tool:qpdf",
      "tool:pandoc",
      "tool:poppler",
    ]);
    expect(installedIds()).toEqual(["qpdf", "pandoc", "poppler"]);
    expect(installedEditorIds()).toEqual(["gridcraft", "wordcraft"]);
    expect(screen.getByText("表格 GridCraft")).toBeTruthy();
    expect(screen.getByText("文档 WordCraft")).toBeTruthy();
    expect(screen.queryByText("演示 DeckCraft")).toBeNull();
  });

  it("编辑器已全部就绪：显示已就绪、不再发起编辑器安装", async () => {
    editorsCurrent = editorsPayload({
      editors: [
        editor("gridcraft", "表格"),
        editor("wordcraft", "文档"),
        editor("deckcraft", "演示"),
      ].map((item) => ({ ...item, installed: true })),
    });
    const dialog = await openDialog();
    expect(within(dialog).getByText("已就绪")).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("radio", { name: /内置 Office 编辑器/u }),
    );
    expect(
      (
        within(dialog).getByRole("checkbox", {
          name: /表格GridCraft/u,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "安装所选" }));
    await screen.findByText("安装办公工具");
    expect(installedEditorIds()).toEqual([]);
    expect(installedIds()).toEqual(["qpdf", "pandoc", "poppler"]);
  });

  it("编辑器清单读不到时：内置 Office 编辑器不可选，显示未接入", async () => {
    editorsUnavailable = true;
    const dialog = await openDialog();
    expect(
      (
        within(dialog).getByRole("radio", {
          name: /内置 Office 编辑器/u,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    expect(within(dialog).getByText("未接入")).toBeTruthy();
  });
});
