import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CanvasNode } from "@kenfut/canvas";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { IServiceAccessor } from "@zcode/services";
import { type IPlatformService, TID_V4_COMPOSER_INPUT } from "@zcode/shared";
import { TooltipProvider } from "@zui/components/ui/tooltip.js";
import { PlatformProvider } from "@zui/hooks/usePlatform.js";
import { ServiceProvider } from "@zui/hooks/useServices.js";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider.js";
import {
  LexicalChatInput,
  type LexicalChatInputHandle,
} from "@zui/LexicalChatInput.js";
import { TabStoreProvider } from "@zui/store/TabStoreProvider.js";
import { WorkspaceHeaderActionSection } from "@zui/WorkspaceHeaderSections/WorkspaceHeaderActionSection.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CANVAS_ACTIVE_NODE_CHANGE_EVENT,
  CANVAS_SEND_TO_CHAT_EVENT,
  CONVERSATION_PANE_COLLAPSED_STORAGE_KEY,
  dispatchCanvasNodeToChat,
  FOCUS_SESSION_EVENT,
  formatCanvasNodeChatReference,
  formatCanvasNodeShortTitle,
  getActiveCanvasNodeForChat,
  isCanvasSendToChatEvent,
  notifyActiveCanvasNodeForChat,
  readConversationPaneCollapsed,
  setActiveCanvasNodeForChat,
  subscribeActiveCanvasNodeForChat,
  writeConversationPaneCollapsed,
} from "../src/components/workbench/zcode/host/canvasChatBridge.js";

const readSrc = (relativeFromWeb: string) =>
  readFileSync(resolve(process.cwd(), relativeFromWeb), "utf8");

function makeNode(
  overrides: Partial<CanvasNode> & Pick<CanvasNode, "id" | "type">,
): CanvasNode {
  return {
    position: { x: 0, y: 0 },
    data: {},
    ...overrides,
  };
}

const originalRangeGetRect =
  typeof Range !== "undefined"
    ? Range.prototype.getBoundingClientRect
    : undefined;
const originalTextGetRect =
  typeof Text !== "undefined"
    ? (Text.prototype as unknown as { getBoundingClientRect?: () => DOMRect })
        .getBoundingClientRect
    : undefined;

beforeEach(() => {
  window.localStorage.clear();
  if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  }
  if (
    typeof Text !== "undefined" &&
    !(Text.prototype as unknown as { getBoundingClientRect?: () => DOMRect })
      .getBoundingClientRect
  ) {
    (
      Text.prototype as unknown as { getBoundingClientRect?: () => DOMRect }
    ).getBoundingClientRect = () => new DOMRect();
  }
});

afterEach(() => {
  cleanup();
  setActiveCanvasNodeForChat("canvas-a", null);
  setActiveCanvasNodeForChat("canvas-b", null);
  window.localStorage.clear();
  if (typeof Range !== "undefined") {
    if (originalRangeGetRect) {
      Range.prototype.getBoundingClientRect = originalRangeGetRect;
    } else {
      Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    }
  }
  if (typeof Text !== "undefined") {
    if (originalTextGetRect) {
      (
        Text.prototype as unknown as { getBoundingClientRect?: () => DOMRect }
      ).getBoundingClientRect = originalTextGetRect;
    } else {
      Reflect.deleteProperty(Text.prototype, "getBoundingClientRect");
    }
  }
  vi.restoreAllMocks();
});

