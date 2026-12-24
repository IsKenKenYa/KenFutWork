import type { HarnessIconKind } from "@kenfutwork/shared";
import { resolveAgentIconLabel } from "@zui/lib/agentDirectory.js";
import {
  Bot,
  Braces,
  Compass,
  Cpu,
  Flame,
  Orbit,
  Plug,
  Sparkles,
  Terminal,
  Users,
  Wand2,
  Zap,
} from "lucide-react";

interface AgentVisualStyle {
  bg: string;
  fg: string;
  glyph: string;
}

const ICON_STYLES: Record<HarnessIconKind, AgentVisualStyle> = {
  "first-party": {
    bg: "bg-slate-900/10 dark:bg-slate-100/15",
    fg: "text-foreground",
    glyph: "KF",
  },
  "claude-code": {
    bg: "bg-amber-500/15",
    fg: "text-amber-700 dark:text-amber-300",
    glyph: "CC",
  },
  codex: {
    bg: "bg-emerald-500/15",
    fg: "text-emerald-700 dark:text-emerald-300",
    glyph: "CX",
  },
  opencode: {
    bg: "bg-blue-500/15",
    fg: "text-blue-700 dark:text-blue-300",
    glyph: "OC",
  },
  deepseek: {
    bg: "bg-indigo-500/15",
    fg: "text-indigo-700 dark:text-indigo-300",
    glyph: "DS",
  },
  "command-code": {
    bg: "bg-cyan-500/15",
    fg: "text-cyan-700 dark:text-cyan-300",
    glyph: "CM",
  },
  antigravity: {
    bg: "bg-violet-500/15",
    fg: "text-violet-700 dark:text-violet-300",
    glyph: "AG",
  },
  pi: {
    bg: "bg-rose-500/15",
    fg: "text-rose-700 dark:text-rose-300",
    glyph: "π",
  },
  grok: {
    bg: "bg-zinc-500/15",
    fg: "text-zinc-700 dark:text-zinc-300",
    glyph: "GK",
  },
  gemini: {
    bg: "bg-sky-500/15",
    fg: "text-sky-700 dark:text-sky-300",
    glyph: "GM",
  },
  qwen: {
    bg: "bg-purple-500/15",
    fg: "text-purple-700 dark:text-purple-300",
    glyph: "QW",
  },
  kimi: {
    bg: "bg-teal-500/15",
    fg: "text-teal-700 dark:text-teal-300",
    glyph: "KM",
  },
  kiro: {
    bg: "bg-orange-500/15",
    fg: "text-orange-700 dark:text-orange-300",
    glyph: "KR",
  },
  qoder: {
    bg: "bg-lime-500/15",
    fg: "text-lime-700 dark:text-lime-300",
    glyph: "QD",
  },
  cline: {
    bg: "bg-fuchsia-500/15",
    fg: "text-fuchsia-700 dark:text-fuchsia-300",
    glyph: "CL",
  },
  copilot: {
    bg: "bg-slate-500/15",
    fg: "text-slate-700 dark:text-slate-300",
    glyph: "CP",
  },
  devin: {
    bg: "bg-emerald-600/15",
    fg: "text-emerald-700 dark:text-emerald-300",
    glyph: "DV",
  },
  droid: {
    bg: "bg-orange-600/15",
    fg: "text-orange-700 dark:text-orange-300",
    glyph: "DR",
  },
  hermes: {
    bg: "bg-yellow-500/15",
    fg: "text-yellow-700 dark:text-yellow-300",
    glyph: "HM",
  },
  "minimax-code": {
    bg: "bg-pink-500/15",
    fg: "text-pink-700 dark:text-pink-300",
    glyph: "MM",
  },
  "mistral-vibe": {
    bg: "bg-red-500/15",
    fg: "text-red-700 dark:text-red-300",
    glyph: "MV",
  },
  "muse-code": {
    bg: "bg-indigo-600/15",
    fg: "text-indigo-700 dark:text-indigo-300",
    glyph: "MS",
  },
  omp: {
    bg: "bg-stone-500/15",
    fg: "text-stone-700 dark:text-stone-300",
    glyph: "OM",
  },
  acp: {
    bg: "bg-sky-600/15",
    fg: "text-sky-700 dark:text-sky-300",
    glyph: "AC",
  },
  generic: { bg: "bg-muted", fg: "text-muted-foreground", glyph: "AI" },
};

function GlyphSymbol({ iconKind }: { iconKind: HarnessIconKind }) {
  const cls = "size-3.5 shrink-0";
  switch (iconKind) {
    case "first-party":
      return <Sparkles className={cls} />;
    case "claude-code":
      return <Wand2 className={cls} />;
    case "codex":
      return <Braces className={cls} />;
    case "opencode":
      return <Terminal className={cls} />;
    case "deepseek":
      return <Compass className={cls} />;
    case "command-code":
      return <Zap className={cls} />;
    case "antigravity":
      return <Orbit className={cls} />;
    case "gemini":
    case "grok":
      return <Flame className={cls} />;
    case "acp":
      return <Plug className={cls} />;
    case "pi":
      return <Cpu className={cls} />;
    default:
      return <Bot className={cls} />;
  }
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
  const style = ICON_STYLES[iconKind] ?? ICON_STYLES.generic;
  const dims =
    size === "xs"
      ? "size-4 text-[9px]"
      : size === "md"
        ? "size-7 text-[11px]"
        : "size-5 text-[10px]";
  return (
    <span
      data-agent-icon={iconKind}
      aria-hidden={decorative ? true : undefined}
      title={decorative ? undefined : resolveAgentIconLabel(iconKind)}
      className={`inline-flex shrink-0 items-center justify-center rounded-md font-semibold ${dims} ${style.bg} ${style.fg} ${className}`}
    >
      {size === "xs" ? style.glyph : <GlyphSymbol iconKind={iconKind} />}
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
