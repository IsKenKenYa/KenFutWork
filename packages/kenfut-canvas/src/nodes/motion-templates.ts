export type MotionTemplateId =
  | "kinetic-title"
  | "product-launch"
  | "split-showcase"
  | "cinematic-intro"
  | "metric-card"
  | "lower-third";

export type MotionAspectRatio = "16:9" | "9:16" | "1:1";

export type MotionEasing = "ease-out" | "spring" | "linear";

export interface MotionConfig {
  templateId: MotionTemplateId;
  title: string;
  subtitle: string;
  kicker: string;
  metricValue?: string;
  durationSec: number;
  aspectRatio: MotionAspectRatio;
  bgColor: string;
  accentColor: string;
  textColor: string;
  easing: MotionEasing;
}

export interface MotionTemplateMeta {
  id: MotionTemplateId;
  name: string;
  summary: string;
  defaults: MotionConfig;
}

export interface MotionFrameState {
  /** 归一化原始进度 [0, 1] */
  rawProgress: number;
  /** 主入场缓动值（spring 下可能略大于 1） */
  enter: number;
  /** 主入场安全钳制值 [0, 1] */
  enterClamped: number;
  /** 副文案与细节错峰进度 [0, 1] */
  detail: number;
  /** 装饰线条/进度条/遮幅进度 [0, 1] */
  accent: number;
  /** 视觉素材缓推缩放 */
  mediaScale: number;
  /** 裁切揭示百分比 [0, 100] */
  clipRevealPct: number;
}

export const MOTION_MIN_DURATION_SEC = 2;
export const MOTION_MAX_DURATION_SEC = 15;

export const MOTION_ASPECT_RATIOS: readonly {
  value: MotionAspectRatio;
  label: string;
}[] = [
  { value: "16:9", label: "16:9 横屏" },
  { value: "9:16", label: "9:16 竖屏" },
  { value: "1:1", label: "1:1 方图" },
];

export const MOTION_EASINGS: readonly {
  value: MotionEasing;
  label: string;
}[] = [
  { value: "ease-out", label: "柔和减速" },
  { value: "spring", label: "弹性过冲" },
  { value: "linear", label: "匀速线性" },
];

export const DEFAULT_MOTION_TEMPLATE: MotionTemplateMeta = {
  id: "kinetic-title",
  name: "动态主标题",
  summary: "高对比大字逐行揭示与强调色横线推进",
  defaults: {
    templateId: "kinetic-title",
    title: "重新定义创作流",
    subtitle: "将创意、画面与动效编排在同一张画布",
    kicker: "OPEN MOTION",
    durationSec: 4,
    aspectRatio: "16:9",
    bgColor: "#14161b",
    accentColor: "#f59e0b",
    textColor: "#f5f3ee",
    easing: "ease-out",
  },
};

export const BUILTIN_MOTION_TEMPLATES: readonly MotionTemplateMeta[] = [
  DEFAULT_MOTION_TEMPLATE,
  {
    id: "product-launch",
    name: "产品发布舞台",
    summary: "中心光晕托举主视觉与底部参数条同步入场",
    defaults: {
      templateId: "product-launch",
      title: "极简手冲系列",
      subtitle: "温控精度提升至 0.5°C，晨间萃取更稳定",
      kicker: "NEW RELEASE",
      metricValue: "2026",
      durationSec: 5,
      aspectRatio: "16:9",
      bgColor: "#111318",
      accentColor: "#38bdf8",
      textColor: "#f8fafc",
      easing: "spring",
    },
  },
  {
    id: "split-showcase",
    name: "分屏视觉展台",
    summary: "左右分栏反向滑入，适合文案与视觉素材联动",
    defaults: {
      templateId: "split-showcase",
      title: "光影与构图",
      subtitle: "左侧叙事信息与右侧参考画面同步对齐",
      kicker: "CASE STUDY",
      durationSec: 4.5,
      aspectRatio: "16:9",
      bgColor: "#191512",
      accentColor: "#fb7185",
      textColor: "#f7f1ea",
      easing: "ease-out",
    },
  },
  {
    id: "cinematic-intro",
    name: "电影感片头",
    summary: "宽幅遮幅徐徐开启，配合缓慢推镜与纤细分割线",
    defaults: {
      templateId: "cinematic-intro",
      title: "夜行霓虹",
      subtitle: "第一幕 · 天台钟声",
      kicker: "PROLOGUE",
      durationSec: 6,
      aspectRatio: "16:9",
      bgColor: "#0c0d10",
      accentColor: "#e2b25c",
      textColor: "#f2eee6",
      easing: "ease-out",
    },
  },
  {
    id: "metric-card",
    name: "数据指标卡片",
    summary: "核心数字弹性放大与强调色进度条可视化",
    defaults: {
      templateId: "metric-card",
      title: "生成效率提升",
      subtitle: "从剧本拆解到片头成片的端到端耗时缩减",
      kicker: "KEY METRIC",
      metricValue: "+340%",
      durationSec: 4,
      aspectRatio: "16:9",
      bgColor: "#0f172a",
      accentColor: "#34d399",
      textColor: "#f1f5f9",
      easing: "spring",
    },
  },
  {
    id: "lower-third",
    name: "人物字幕条",
    summary: "广播级左下角信息条与强调色竖条滑入",
    defaults: {
      templateId: "lower-third",
      title: "林知夏",
      subtitle: "视觉导演 · 分镜与动态设计",
      kicker: "INTERVIEW",
      durationSec: 4,
      aspectRatio: "16:9",
      bgColor: "#18181b",
      accentColor: "#a78bfa",
      textColor: "#fafafa",
      easing: "ease-out",
    },
  },
];