describe("formatCanvasNodeChatReference", () => {
  it("格式化文本节点并截断超长内容", () => {
    const shortNode = makeNode({
      id: "txt-1",
      type: "text",
      data: {
        label: "分镜说明",
        params: { text: "雨夜霓虹\n主角走进街角咖啡馆" },
      },
    });
    expect(formatCanvasNodeChatReference(shortNode)).toBe(
      "@[分镜说明](文本节点，ID: txt-1)：雨夜霓虹 主角走进街角咖啡馆",
    );

    const longText = "镜".repeat(150);
    const longNode = makeNode({
      id: "txt-2",
      type: "text",
      data: {
        params: { text: longText },
      },
    });
    expect(formatCanvasNodeChatReference(longNode)).toBe(
      `@[文本节点](文本节点，ID: txt-2)：${"镜".repeat(120)}…`,
    );
  });

  it("格式化图像、视频生成与音频等节点", () => {
    const imageNode = makeNode({
      id: "img-1",
      type: "image",
      data: {
        label: "主视觉图",
        outputs: {
          image: {
            id: "out-1",
            kind: "image",
            url: "https://example.test/hero.png",
          },
        },
      },
    });
    expect(formatCanvasNodeChatReference(imageNode)).toBe(
      "@[主视觉图](图像节点，ID: img-1)（素材链接: https://example.test/hero.png（文本引用））",
    );

    const videoGenNode = makeNode({
      id: "vgen-1",
      type: "video-gen",
      data: {
        label: "开场镜头",
        params: { prompt: "镜头缓缓推进，赛博街区大雨倾盆" },
        outputs: {
          video: {
            id: "out-2",
            kind: "video",
            assetId: "asset-99",
          },
        },
      },
    });
    expect(formatCanvasNodeChatReference(videoGenNode)).toBe(
      "@[开场镜头](视频生成节点，ID: vgen-1)（提示词：镜头缓缓推进，赛博街区大雨倾盆，素材引用: asset-99（文本引用））",
    );

    const annotationNode = makeNode({
      id: "ann-1",
      type: "annotation",
      data: {
        label: "构图批注",
        params: { note: "左上角留白给标题" },
      },
    });
    expect(formatCanvasNodeChatReference(annotationNode)).toBe(
      "@[构图批注](批注节点，ID: ann-1)：左上角留白给标题",
    );
  });
});

describe("conversation pane collapse persistence", () => {
  it("按 localStorage 持久化并读取收起状态", () => {
    expect(readConversationPaneCollapsed()).toBe(false);
    writeConversationPaneCollapsed(true);
    expect(
      window.localStorage.getItem(CONVERSATION_PANE_COLLAPSED_STORAGE_KEY),
    ).toBe("1");
    expect(readConversationPaneCollapsed()).toBe(true);
    writeConversationPaneCollapsed(false);
    expect(
      window.localStorage.getItem(CONVERSATION_PANE_COLLAPSED_STORAGE_KEY),
    ).toBe("0");
    expect(readConversationPaneCollapsed()).toBe(false);
  });
});

