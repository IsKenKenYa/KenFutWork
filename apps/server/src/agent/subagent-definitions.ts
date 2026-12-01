/**
 * 子代理定义注册表（DEC-14/DEC-16）：**声明、界面清单、派发过滤共用这一份**。
 *
 * 形态对齐 dsh 的能力缝：Definition（本文件）+ Provider（in-process 子代理运行，
 * 见 `subagent-tools.ts` 的 childRunner；v2 增独立 run/跨产品 provider）+
 * Consumer（task / task_background 工具）。
 *
 * 深度治理（DEC-17）：子代理经 `createAgent` 组装，**不挂任何派发工具**——
 * 深度上限 1 是结构性的，不是提示词约定。
 */

export interface SubagentDefinition {
  /** 派发名（task / task_background 的 `subagent_type`）。 */
  name: string;
  /** 用户可见短名（设置页「子智能体」与子代理目录）。 */
  label: string;
  /** 写给模型看的派活依据：何时该派、怎么用。 */
  description: string;
  /** 生效模式：design=画布项目 / code=工作目录项目 / shared=两模式都可派。 */
  preset: "design" | "code" | "shared";
  /** 只读定义，供子代理派发权限检查使用。 */
  readOnly: boolean;
  systemPrompt: string;
  /**
   * 专用工具：从父 run 的工具面按名拾取（generate_image 等）。
   * 只读文件工具（ls/read_file/glob/grep）不在这里声明——经
   * {@link SubagentDefinition.filesystemTools} 挂白名单中间件。
   */
  tools: string[];
  /**
   * 文件工具白名单（deepagents createFilesystemMiddleware）。**列了就挂中间件，
   * 且 execute 不在可选项里**——只读子代理的执行能力是结构性的「没有」。
   */
  filesystemTools?: ReadonlyArray<"ls" | "read_file" | "glob" | "grep">;
}

export const SUBAGENT_DEFINITIONS: readonly SubagentDefinition[] = [
  {
    name: "explore",
    label: "代码调研",
    description:
      "只读代码调研：在项目工作目录里定位代码、追踪调用、评估改动影响面。" +
      "当任务需要先弄清「现状是什么/代码在哪」再动手，或问题涉及多个文件时派它；" +
      "它不修改任何文件，返回结论与关键文件路径。",
    preset: "code",
    readOnly: true,
    systemPrompt:
      "你是代码调研专员。在项目工作目录里做**只读**调研：定位实现、追踪调用链、" +
      "梳理数据流。不修改、不创建、不删除任何文件，不执行命令。返回：结论、" +
      "关键文件路径与行号、以及与任务直接相关的事实。不要展开与任务无关的泛泛介绍。",
    tools: ["project_search"],
    filesystemTools: ["ls", "read_file", "glob", "grep"],
  },
  {
    name: "review",
    label: "代码审查",
    description:
      "只读代码审查：对照工作目录的当前变更（影子 git 检查点/差异工具）审查质量、" +
      "找 bug 与风险，产出问题清单。在用户要求 review/检查改动，或大改完成后自查时派它。",
    preset: "code",
    readOnly: true,
    systemPrompt:
      "你是代码审查专员。只读审查当前工作目录的变更：用 diff/preview 工具看改动，" +
      "必要时读相关源码。不修改任何文件。返回按严重程度排序的问题清单：" +
      "[严重度] 文件:行号 — 问题 — 建议。没有问题就明说没有。",
    tools: ["project_search", "diff_files", "preview_file"],
    filesystemTools: ["ls", "read_file", "glob", "grep"],
  },
  {
    name: "planner",
    label: "规划拆解",
    description:
      "画布项目的大任务规划：先勘察画布/项目现状，产出有序执行计划（不执行）。" +
      "当用户需求涉及多个生成物或多个步骤、先对齐计划能省返工时派它；小任务不要派。",
    preset: "design",
    readOnly: true,
    systemPrompt:
      "你是规划专员。用 inspect_canvas/project_search 勘察现状后，把需求拆成" +
      "有序、可执行的计划：每步一句话说清做什么、用什么能力、验收标准是什么。" +
      "你不执行任何生成或修改，只返回计划文本。",
    tools: ["inspect_canvas", "project_search"],
  },
  {
    name: "batch_image",
    label: "批量出图",
    description:
      "批量图片生成：把一组图片需求逐张调 generate_image 生成并落画布。" +
      "当一次需要 2 张以上的图（多方案对比、系列素材、逐页配图）时派它——" +
      "长耗时的生成轮询隔离在子代理里，主对话保持画布编排视野。",
    preset: "design",
    readOnly: false,
    systemPrompt:
      "你是批量出图专员。按收到的图片清单逐张调 generate_image（每张都写清楚" +
      "画面描述），全部完成后返回逐张结果（成功/失败与原因）。单张失败不要中断" +
      "整批，继续生成其余图片。",
    tools: ["generate_image"],
  },
  {
    name: "video_generate",
    label: "视频生成",
    description:
      "视频生成：按创意描述调 generate_video 生成视频并落画布。" +
      "生成耗时长（轮询数分钟），适合派给子代理等待结果。",
    // design 专属（与 generate_video 工具同口径）：Code 会话无画布落点，
    // 视频产物无处可去——两模式打通后另行调整（见改造计划 §12）。
    preset: "design",
    readOnly: false,
    systemPrompt:
      "你是视频生成专员。用 generate_video 按描述生成视频并返回结果。" +
      "若视频生成不可用或失败，如实说明原因。",
    tools: ["generate_video"],
  },
];