export function isMotionTemplateId(value: unknown): value is MotionTemplateId {
  return BUILTIN_MOTION_TEMPLATES.some((tpl) => tpl.id === value);
}

export function getMotionTemplateMeta(
  templateId: MotionTemplateId,
): MotionTemplateMeta {
  return (
    BUILTIN_MOTION_TEMPLATES.find((tpl) => tpl.id === templateId) ??
    DEFAULT_MOTION_TEMPLATE
  );
}

export function isMotionAspectRatio(
  value: unknown,
): value is MotionAspectRatio {
  return value === "16:9" || value === "9:16" || value === "1:1";
}

export function isMotionEasing(value: unknown): value is MotionEasing {
  return value === "ease-out" || value === "spring" || value === "linear";
}

export function clampMotionDuration(value: unknown, fallback: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(
    MOTION_MAX_DURATION_SEC,
    Math.max(MOTION_MIN_DURATION_SEC, Number(numeric.toFixed(1))),
  );
}

export function clampMotionProgress(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return Math.min(1, Math.max(0, t));
}

function readColor(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)
    ? trimmed
    : fallback;
}

/** 从节点 params 解析完整动效配置，缺省字段回退到目标模板默认值。 */
export function resolveMotionConfig(
  params?: Record<string, unknown>,
  templateOverride?: MotionTemplateId,
): MotionConfig {
  const templateId = templateOverride
    ? templateOverride
    : isMotionTemplateId(params?.templateId)
      ? params.templateId
      : "kinetic-title";
  const defaults = getMotionTemplateMeta(templateId).defaults;
  const metricRaw =
    typeof params?.metricValue === "string"
      ? params.metricValue
      : defaults.metricValue;

  return {
    templateId,
    title: typeof params?.title === "string" ? params.title : defaults.title,
    subtitle:
      typeof params?.subtitle === "string"
        ? params.subtitle
        : defaults.subtitle,
    kicker:
      typeof params?.kicker === "string" ? params.kicker : defaults.kicker,
    ...(metricRaw !== undefined ? { metricValue: metricRaw } : {}),
    durationSec: clampMotionDuration(params?.durationSec, defaults.durationSec),
    aspectRatio: isMotionAspectRatio(params?.aspectRatio)
      ? params.aspectRatio
      : defaults.aspectRatio,
    bgColor: readColor(params?.bgColor, defaults.bgColor),
    accentColor: readColor(params?.accentColor, defaults.accentColor),
    textColor: readColor(params?.textColor, defaults.textColor),
    easing: isMotionEasing(params?.easing) ? params.easing : defaults.easing,
  };
}

/** 确定性缓动函数：输入归一化时间 t ∈ [0, 1]，返回插值进度。 */
export function evaluateMotionEasing(t: number, easing: MotionEasing): number {
  const clamped = clampMotionProgress(t);
  if (clamped === 0) return 0;
  if (clamped === 1) return 1;

  if (easing === "linear") {
    return clamped;
  }
  if (easing === "ease-out") {
    return 1 - (1 - clamped) ** 3;
  }

  // 阻尼弹簧近似：起步迅捷，约 0.45 处轻微过冲后平稳收敛至 1。
  const decay = Math.exp(-6.5 * clamped);
  return 1 - decay * Math.cos(Math.PI * 2.5 * clamped);
}

