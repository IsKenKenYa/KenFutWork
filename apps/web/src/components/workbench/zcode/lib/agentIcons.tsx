import type { HarnessIconKind } from "@kenfutwork/shared";
import appLogoUrl from "@zui/assets/kenfutwork-mark.png";
import { AGENT_BRAND_SVG_MAP } from "@zui/lib/agentBrandSvgs.js";
import { resolveAgentIconLabel } from "@zui/lib/agentDirectory.js";
import { Users } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef } from "react";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** 兼容 Vite（字符串 URL）与 Next.js（StaticImageData）两种静态图片导入形态。 */
function resolveLogoSrc(asset: unknown): string {
  if (typeof asset === "string" && asset.trim().length > 0) return asset;
  if (
    asset &&
    typeof asset === "object" &&
    "src" in asset &&
    typeof (asset as { src?: unknown }).src === "string"
  ) {
    return (asset as { src: string }).src;
  }
  return "/logo-mark.png";
}

export const APP_BRAND_LOGO_SRC = resolveLogoSrc(appLogoUrl);

/**
 * 渲染官方品牌矢量图标（通过 DOMParser 挂载静态 SVG，避免手画路径与内联 HTML 注入风险）。
 * 为含线性渐变的品牌（Gemini、Qwen、MiniMax）按组件实例重写渐变 id，防止同页多处渲染相互遮盖。
 */
function BrandSvg({
  iconKind,
  className,
}: {
  iconKind: Exclude<HarnessIconKind, "first-party">;
  className: string;
}) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/gu, "");

  useIsomorphicLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);

    const template =
      AGENT_BRAND_SVG_MAP[iconKind] ?? AGENT_BRAND_SVG_MAP.generic;
    const scoped = template
      .replaceAll("kfw-gem", `kfw-gem-${uid}`)
      .replaceAll("kfw-mm", `kfw-mm-${uid}`)
      .replaceAll("kfw-qwen-grad", `kfw-qwen-grad-${uid}`)
      .replaceAll("kfw-ag-grad", `kfw-ag-grad-${uid}`);

    const parsed = new DOMParser().parseFromString(scoped, "image/svg+xml");
    const svg = parsed.documentElement;
    if (svg?.nodeName.toLowerCase() !== "svg") return;

    const imported = document.importNode(svg, true);
    imported.setAttribute("class", className);
    imported.setAttribute("aria-hidden", "true");
    imported.setAttribute("focusable", "false");
    host.appendChild(imported);
  }, [iconKind, className, uid]);

  return (
    <span
      ref={hostRef}
      className="inline-flex items-center justify-center [--icon-cutout:var(--background,#ffffff)]"
    />
  );
}

export function AgentIcon({
  iconKind,
  size = "sm",
  className = "",
  decorative = false,
}: {
  iconKind: HarnessIconKind;
  size?: "xs" | "sm" | "md";
  className?: string;
  decorative?: boolean;
}) {
  const boxCls = size === "xs" ? "size-4" : size === "md" ? "size-7" : "size-5";
  const svgCls =
    size === "xs"
      ? "size-3.5 shrink-0"
      : size === "md"
        ? "size-5 shrink-0"
        : "size-4 shrink-0";

  if (iconKind === "first-party") {
    return (
      <span
        data-agent-icon={iconKind}
        aria-hidden={decorative ? true : undefined}
        title={decorative ? undefined : resolveAgentIconLabel(iconKind)}
        className={`inline-flex shrink-0 items-center justify-center ${boxCls} ${className}`}
      >
        {/* biome-ignore lint/performance/noImgElement: 复用 KenFutWork 统一品牌标（与 WindowsTopLeftLogo、AboutSection 同源） */}
        <img
          src={APP_BRAND_LOGO_SRC}
          alt=""
          aria-hidden="true"
          draggable={false}
          className={`brand-mark-on-dark object-contain select-none ${svgCls}`}
        />
      </span>
    );
  }

  return (
    <span
      data-agent-icon={iconKind}
      aria-hidden={decorative ? true : undefined}
      title={decorative ? undefined : resolveAgentIconLabel(iconKind)}
      className={`inline-flex shrink-0 items-center justify-center text-foreground ${boxCls} ${className}`}
    >
      <BrandSvg iconKind={iconKind} className={svgCls} />
    </span>
  );
}

/** 群聊标识：展示管理员图标与成员数量角标，区别于文件夹折叠分组。 */
export function GroupChatBadge({
  adminIconKind,
  memberCount,
}: {
  adminIconKind: HarnessIconKind;
  memberCount: number;
}) {
  return (
    <span
      data-conversation-kind="group"
      className="relative inline-flex shrink-0 items-center"
    >
      <AgentIcon iconKind={adminIconKind} size="sm" />
      <span className="ml-0.5 inline-flex items-center gap-0.5 rounded bg-muted px-1 text-[10px] font-medium text-muted-foreground tabular-nums">
        <Users className="size-2.5" />
        {memberCount}
      </span>
    </span>
  );
}