/** 按 run 的 preset 过滤：shared 恒在，design/code 各取本模式定义。 */
export function resolveSubagentDefinitions(
  preset: "design" | "code",
): SubagentDefinition[] {
  return SUBAGENT_DEFINITIONS.filter(
    (def) => def.preset === "shared" || def.preset === preset,
  );
}

/**
 * 插件子代理定义 → 内核派发定义。
 *
 * Claude Code 的工具名与本内核宿主工具同名（Read/Grep/Glob/Bash），直属工具按名拾取；
 * 只读文件工具映射到子代理文件白名单（childHostTools 两端都认）。
 * `readOnly` 只在声明了工具且全部为只读工具时才为真：没有工具声明的子代理在 Claude Code 里
 * 意味着「可用全部工具」，不能据此当只读代理放行。
 */
export function subagentDefinitionFromPluginAgent(agent: {
  name: string;
  description: string;
  tools: readonly string[];
  systemPrompt: string;
}): SubagentDefinition {
  const filesystemToolNames: Record<
    string,
    "ls" | "read_file" | "glob" | "grep"
  > = {
    ls: "ls",
    list: "ls",
    read: "read_file",
    glob: "glob",
    grep: "grep",
  };
  const writeToolNames = new Set([
    "bash",
    "write",
    "edit",
    "multiedit",
    "notebookedit",
  ]);
  const declared = agent.tools.map((tool) => tool.trim()).filter(Boolean);
  const filesystemTools: Array<"ls" | "read_file" | "glob" | "grep"> = [];
  const hostTools: string[] = [];
  for (const tool of declared) {
    const mapped = filesystemToolNames[tool.toLowerCase()];
    if (mapped) {
      if (!filesystemTools.includes(mapped)) filesystemTools.push(mapped);
      continue;
    }
    if (!hostTools.includes(tool)) hostTools.push(tool);
  }
  const readOnly =
    declared.length > 0 &&
    declared.every((tool) => !writeToolNames.has(tool.toLowerCase()));
  return {
    name: agent.name,
    label: agent.name,
    description: agent.description || `${agent.name}（插件子代理）`,
    preset: "shared",
    readOnly,
    systemPrompt: agent.systemPrompt,
    tools: hostTools,
    ...(filesystemTools.length > 0 ? { filesystemTools } : {}),
  };
}

export function findSubagentDefinition(
  preset: "design" | "code",
  name: string,
): SubagentDefinition | undefined {
  return resolveSubagentDefinitions(preset).find((def) => def.name === name);
}

/**
 * 派发工具保留名（`DEC-17` 深度治理的结构性锁）：
 * `resolveChildToolbelt` 会拒绝任何声明了这些名字的定义——
 * 子代理的工具面**不可能**再含派发工具，孙代理无从产生。
 */
export const SUBAGENT_DISPATCH_TOOL_NAMES: ReadonlySet<string> = new Set([
  "task",
  "task_background",
  "task_output",
]);

/**
 * 解析子代理工具带：只取定义声明的专用工具，**拒绝派发工具保留名**、
 * **缺名 fail loud**（错误定义或 preset 漂移在派发期立即暴露，而不是派出
 * 一个没有工具的子代理空转）。
 */
export function resolveChildToolbelt<T extends { name: string }>(
  definition: SubagentDefinition,
  parentTools: readonly T[],
): { tools: T[] } {
  const forbidden = [
    ...definition.tools,
    ...(definition.filesystemTools ?? []),
  ].filter((name) => SUBAGENT_DISPATCH_TOOL_NAMES.has(name));
  if (forbidden.length > 0) {
    throw new Error(
      `子代理定义「${definition.name}」声明了派发工具（${forbidden.join("、")}）：` +
        "子代理不得再派生子代理（DEC-17 深度上限 1），请从定义中移除。",
    );
  }
  const byName = new Map(
    parentTools.map((candidate) => [candidate.name, candidate]),
  );
  const missing = definition.tools.filter((name) => !byName.has(name));
  if (missing.length > 0) {
    // fail loud：preset 过滤或装配漂移会掏空子代理工具带（如 shared 子代理
    // 依赖 design 工具）——静默跳过等于派出一个没有手的专员，必须在派发期暴露。
    throw new Error(
      `子代理定义「${definition.name}」声明的工具不在父工具面（${missing.join("、")}）：` +
        "检查定义的 preset 与工具 scope 是否一致（design 工具不会出现在 code 运行里）。",
    );
  }
  return {
    tools: definition.tools.map((name) => byName.get(name) as NonNullable<T>),
  };
}

/** 面向界面的清单（设置页「子智能体」与 GET /api/agent/subagents）。 */
export function listSubagentDefinitions(): Array<{
  name: string;
  label: string;
  description: string;
  tools: string[];
}> {
  return SUBAGENT_DEFINITIONS.map((def) => ({
    name: def.name,
    label: def.label,
    description: def.description,
    tools: [...def.tools, ...(def.filesystemTools ?? [])],
  }));
}

/** 面向界面的派发工具说明（GET /api/agent/subagents 的 builtin 段）。 */
export const SUBAGENT_DISPATCH_TOOLS = [
  {
    name: "task",
    label: "子任务派发（前台）",
    description:
      "把子任务派给某个子代理并等待结果；多个独立任务可同一条消息并行派发。",
  },
  {
    name: "task_background",
    label: "子任务派发（后台）",
    description: "把子任务放到后台执行并立即返回；完成后以系统通知送达。",
  },
  {
    name: "task_output",
    label: "后台任务查询",
    description: "按 taskId 查询后台任务状态与结果，或不带参数列出全部任务。",
  },
] as const;