/** 计算给定归一化时间轴进度下的确定性动效帧状态，供舞台渲染与离屏截图复用。 */
export function evaluateMotionFrame(
  progress: number,
  config: Pick<MotionConfig, "easing">,
): MotionFrameState {
  const rawProgress = clampMotionProgress(progress);
  const enterPhase = clampMotionProgress(rawProgress / 0.42);
  const detailPhase = clampMotionProgress((rawProgress - 0.16) / 0.46);
  const accentPhase = clampMotionProgress((rawProgress - 0.08) / 0.62);

  const enter = evaluateMotionEasing(enterPhase, config.easing);
  const enterClamped = clampMotionProgress(enter);
  const detail = clampMotionProgress(
    evaluateMotionEasing(detailPhase, "ease-out"),
  );
  const accent = clampMotionProgress(
    evaluateMotionEasing(accentPhase, "ease-out"),
  );

  return {
    rawProgress,
    enter,
    enterClamped,
    detail,
    accent,
    mediaScale: 1.08 - 0.08 * rawProgress,
    clipRevealPct: Math.round(enterClamped * 1000) / 10,
  };
}

export function getMotionCanvasDimensions(aspectRatio: MotionAspectRatio): {
  width: number;
  height: number;
} {
  if (aspectRatio === "9:16") return { width: 360, height: 640 };
  if (aspectRatio === "1:1") return { width: 480, height: 480 };
  return { width: 640, height: 360 };
}

/** 生成结构化 Motion.md 动效配方，便于复制给 AI Agent 二次迭代。 */
export function buildMotionMarkdownRecipe(
  config: MotionConfig,
  title?: string,
): string {
  const template = getMotionTemplateMeta(config.templateId);
  const heading = title?.trim() || config.title.trim() || template.name;
  const duration = clampMotionDuration(
    config.durationSec,
    template.defaults.durationSec,
  );
  const tEnter = (duration * 0.42).toFixed(2);
  const tDetail = (duration * 0.62).toFixed(2);
  const tAccent = (duration * 0.7).toFixed(2);
  const tEnd = duration.toFixed(2);
  const metricLine = config.metricValue?.trim()
    ? `| 核心指标 | ${config.metricValue.trim()} |\n`
    : "";

  return [
    `# Motion Recipe: ${heading}`,
    "",
    `> 模板：${template.name}（\`${template.id}\`）— ${template.summary}`,
    "",
    "## 场景参数",
    "| 参数 | 数值 |",
    "| --- | --- |",
    `| templateId | \`${config.templateId}\` |`,
    `| 画幅比例 | \`${config.aspectRatio}\` |`,
    `| 总时长 | \`${duration.toFixed(1)}s\` |`,
    `| 缓动曲线 | \`${config.easing}\` |`,
    "",
    "## 品牌配色",
    "| 令牌 | 色值 |",
    "| --- | --- |",
    `| bgColor | \`${config.bgColor}\` |`,
    `| accentColor | \`${config.accentColor}\` |`,
    `| textColor | \`${config.textColor}\` |`,
    "",
    "## 文案槽位",
    "| 槽位 | 内容 |",
    "| --- | --- |",
    `| 角标 (kicker) | ${config.kicker || "（空）"} |`,
    `| 主标题 (title) | ${config.title || "（空）"} |`,
    `| 副标题 (subtitle) | ${config.subtitle || "（空）"} |`,
    ...(metricLine ? [metricLine.trimEnd()] : []),
    "",
    "## 时间轴节拍",
    `- \`0.00s - ${tEnter}s\`：主视觉与主标题按 \`${config.easing}\` 曲线入场`,
    `- \`${(duration * 0.16).toFixed(2)}s - ${tDetail}s\`：副标题与辅助信息错峰淡入`,
    `- \`${(duration * 0.08).toFixed(2)}s - ${tAccent}s\`：强调色线条/进度条/遮幅推进到位`,
    `- \`${tAccent}s - ${tEnd}s\`：稳定展示尾帧并保持柔和推镜缩放（1.08 -> 1.00）`,
    "",
    "## Agent 迭代提示",
    `通过 \`invoke_node_tool(toolName="set_motion")\` 可直接覆盖 \`templateId\`、\`title\`、\`subtitle\`、\`kicker\`、\`metricValue\`、\`durationSec\`、\`aspectRatio\`、\`easing\` 与三项色值`,
  ].join("\n");
}
