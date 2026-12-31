import type { HarnessIconKind } from "@kenfutwork/shared";
import { AGENT_BRAND_SVG_MAP } from "@zui/lib/agentBrandSvgs.js";
import { APP_BRAND_LOGO_SRC } from "@zui/lib/agentIcons.js";
import {
  DOCUMENT_FILE_ICON_SRC,
  FOLDER_FILE_ICON_SRC,
  INLINE_FALLBACK_FILE_ICON_SRC,
  resolveFileDisplayDescriptor,
} from "@zui/lib/fileDisplay.js";
import { resolvePluginIconSource } from "@zui/lib/pluginIconSource.js";
import type {
  MentionCategory,
  MentionItemData,
} from "@zui/mentions/mentionTypes.js";
import {
  BROWSER_MENTION_ICON_NODE,
  COMMAND_MENTION_ICON_NODE,
  COMPACT_COMMAND_MENTION_ICON_NODE,
  createMentionSvgIcon,
  GOAL_COMMAND_MENTION_ICON_NODE,
  type MentionLucideIconNode,
  PLUGIN_MENTION_ICON_NODE,
  SESSION_MENTION_ICON_NODE,
  SKILL_MENTION_ICON_NODE,
  SUBAGENT_MENTION_ICON_NODE,
  WHITEBOARD_MENTION_ICON_NODE,
  WORKFLOW_COMMAND_MENTION_ICON_NODE,
} from "@zui/mentions/nodes/mentionIconDom.js";

const pendingImages = new WeakMap<HTMLElement, HTMLImageElement>();

function cssUrl(url: string): string {
  // CSS 中相对 URL 会按样式表路径解析；统一按文档 baseURI 解析，和原 img.src 一致。
  return `url(${JSON.stringify(new URL(url, document.baseURI).href)})`;
}

function setMask(dom: HTMLElement, icon: MentionLucideIconNode) {
  const svg = createMentionSvgIcon(icon);
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  dom.style.removeProperty("--mention-image");
  dom.style.setProperty(
    "--mention-mask",
    cssUrl(`data:image/svg+xml,${encodeURIComponent(svg.outerHTML)}`),
  );
  dom.style.setProperty("--mention-icon-color", "currentColor");
}

function setImage(dom: HTMLElement, url: string, fallback: () => void) {
  dom.style.removeProperty("--mention-mask");
  dom.style.removeProperty("--mention-icon-color");
  dom.style.setProperty("--mention-image", cssUrl(url));
  const image = new Image();
  pendingImages.set(dom, image);
  // 根因：图标 error 回调过去 replaceChildren，可能在用户选区建立后销毁文字节点。
  // 图标只更新装饰变量，且旧请求的回调不得覆盖新节点状态。
  image.onerror = () => {
    if (pendingImages.get(dom) !== image) return;
    pendingImages.delete(dom);
    fallback();
  };
  image.onload = () => {
    if (pendingImages.get(dom) === image) pendingImages.delete(dom);
  };
  image.src = url;
}

function setRawSvgMask(dom: HTMLElement, rawSvg: string) {
  dom.style.removeProperty("--mention-image");
  dom.style.setProperty(
    "--mention-mask",
    cssUrl(`data:image/svg+xml,${encodeURIComponent(rawSvg)}`),
  );
  dom.style.setProperty("--mention-icon-color", "currentColor");
}

export function decoratePromptMention(
  dom: HTMLElement,
  category: MentionCategory,
  value: string,
  data?: MentionItemData,
) {
  pendingImages.delete(dom);
  if (category === "subagents" && data?.agentIconKind) {
    const iconKind = data.agentIconKind as HarnessIconKind;
    const fallback = () => setMask(dom, SUBAGENT_MENTION_ICON_NODE);
    if (iconKind === "first-party") {
      setImage(dom, APP_BRAND_LOGO_SRC, fallback);
      return;
    }
    const rawSvg = AGENT_BRAND_SVG_MAP[iconKind] ?? AGENT_BRAND_SVG_MAP.generic;
    if (rawSvg) {
      // 纯单色（仅用 currentColor）图标走 mask 跟随主题前景色，彩色品牌图标走 image 原色展示。
      if (rawSvg.includes("currentColor") && !rawSvg.includes("#")) {
        setRawSvgMask(dom, rawSvg);
      } else {
        setImage(
          dom,
          `data:image/svg+xml,${encodeURIComponent(rawSvg)}`,
          fallback,
        );
      }
      return;
    }
    fallback();
    return;
  }
  if (category === "plugins") {
    const fallback = () => setMask(dom, PLUGIN_MENTION_ICON_NODE);
    const icon = resolvePluginIconSource(value, data?.icon);
    if (icon) setImage(dom, icon, fallback);
    else fallback();
    return;
  }
  if (category === "files") {
    const descriptor = resolveFileDisplayDescriptor(
      data?.path ?? data?.relativePath ?? value,
    );
    const url =
      data?.kind === "directory"
        ? FOLDER_FILE_ICON_SRC
        : descriptor.fileIconSrc;
    setImage(dom, url, () =>
      setImage(dom, DOCUMENT_FILE_ICON_SRC, () => {
        dom.style.setProperty(
          "--mention-image",
          cssUrl(INLINE_FALLBACK_FILE_ICON_SRC),
        );
      }),
    );
    return;
  }
  const command = value.trim().replace(/^\/+/, "");
  const icon =
    category === "skills"
      ? SKILL_MENTION_ICON_NODE
      : category === "subagents"
        ? SUBAGENT_MENTION_ICON_NODE
        : category === "sessions"
          ? SESSION_MENTION_ICON_NODE
          : category === "whiteboards"
            ? WHITEBOARD_MENTION_ICON_NODE
            : category === "browser"
              ? BROWSER_MENTION_ICON_NODE
              : command === "goal"
                ? GOAL_COMMAND_MENTION_ICON_NODE
                : command === "workflow"
                  ? WORKFLOW_COMMAND_MENTION_ICON_NODE
                  : command === "compact"
                    ? COMPACT_COMMAND_MENTION_ICON_NODE
                    : COMMAND_MENTION_ICON_NODE;
  setMask(dom, icon);
}
