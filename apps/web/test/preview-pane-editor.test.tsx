// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@zui/components/ui/tooltip.js";
import { PlatformProvider } from "@zui/hooks/usePlatform.js";
import { ServiceProvider } from "@zui/hooks/useServices.js";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider.js";
import type { CodeViewerSource } from "@zui/lib/codeViewer.js";
import { PreviewPane } from "@zui/PreviewPane.js";
import { StoreProvider } from "@zui/store/StoreProvider.js";
import { TabStoreProvider } from "@zui/store/TabStoreProvider.js";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@zui/previewPaneContent.js", () => ({
  PreviewPaneContent: ({
    source,
    filePreview,
    loadingInitial,
    error,
  }: {
    source: CodeViewerSource;
    filePreview: { content: string; isBinary?: boolean } | null;
    loadingInitial: boolean;
    error: string | null;
  }) => (
    <div data-testid="mock-preview-content">
      {error ? (
        <span>{error}</span>
      ) : loadingInitial ? (
        <span>loading</span>
      ) : filePreview ? (
        <pre data-testid="preview-text">{filePreview.content}</pre>
      ) : (
        <span>{source.type}</span>
      )}
    </div>
  ),
}));

vi.mock("@zui/hooks/usePptxFileWatch.js", () => ({
  usePptxFileWatch: () => ({ ready: true, reloadGeneration: 0 }),
}));

vi.mock("@zui/hooks/usePreviewViewerLabels.js", () => ({
  usePdfViewerLabels: () => ({}),
  usePptxViewerLabels: () => ({}),
}));

vi.mock("@zui/hooks/useWorkspaceOpenInEditorTarget.js", () => ({
  useWorkspaceOpenInEditorTarget: () => ({
    remoteTarget: undefined,
    isRemoteWorkspace: false,
  }),
}));

vi.mock("@zui/hooks/useFileContextActions.js", () => ({
  useFileContextActions: () => ({
    copyAbsolutePath: vi.fn(),
    copyRelativePath: vi.fn(),
  }),
}));

function createMockServices(options?: {
  initialContent?: string;
  isBinary?: boolean;
  writeImpl?: (params: {
    path: string;
    content: string;
  }) => Promise<{ path: string; bytesWritten: number }>;
}) {
  const fileService = {
    readTextFile: vi.fn(async ({ path }: { path: string }) => ({
      path,
      content: options?.initialContent ?? "const value = 1;\n",
      offset: 0,
      bytesRead: (options?.initialContent ?? "const value = 1;\n").length,
      totalBytes: (options?.initialContent ?? "const value = 1;\n").length,
      truncated: false,
      isBinary: options?.isBinary ?? false,
    })),
    writeTextFile: vi.fn(
      options?.writeImpl ??
        (async ({ path, content }: { path: string; content: string }) => ({
          path,
          bytesWritten: new TextEncoder().encode(content).byteLength,
        })),
    ),
    readMediaPreview: vi.fn(async () => ({
      path: "/repo/image.png",
      dataBase64: "",
      mediaType: "image/png",
    })),
    readBinaryPreview: vi.fn(async () => ({
      path: "/repo/doc.docx",
      dataBase64: "",
      totalBytes: 0,
    })),
    readFileRange: vi.fn(async () => new Uint8Array()),
    stat: vi.fn(async () => ({
      path: "/repo/file.pdf",
      type: "file" as const,
      size: 0,
      mtimeMs: 0,
    })),
  };

  const broadcastService = {
    onMessage: () => ({ dispose: () => {} }),
    sendMessage: vi.fn(),
  };

  return {
    fileService,
    services: {
      fileService,
      broadcastService,
    },
  };
}

function Wrapper({
  services,
  children,
}: {
  services: Record<string, unknown>;
  children: ReactNode;
}) {
  const platform = {
    getInstalledEditors: vi.fn(async () => []),
    openInEditor: vi.fn(async () => ({ success: true })),
  };
  return (
    <ZCodeIntlProvider initialLocale="zh-CN">
      <ServiceProvider services={services as never}>
        <PlatformProvider platform={platform as never}>
          <TooltipProvider>
            <StoreProvider
              broadcastService={services.broadcastService as never}
            >
              <TabStoreProvider>{children}</TabStoreProvider>
            </StoreProvider>
          </TooltipProvider>
        </PlatformProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>
  );
}