describe("dispatchCanvasNodeToChat 与双向联动", () => {
  it("派发自定义引用事件和会话聚焦事件并过滤非法事件", () => {
    const receivedRefs: string[] = [];
    let focusCount = 0;
    const onSend = (event: Event) => {
      if (isCanvasSendToChatEvent(event)) {
        receivedRefs.push(event.detail.referenceText);
      }
    };
    const onFocus = () => {
      focusCount += 1;
    };
    window.addEventListener(CANVAS_SEND_TO_CHAT_EVENT, onSend);
    window.addEventListener(FOCUS_SESSION_EVENT, onFocus);
    try {
      expect(
        isCanvasSendToChatEvent(new Event(CANVAS_SEND_TO_CHAT_EVENT)),
      ).toBe(false);
      expect(
        isCanvasSendToChatEvent(
          new CustomEvent(CANVAS_SEND_TO_CHAT_EVENT, { detail: {} }),
        ),
      ).toBe(false);

      const node = makeNode({
        id: "img-gen-1",
        type: "image-gen",
        data: { label: "角色设定", params: { prompt: "赛博侦探风衣" } },
      });
      const detail = dispatchCanvasNodeToChat(node);
      expect(receivedRefs).toEqual([detail.referenceText]);
      expect(focusCount).toBe(1);
    } finally {
      window.removeEventListener(CANVAS_SEND_TO_CHAT_EVENT, onSend);
      window.removeEventListener(FOCUS_SESSION_EVENT, onFocus);
    }
  });

  it("触发事件后自动展开折叠的对话栏、不卸载会话组件并保留已有草稿", async () => {
    let mountCount = 0;

    function TestSessionBridgeHarness() {
      const [collapsed, setCollapsed] = useState(true);
      const [text, setText] = useState("");
      const inputApiRef = useRef<LexicalChatInputHandle | null>(null);
      const panelRef = useRef<HTMLDivElement | null>(null);

      useEffect(() => {
        mountCount += 1;
        inputApiRef.current?.setText("帮我优化这段");
      }, []);

      const focusInput = useCallback(() => {
        panelRef.current
          ?.querySelector<HTMLElement>(
            `[data-testid="${TID_V4_COMPOSER_INPUT}"]`,
          )
          ?.focus();
      }, []);

      useEffect(() => {
        const onCanvasSend = (event: Event) => {
          if (!isCanvasSendToChatEvent(event)) return;
          event.preventDefault();
          setCollapsed(false);
          writeConversationPaneCollapsed(false);
          inputApiRef.current?.appendText(event.detail.referenceText);
          inputApiRef.current?.focus();
        };
        const onFocusSession = () => {
          setCollapsed(false);
          writeConversationPaneCollapsed(false);
          focusInput();
        };
        window.addEventListener(CANVAS_SEND_TO_CHAT_EVENT, onCanvasSend);
        window.addEventListener(FOCUS_SESSION_EVENT, onFocusSession);
        return () => {
          window.removeEventListener(CANVAS_SEND_TO_CHAT_EVENT, onCanvasSend);
          window.removeEventListener(FOCUS_SESSION_EVENT, onFocusSession);
        };
      }, [focusInput]);

      return (
        <ZCodeIntlProvider initialLocale="zh-CN">
          <TabStoreProvider>
            <TooltipProvider>
              <div>
                <div
                  ref={panelRef}
                  data-testid="conversation-pane-wrapper"
                  aria-hidden={collapsed || undefined}
                  className={collapsed ? "!hidden" : undefined}
                >
                  <WorkspaceHeaderActionSection
                    variant="draft"
                    workspaceAbsPath="/test/project"
                    simplifyForNarrowRemote={true}
                    isTerminalOpen={false}
                    isSidePaneOpen={true}
                    onToggleTerminal={() => {}}
                    onToggleSidePane={() => {}}
                    onCollapseConversationPane={() => {
                      setCollapsed(true);
                      writeConversationPaneCollapsed(true);
                    }}
                  />
                  <LexicalChatInput
                    workspacePath="/test/project"
                    taskId={null}
                    inputTestId={TID_V4_COMPOSER_INPUT}
                    editorApiRef={inputApiRef}
                    enableMentionPanel={false}
                    onChange={setText}
                    onSubmit={() => {}}
                  />
                  <span data-testid="draft-mirror">{text}</span>
                </div>
                {collapsed ? (
                  <button
                    type="button"
                    data-testid="restore-agent-pane"
                    onClick={() => {
                      setCollapsed(false);
                      writeConversationPaneCollapsed(false);
                      focusInput();
                    }}
                  >
                    问问 Agent
                  </button>
                ) : null}
              </div>
            </TooltipProvider>
          </TabStoreProvider>
        </ZCodeIntlProvider>
      );
    }

    const minimalPlatform = {} as IPlatformService;
    const minimalServices = {
      settingService: {
        getAll: async () => ({}),
        get: async () => undefined,
        update: async () => ({}),
      },
      broadcastService: {
        on: () => () => {},
        emit: () => {},
      },
    } as unknown as IServiceAccessor;

    render(
      <PlatformProvider platform={minimalPlatform}>
        <ServiceProvider services={minimalServices}>
          <TestSessionBridgeHarness />
        </ServiceProvider>
      </PlatformProvider>,
    );
    expect(mountCount).toBe(1);
    const inputBefore = screen.getByTestId(TID_V4_COMPOSER_INPUT);
    expect(screen.getByTestId("restore-agent-pane")).toBeTruthy();

    // 点击悬浮胶囊恢复对话面板
    fireEvent.click(screen.getByTestId("restore-agent-pane"));
    expect(screen.queryByTestId("restore-agent-pane")).toBeNull();
    expect(readConversationPaneCollapsed()).toBe(false);
    expect(screen.getByTestId(TID_V4_COMPOSER_INPUT)).toBe(inputBefore);
    expect(mountCount).toBe(1);

    // 收起进入纯画布模式
    fireEvent.click(screen.getByTestId("collapse-agent-pane"));
    expect(readConversationPaneCollapsed()).toBe(true);
    expect(
      screen
        .getByTestId("conversation-pane-wrapper")
        .getAttribute("aria-hidden"),
    ).toBe("true");
    expect(screen.getByTestId("restore-agent-pane")).toBeTruthy();

    // 在折叠态派发两个节点添加到对话，验证已有草稿保留与分隔
    dispatchCanvasNodeToChat(
      makeNode({
        id: "t-1",
        type: "text",
        data: { label: "旁白", params: { text: "第一幕开场" } },
      }),
    );
    dispatchCanvasNodeToChat(
      makeNode({
        id: "i-1",
        type: "image",
        data: {
          label: "海报",
          outputs: {
            image: { id: "o-1", kind: "image", assetId: "asset-1" },
          },
        },
      }),
    );

    await waitFor(() => {
      const editorText =
        screen.getByTestId(TID_V4_COMPOSER_INPUT).textContent ?? "";
      expect(editorText).toBe(
        "帮我优化这段 @[旁白](文本节点，ID: t-1)：第一幕开场 @[海报](图像节点，ID: i-1)（素材引用: asset-1（文本引用））",
      );
      const mirror = screen.getByTestId("draft-mirror").textContent ?? "";
      expect(mirror).toContain("帮我优化这段");
      expect(mirror).toContain("@[旁白](文本节点，ID: t-1)：第一幕开场");
      expect(mirror).toContain(
        "@[海报](图像节点，ID: i-1)（素材引用: asset-1（文本引用））",
      );
    });

    expect(screen.queryByTestId("restore-agent-pane")).toBeNull();
    expect(readConversationPaneCollapsed()).toBe(false);
    expect(screen.getByTestId(TID_V4_COMPOSER_INPUT)).toBe(inputBefore);
    expect(mountCount).toBe(1);
  });

  it("核验源码接线：自由调宽下限、悬浮胶囊、纯画布不卸载及画布宿主回调", () => {
    const shell = readSrc(
      "src/components/workbench/zcode/app-shell/WorkspaceShellLayout.tsx",
    );
    const panelModel = readSrc(
      "src/components/workbench/zcode/app-shell/animatedSidePanePanelModel.ts",
    );
    const sidePane = readSrc(
      "src/components/workbench/zcode/app-shell/AnimatedSidePanePanel.tsx",
    );
    const composer = readSrc(
      "src/components/workbench/zcode/v4/ConversationComposer.tsx",
    );
    const editor = readSrc("src/components/canvas-workspace-editor.tsx");
    const shellCss = readSrc("src/app/code-shell.css");

    expect(shell).toContain('minSize="18%"');
    expect(panelModel).toContain('maxSize: "82%"');
    expect(shell).toContain('data-testid="restore-agent-pane"');
    expect(shell).toContain("isCanvasSidePaneVisible");
    expect(shell).toContain("data-conversation-collapsed=");
    expect(shell).toContain("CANVAS_SEND_TO_CHAT_EVENT");
    expect(shell).toContain("FOCUS_SESSION_EVENT");
    expect(shell).toContain("subscribeActiveCanvasNodeForChat");
    expect(shell).toContain(
      "getActiveCanvasNodeForChat(activeCanvasDocumentId)",
    );
    expect(shell).toContain("dispatchCanvasNodeToChat(latestNode)");
    expect(shell).toContain("formatCanvasNodeShortTitle(activeCanvasNode, 14)");
    expect(shell).toMatch(/问问 Agent · \$\{activeCanvasNodeTitle\}/);
    expect(sidePane).toContain('data-testid="toggle-agent-pane"');
    expect(sidePane).toContain("data-conversation-collapsed=");
    expect(shellCss).toContain(
      '#conversation-column[data-conversation-collapsed="true"]',
    );
    expect(shellCss).toContain('#browser[data-conversation-collapsed="true"]');
    expect(composer).toContain("CANVAS_SEND_TO_CHAT_EVENT");
    expect(composer).toContain("inputApiRef.current?.appendText");
    expect(editor).toContain("onSendToChat={handleSendNodeToChat}");
    expect(editor).toContain("dispatchCanvasNodeToChat(node)");

    const canvasHost = readSrc("src/components/canvas/kenfut-canvas-host.tsx");
    expect(canvasHost).toContain("setActiveCanvasNodeForChat(");
    expect(canvasHost).toContain("setActiveCanvasNodeForChat(canvasId, null)");
    expect(canvasHost).toContain("notifyActiveCanvasNodeForChat(canvasId)");
    expect(canvasHost).toContain(
      "onSelectionChange={handleCanvasSelectionChange}",
    );
  });
});

