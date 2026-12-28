import {
  Activity,
  AlarmClock,
  BookOpen,
  Bot,
  Bug,
  Calendar,
  CheckCircle2,
  Clock,
  Code,
  Code2,
  Compass,
  Cpu,
  Database,
  FileCode,
  FileText,
  Flame,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  Hammer,
  Layers,
  Lightbulb,
  List,
  ListChecks,
  type LucideIcon,
  type LucideProps,
  MessageSquare,
  Moon,
  Palette,
  Play,
  Plug,
  Puzzle,
  Rocket,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  SquareCode,
  Target,
  Terminal,
  WandSparkles,
  Workflow,
  Wrench,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";

interface ClientSceneLucideIconProps extends Omit<LucideProps, "children"> {
  fallback: ReactNode;
  name?: string;
}

/**
 * Client Scenes 模板与推荐提示词使用的静态 Lucide 图标白名单。
 * 避免引用 `lucide-react/dynamic.mjs` 引入全量 1,800+ 图标碎片 chunk 与 265 KB 映射表；
 * 未知名称同步回退调用方语义 fallback，且无异步闪烁。
 */
const CLIENT_SCENE_LUCIDE_ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  "alarm-clock": AlarmClock,
  "book-open": BookOpen,
  bot: Bot,
  bug: Bug,
  calendar: Calendar,
  "check-circle-2": CheckCircle2,
  clock: Clock,
  code: Code,
  "code-2": Code2,
  compass: Compass,
  cpu: Cpu,
  database: Database,
  "file-code": FileCode,
  "file-text": FileText,
  flame: Flame,
  folder: Folder,
  "git-branch": GitBranch,
  "git-commit-horizontal": GitCommitHorizontal,
  "git-pull-request": GitPullRequest,
  globe: Globe,
  hammer: Hammer,
  layers: Layers,
  lightbulb: Lightbulb,
  list: List,
  "list-checks": ListChecks,
  "message-square": MessageSquare,
  moon: Moon,
  palette: Palette,
  play: Play,
  plug: Plug,
  puzzle: Puzzle,
  rocket: Rocket,
  search: Search,
  settings: Settings,
  shield: Shield,
  "sliders-horizontal": SlidersHorizontal,
  sparkles: Sparkles,
  "square-code": SquareCode,
  target: Target,
  terminal: Terminal,
  "wand-sparkles": WandSparkles,
  workflow: Workflow,
  wrench: Wrench,
  zap: Zap,
};

/** 按 Client Scenes 下发的 Lucide canonical 名称加载图标，未知名称保留调用方语义回退。 */
export function ClientSceneLucideIcon({
  fallback,
  name,
  ...iconProps
}: ClientSceneLucideIconProps) {
  const normalizedName = name?.trim().toLowerCase();
  const Icon = normalizedName
    ? CLIENT_SCENE_LUCIDE_ICONS[normalizedName]
    : undefined;
  if (!normalizedName || !Icon) return fallback;

  return <Icon {...iconProps} data-client-scene-lucide-icon={normalizedName} />;
}