afterEach(() => {
  cleanup();
});

describe("PreviewPane 内联文本编辑器", () => {
  it("进入编辑、修改内容、点击保存并刷新预览", async () => {
    const user = userEvent.setup();
    const { services, fileService } = createMockServices({
      initialContent: "line 1\nline 2",
    });

    render(
      <Wrapper services={services}>
        <PreviewPane
          source={{
            type: "file",
            title: "demo.ts",
            path: "/repo/demo.ts",
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );

    expect(await screen.findByTestId("preview-text")).toHaveTextContent(
      "line 1 line 2",
    );
    const editButton = screen.getByRole("button", { name: "编辑" });
    await user.click(editButton);

    const editor = screen.getByLabelText(
      "文件内容编辑器",
    ) as HTMLTextAreaElement;
    expect(editor.value).toBe("line 1\nline 2");
    expect(screen.getByLabelText("行号")).toHaveTextContent("12");
    expect(
      document.querySelector("[data-preview-pane-unsaved-dot]"),
    ).toBeNull();

    const saveButton = screen.getByRole("button", { name: "保存" });
    expect(saveButton).toBeDisabled();

    await user.clear(editor);
    await user.type(editor, "updated line 1\nupdated line 2");
    expect(
      document.querySelector("[data-preview-pane-unsaved-dot]"),
    ).not.toBeNull();
    expect(saveButton).not.toBeDisabled();

    await user.click(saveButton);

    await waitFor(() => {
      expect(fileService.writeTextFile).toHaveBeenCalledWith({
        path: "/repo/demo.ts",
        content: "updated line 1\nupdated line 2",
      });
    });

    expect(await screen.findByTestId("preview-text")).toHaveTextContent(
      "updated line 1 updated line 2",
    );
  });

  it("支持 Cmd/Ctrl+S 快捷键保存与取消放弃修改", async () => {
    const user = userEvent.setup();
    const { services, fileService } = createMockServices({
      initialContent: "hello",
    });

    render(
      <Wrapper services={services}>
        <PreviewPane
          source={{
            type: "file",
            title: "note.txt",
            path: "/repo/note.txt",
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );

    await screen.findByTestId("preview-text");
    await user.click(screen.getByRole("button", { name: "编辑" }));
    const editor = screen.getByLabelText(
      "文件内容编辑器",
    ) as HTMLTextAreaElement;
    await user.type(editor, " discard");
    await user.click(screen.getByRole("button", { name: "取消" }));

    expect(fileService.writeTextFile).not.toHaveBeenCalled();
    expect(screen.getByTestId("preview-text")).toHaveTextContent("hello");

    await user.click(screen.getByRole("button", { name: "编辑" }));
    const reopenedEditor = screen.getByLabelText(
      "文件内容编辑器",
    ) as HTMLTextAreaElement;
    expect(reopenedEditor.value).toBe("hello");
    await user.type(reopenedEditor, " world");
    fireEvent.keyDown(reopenedEditor, { key: "s", ctrlKey: true });

    await waitFor(() => {
      expect(fileService.writeTextFile).toHaveBeenCalledWith({
        path: "/repo/note.txt",
        content: "hello world",
      });
    });
    expect(await screen.findByTestId("preview-text")).toHaveTextContent(
      "hello world",
    );
  });

  it("保存失败时透出可读中文错误并保留编辑态内容", async () => {
    const user = userEvent.setup();
    const { services } = createMockServices({
      initialContent: "initial",
      writeImpl: async () => {
        throw new Error("请在任务工作域中编辑并保存文件。");
      },
    });

    render(
      <Wrapper services={services}>
        <PreviewPane
          source={{
            type: "file",
            title: "app.ts",
            path: "/repo/app.ts",
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );

    await screen.findByTestId("preview-text");
    await user.click(screen.getByRole("button", { name: "编辑" }));
    const editor = screen.getByLabelText(
      "文件内容编辑器",
    ) as HTMLTextAreaElement;
    await user.type(editor, " changed");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请在任务工作域中编辑并保存文件。",
    );
    expect(
      (screen.getByLabelText("文件内容编辑器") as HTMLTextAreaElement).value,
    ).toBe("initial changed");
  });

  it("只读、二进制、图片和 PDF 文件不展示编辑按钮", async () => {
    const binaryMock = createMockServices({ isBinary: true });
    const { rerender } = render(
      <Wrapper services={binaryMock.services}>
        <PreviewPane
          source={{
            type: "file",
            title: "blob.bin",
            path: "/repo/blob.bin",
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );
    await screen.findByTestId("preview-text");
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();

    const readonlyMock = createMockServices({ initialContent: "readonly" });
    rerender(
      <Wrapper services={readonlyMock.services}>
        <PreviewPane
          source={{
            type: "file",
            title: "locked.ts",
            path: "/repo/locked.ts",
            readOnly: true,
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );
    await screen.findByTestId("preview-text");
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();

    rerender(
      <Wrapper services={readonlyMock.services}>
        <PreviewPane
          source={{
            type: "file",
            title: "photo.png",
            path: "/repo/photo.png",
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();

    rerender(
      <Wrapper services={readonlyMock.services}>
        <PreviewPane
          source={{
            type: "file",
            title: "manual.pdf",
            path: "/repo/manual.pdf",
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });

  it("同文件重开保留未保存草稿，且过期保存响应不关闭新一轮编辑", async () => {
    const user = userEvent.setup();
    let resolveFirstSave:
      | ((value: { path: string; bytesWritten: number }) => void)
      | null = null;
    let saveCall = 0;
    const { services } = createMockServices({
      initialContent: "initial",
      writeImpl: async ({ path, content }) => {
        saveCall += 1;
        if (saveCall === 1) {
          return new Promise((resolve) => {
            resolveFirstSave = resolve;
          });
        }
        return {
          path,
          bytesWritten: new TextEncoder().encode(content).byteLength,
        };
      },
    });

    const { rerender } = render(
      <Wrapper services={services}>
        <PreviewPane
          source={{
            type: "file",
            title: "draft.ts",
            path: "/repo/draft.ts",
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );

    await screen.findByTestId("preview-text");
    await user.click(screen.getByRole("button", { name: "编辑" }));
    const editor = screen.getByLabelText(
      "文件内容编辑器",
    ) as HTMLTextAreaElement;
    await user.type(editor, " unsaved");
    expect(editor.value).toBe("initial unsaved");

    // 同一路径以新 source 对象再次触发打开：必须保留编辑态与未保存草稿。
    rerender(
      <Wrapper services={services}>
        <PreviewPane
          source={{
            type: "file",
            title: "draft.ts",
            path: "/repo/draft.ts",
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );
    expect(
      (screen.getByLabelText("文件内容编辑器") as HTMLTextAreaElement).value,
    ).toBe("initial unsaved");
    expect(screen.getByRole("button", { name: "保存" })).not.toBeDisabled();

    // 发起第 1 次保存（保持挂起），切换到另一文件并进入新一轮编辑。
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(resolveFirstSave).not.toBeNull();

    rerender(
      <Wrapper services={services}>
        <PreviewPane
          source={{
            type: "file",
            title: "other.ts",
            path: "/repo/other.ts",
          }}
          workspacePath="/repo"
          onClose={() => {}}
        />
      </Wrapper>,
    );

    await screen.findByTestId("preview-text");
    await user.click(screen.getByRole("button", { name: "编辑" }));
    const otherEditor = screen.getByLabelText(
      "文件内容编辑器",
    ) as HTMLTextAreaElement;
    await user.type(otherEditor, " round2");

    // 第 1 次过期保存响应到达，不能关闭或清空当前新一轮编辑态。
    await act(async () => {
      resolveFirstSave?.({ path: "/repo/draft.ts", bytesWritten: 15 });
    });

    expect(
      (screen.getByLabelText("文件内容编辑器") as HTMLTextAreaElement).value,
    ).toBe("initial round2");
    expect(screen.getByRole("button", { name: "保存" })).not.toBeDisabled();
  });
});