describe("activeCanvasNodeForChat 频道", () => {
  it("按 canvasId 隔离、实时读取最新节点内容、支持标题刷新与取消订阅", () => {
    let notifyCount = 0;
    const rawCanvasIds: Array<string | null> = [];
    const onRaw = (event: Event) => {
      if (event instanceof CustomEvent) {
        const detail = event.detail as { canvasId?: string | null } | null;
        rawCanvasIds.push(detail?.canvasId ?? null);
      }
    };
    window.addEventListener(CANVAS_ACTIVE_NODE_CHANGE_EVENT, onRaw);
    const unsubscribe = subscribeActiveCanvasNodeForChat(() => {
      notifyCount += 1;
    });
    try {
      expect(getActiveCanvasNodeForChat(null)).toBeNull();
      expect(getActiveCanvasNodeForChat("canvas-a")).toBeNull();

      let nodeA: CanvasNode | null = makeNode({
        id: "node-1",
        type: "image-gen",
        data: { label: "角色海报", params: { prompt: "初版提示词" } },
      });
      const nodeB = makeNode({
        id: "node-2",
        type: "text",
        data: { label: "一二三四五六七八九十甲乙丙丁戊己" },
      });
      const getNodeA = () => nodeA;
      const getNodeB = () => nodeB;

      setActiveCanvasNodeForChat("canvas-a", getNodeA);
      setActiveCanvasNodeForChat("canvas-a", getNodeA);
      expect(getActiveCanvasNodeForChat("canvas-a")).toBe(nodeA);
      expect(getActiveCanvasNodeForChat("canvas-b")).toBeNull();
      expect(notifyCount).toBe(1);
      expect(rawCanvasIds).toEqual(["canvas-a"]);

      // 另一张画布注册选区不会覆盖 canvas-a 的选区
      setActiveCanvasNodeForChat("canvas-b", getNodeB);
      expect(getActiveCanvasNodeForChat("canvas-a")).toBe(nodeA);
      expect(getActiveCanvasNodeForChat("canvas-b")).toBe(nodeB);
      expect(notifyCount).toBe(2);
      expect(formatCanvasNodeShortTitle(nodeA)).toBe("角色海报");
      expect(formatCanvasNodeShortTitle(nodeB)).toBe(
        "一二三四五六七八九十甲乙丙丁…",
      );
      expect(
        formatCanvasNodeShortTitle(makeNode({ id: "n3", type: "video" })),
      ).toBe("视频节点");

      // 节点被编辑后无需重新注册，直接读取到最新快照；标题变更可主动触发通知刷新
      nodeA = makeNode({
        id: "node-1",
        type: "image-gen",
        data: { label: "新角色海报", params: { prompt: "修订提示词" } },
      });
      expect(getActiveCanvasNodeForChat("canvas-a")).toBe(nodeA);
      notifyActiveCanvasNodeForChat("canvas-a");
      expect(notifyCount).toBe(3);

      // 节点被删除后返回 null
      nodeA = null;
      expect(getActiveCanvasNodeForChat("canvas-a")).toBeNull();

      unsubscribe();
      setActiveCanvasNodeForChat("canvas-a", null);
      setActiveCanvasNodeForChat("canvas-a", null);
      expect(getActiveCanvasNodeForChat("canvas-a")).toBeNull();
      expect(getActiveCanvasNodeForChat("canvas-b")).toBe(nodeB);
      expect(notifyCount).toBe(3);
      expect(rawCanvasIds).toEqual([
        "canvas-a",
        "canvas-b",
        "canvas-a",
        "canvas-a",
      ]);
    } finally {
      unsubscribe();
      window.removeEventListener(CANVAS_ACTIVE_NODE_CHANGE_EVENT, onRaw);
    }
  });
});
