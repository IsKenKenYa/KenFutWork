/**
 * Computer Use 工具面（ctx.tools 注册，scope: "shared"）。
 *
 * 命名 `mcp__computer-use__<action>`：与已照搬的 zcode CUA 渲染链解析约定
 * 一致（`isZCodeCuaToolName` 按名包含 computer-use 命中，连续行自动聚合成
 * 贴底操作组）。Task审批按实际副作用声明：只读发现为read，输入/拉起为execute。
 *
 * 安装市场 bundle 后 code/design 两种 preset 均可见；主 Run 与子代理的隔离
 * 由 plugin 执行包装和 active-runs 绑定负责。
 *
 * 用法纪律写进工具描述（不注入独立技能文件）：
 * - **a11y 优先**：get_app_state 的文本树是主观察方式，坐标/截图是兜底；
 * - **observe → act → observe**：动作后重新观察确认效果；
 * - **元素索引优先于坐标**；坐标只能引用最近一帧截图。
 */

import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import type { CuDeliveryMode, CuInputAction } from "./executor.js";
import type {
  CuRequestContext,
  CuToolResult,
  createComputerUseService,
  RawTarget,
} from "./service.js";
import { parseTarget } from "./target.js";

export const CU_TOOL_PREFIX = "mcp__computer-use__";

/** 市场门控 bundle 的产品 id（plugins/computer-use/）。 */
export const CU_BUNDLE_ID = "kenfutwork-computer-use";

export interface CuGateVerdict {
  ok: boolean;
  code?: "plugins_unavailable" | "not_installed" | "disabled" | "error";
  message?: string;
}

export interface CuToolDeps {
  backends?: {
    list(context: ToolExecutionContext): Promise<CuToolResult>;
    select(id: string, context: ToolExecutionContext): Promise<CuToolResult>;
  };
  defaultDeliveryMode?: () => CuDeliveryMode;
  service: Pick<
    ReturnType<typeof createComputerUseService>,
    | "requestAccess"
    | "listApps"
    | "listWindows"
    | "getState"
    | "screenshot"
    | "click"
    | "typeText"
    | "readClipboard"
    | "writeClipboard"
    | "stop"
    | "listDisplays"
    | "perform"
    | "setValue"
    | "invokeMenu"
    | "zoom"
    | "verifyState"
    | "runSteps"
    | "runScript"
    | "setCursorOverlay"
  >;
  /** 安装态门控（市场 bundle 未安装/停用时拒绝并指路，不摆空壳）。 */
  gate: () => Promise<CuGateVerdict>;
}

const runIdOf = (execCtx: ToolExecutionContext): string => execCtx.runId ?? "";

function projectResult(name: string, result: CuToolResult): CuToolResult {
  const error = result.structuredContent?.error as
    | Record<string, unknown>
    | undefined;
  const structured = { ...result.structuredContent };
  const app =
    structured.app &&
    typeof structured.app === "object" &&
    !Array.isArray(structured.app)
      ? (structured.app as Record<string, unknown>)
      : undefined;
  const bundleId = app?.bundle_id ?? app?.bundleId;
  const image = structured.image as Record<string, unknown> | undefined;
  if (image) {
    const { data: _data, ...metadata } = image;
    structured.image = metadata;
  }
  return {
    ...result,
    canonicalOutput: {
      content: result.content,
      ...(result.isError !== undefined ? { isError: result.isError } : {}),
      ...(result.structuredContent
        ? { structuredContent: result.structuredContent }
        : {}),
    },
    modelContent: [
      ...result.content.map((block) =>
        block.type === "image"
          ? {
              type: "image" as const,
              source_type: "base64" as const,
              mime_type: block.mimeType,
              data: block.data,
            }
          : block,
      ),
      ...(result.structuredContent
        ? [{ type: "text" as const, text: JSON.stringify(structured) }]
        : []),
    ],
    display: {
      kind: "cua",
      schemaVersion: 1,
      toolName: name,
      // 仅来自已确认的后端结果；空locators显式阻止原renderer回退到模型app参数。
      targetApp: {
        schemaVersion: 1,
        ...(typeof app?.name === "string"
          ? { displayName: app.name.slice(0, 512) }
          : {}),
        iconLocators:
          typeof bundleId === "string" &&
          bundleId.length <= 255 &&
          /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(bundleId)
            ? [{ kind: "darwin-bundle-id", value: bundleId }]
            : [],
      },
      status: result.isError ? "failed" : "success",
      text: result.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n"),
      structuredContent: JSON.stringify(structured),
      media: result.content
        .filter((block) => block.type === "image")
        .map((block) => ({ mimeType: block.mimeType, data: block.data })),
      ...(typeof error?.code === "string" ? { errorCode: error.code } : {}),
      ...(error?.suggested_action && typeof error.suggested_action === "string"
        ? { suggestedAction: error.suggested_action }
        : typeof structured.hint === "string"
          ? { suggestedAction: structured.hint }
          : {}),
      ...(typeof structured.effect === "string"
        ? { effect: structured.effect }
        : {}),
      ...(typeof structured.route === "string"
        ? { route: structured.route }
        : {}),
      ...(typeof (structured.delivery as { mode?: unknown } | undefined)
        ?.mode === "string"
        ? {
            deliveryMode: (structured.delivery as { mode: string }).mode,
          }
        : {}),
    },
  };
}

async function guarded(
  deps: CuToolDeps,
  run: () => Promise<CuToolResult>,
): Promise<CuToolResult> {
  const gate = await deps.gate();
  if (!gate.ok) {
    return {
      content: [
        {
          type: "text",
          text: `${gate.message ?? "Computer Use 插件当前不可用。"}（plugin_disabled）`,
        },
      ],
      isError: true,
      structuredContent: {
        error: {
          code: "plugin_disabled",
          suggested_action: gate.message ?? "",
        },
      },
    };
  }
  return await run();
}

const APP_REF_SCHEMA = {
  anyOf: [
    { type: "string", description: "bundle id（如 com.apple.calculator）" },
    {
      type: "object",
      description:
        "应用引用：name（显示名，须与 OS 列出的完全一致）/ bundleId / pid 之一，可加 windowId 钉住单窗口",
      properties: {
        name: { type: "string" },
        bundleId: { type: "string" },
        pid: { type: "number" },
        windowId: { type: "number" },
        displayId: {
          type: "string",
          description:
            "整屏目标：单独指定list_displays返回的id，不能与应用标识混用",
        },
      },
    },
  ],
};

const TARGET_SCHEMA = {
  anyOf: [
    {
      type: "object",
      description: "元素索引（首选）：取自最近一次 get_app_state 的树",
      properties: {
        type: { type: "string", enum: ["element"] },
        index: { type: "number" },
      },
      required: ["type", "index"],
    },
    {
      type: "object",
      description:
        "屏幕坐标（兜底）：只能引用最近一次 screenshot/get_app_state 返回的帧；需指明来源帧时带 frameId",
      properties: {
        type: { type: "string", enum: ["coordinate"] },
        x: { type: "number" },
        y: { type: "number" },
        frameId: { type: "string" },
      },
      required: ["type", "x", "y"],
    },
  ],
};

export function createComputerUseTools(deps: CuToolDeps): ToolDefinition[] {
  const defaultDeliveryMode = (): CuDeliveryMode =>
    deps.defaultDeliveryMode?.() ?? "background";
  const resolveDeliveryMode = (value: unknown): CuDeliveryMode =>
    value === "foreground" || value === "background"
      ? value
      : defaultDeliveryMode();

  const tools: ToolDefinition[] = [
    {
      name: `${CU_TOOL_PREFIX}request_access`,
      access: "read",
      description:
        "检查 Computer Use 权限（辅助功能/屏幕录制/自动化）状态并返回引导。首次使用桌面控制前先调用它；permissionStatus 为 denied 时按提示去系统设置授权；pending 为 true 表示仍有未授予项，稍后再次调用（不要结束回合）。",
      scope: "shared",
      parameters: { type: "object", properties: {} },
      execute: async (_args, execCtx) =>
        guarded(deps, () => deps.service.requestAccess(execCtx)),
    },
    {
      name: `${CU_TOOL_PREFIX}list_apps`,
      access: "read",
      description:
        "列出当前运行的应用（pid/bundle_id/名称/是否活跃）。要操作某个应用前先看它的准确标识——显示名必须逐字复制 OS 列出的名字，不要翻译或简写。",
      scope: "shared",
      parameters: { type: "object", properties: {} },
      execute: async (_args, execCtx) =>
        guarded(deps, () => deps.service.listApps(execCtx)),
    },
    {
      name: `${CU_TOOL_PREFIX}list_windows`,
      access: "read",
      description:
        "列出某应用的窗口（window_id/标题/subrole/main/focused）。多窗口应用要先选窗口；没有 subrole 的行是合成表面，不可绑定。",
      scope: "shared",
      parameters: {
        type: "object",
        properties: { app: APP_REF_SCHEMA },
        required: ["app"],
      },
      execute: async (args, execCtx) =>
        guarded(deps, () => deps.service.listWindows(args.app, execCtx)),
    },
    {
      name: `${CU_TOOL_PREFIX}get_app_state`,
      description:
        '观察应用的无障碍树与快照（首选纯文本观察，返回 element_index、snapshot_id 与 ui_tree_revision）。支持 query 关键词过滤与 since 差量对比（如 since:"latest"），include_screenshot=true 时附带窗口截图。',
      scope: "shared",
      parameters: {
        type: "object",
        properties: {
          app: APP_REF_SCHEMA,
          include_screenshot: { type: "boolean" },
          query: {
            type: "string",
            description: "按标签/值过滤元素（不区分大小写，可用 a|b 匹配多词）",
          },
          since: {
            type: "string",
            description:
              '差量对比：传 "latest" 或上次 snapshot_id，只返回变化行',
          },
          max_elements: { type: "integer", minimum: 1 },
          max_depth: { type: "integer", minimum: 1 },
          max_dimension: { type: "integer", minimum: 1 },
        },
        required: ["app"],
      },
      execute: async (args, execCtx) =>
        guarded(deps, () =>
          deps.service.getState(
            args.app,
            {
              includeScreenshot: args.include_screenshot === true,
              ...(typeof args.query === "string" ? { query: args.query } : {}),
              ...(typeof args.since === "string" ? { since: args.since } : {}),
              ...(typeof args.max_elements === "number"
                ? { maxElements: args.max_elements }
                : {}),
              ...(typeof args.max_depth === "number"
                ? { maxDepth: args.max_depth }
                : {}),
              ...(typeof args.max_dimension === "number"
                ? { maxDimension: args.max_dimension }
                : {}),
            },
            execCtx,
          ),
        ),
    },
    {
      name: `${CU_TOOL_PREFIX}screenshot`,
      description:
        "截取目标应用当前窗口的截图（视觉兜底：a11y 树看不到的自绘/画布内容才用它）。返回帧的 frameId 与边界；坐标动作只能引用最近一帧。",
      scope: "shared",
      parameters: {
        type: "object",
        properties: { app: APP_REF_SCHEMA },
        required: ["app"],
      },
      execute: async (args, execCtx) =>
        guarded(deps, () => deps.service.screenshot(args.app, execCtx)),
    },
    {
      name: `${CU_TOOL_PREFIX}click`,
      description:
        '点击元素（首选索引寻址或 element_token）或坐标。默认后台静默投递（delivery_mode="background"），不抢占用户焦点；确认界面忽略后台输入时才显式切到 "foreground"。返回 effect 与 hint 提示。',
      scope: "shared",
      parameters: {
        type: "object",
        properties: {
          app: APP_REF_SCHEMA,
          target: TARGET_SCHEMA,
          click_count: {
            type: "integer",
            enum: [1, 2],
            description: "默认 1；2=双击",
          },
          button: { type: "string", enum: ["left", "right", "middle"] },
          delivery_mode: {
            type: "string",
            enum: ["background", "foreground"],
            description: "默认 background（后台静默不抢焦点）",
          },
          from_zoom: {
            type: "boolean",
            description: "坐标来自最近 zoom 放大截图时设为 true",
          },
          element_token: { type: "string" },
          ui_tree_revision: { type: "integer", minimum: 0 },
          modifier: { type: "array", items: { type: "string" } },
        },
        required: ["app", "target"],
      },
      execute: async (args, execCtx) =>
        guarded(deps, () => {
          const deliveryMode = resolveDeliveryMode(args.delivery_mode);
          const fromZoom = args.from_zoom === true;
          const modifiers = Array.isArray(args.modifier)
            ? args.modifier.filter((v): v is string => typeof v === "string")
            : undefined;
          const clickCtx: CuRequestContext = {
            ...execCtx,
            deliveryMode,
            ...(fromZoom ? { fromZoom } : {}),
            ...(typeof args.element_token === "string"
              ? { elementToken: args.element_token }
              : {}),
            ...(typeof args.ui_tree_revision === "number"
              ? { uiTreeRevision: args.ui_tree_revision }
              : {}),
          };
          return args.click_count === 2 ||
            args.button === "right" ||
            args.button === "middle" ||
            fromZoom ||
            modifiers?.length
            ? deps.service.perform!(
                args.app,
                {
                  kind: "click",
                  target: parseTarget(args.target),
                  button:
                    args.button === "right" || args.button === "middle"
                      ? args.button
                      : "left",
                  count: args.click_count === 2 ? 2 : 1,
                  deliveryMode,
                  ...(fromZoom ? { fromZoom } : {}),
                  ...(modifiers?.length ? { modifiers } : {}),
                },
                runIdOf(execCtx),
                clickCtx,
              )
            : deps.service.click(
                args.app,
                args.target as RawTarget,
                runIdOf(execCtx),
                clickCtx,
              );
        }),
    },
    {
      name: `${CU_TOOL_PREFIX}type`,
      description:
        '向目标输入文本（优先通过无障碍选中文本插入，默认 delivery_mode="background" 不抢焦点）。需在输入框整段替换值时优先使用 set_value。',
      scope: "shared",
      parameters: {
        type: "object",
        properties: {
          app: APP_REF_SCHEMA,
          text: { type: "string" },
          target: TARGET_SCHEMA,
          delivery_mode: {
            type: "string",
            enum: ["background", "foreground"],
          },
          element_token: { type: "string" },
          ui_tree_revision: { type: "integer", minimum: 0 },
        },
        required: ["app", "text"],
      },
      execute: async (args, execCtx) =>
        guarded(deps, () =>
          deps.service.typeText(
            args.app,
            String(args.text ?? ""),
            args.target as RawTarget | undefined,
            runIdOf(execCtx),
            {
              ...execCtx,
              deliveryMode: resolveDeliveryMode(args.delivery_mode),
              ...(typeof args.element_token === "string"
                ? { elementToken: args.element_token }
                : {}),
              ...(typeof args.ui_tree_revision === "number"
                ? { uiTreeRevision: args.ui_tree_revision }
                : {}),
            },
          ),
        ),
    },
    {
      name: `${CU_TOOL_PREFIX}clipboard_read`,
      access: "read",
      description:
        "读取系统剪贴板文本。内容可能包含用户隐私，只在任务确实需要时调用。",
      scope: "shared",
      parameters: { type: "object", properties: {} },
      execute: async (_args, execCtx) =>
        guarded(deps, () => deps.service.readClipboard(execCtx)),
    },
    {
      name: `${CU_TOOL_PREFIX}clipboard_write`,
      description: "把文本写入系统剪贴板，覆盖用户原有剪贴板内容。",
      scope: "shared",
      parameters: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
      execute: async (args, execCtx) =>
        guarded(deps, () =>
          deps.service.writeClipboard(
            String(args.text ?? ""),
            runIdOf(execCtx),
            execCtx,
          ),
        ),
    },
    {
      name: `${CU_TOOL_PREFIX}stop_computer_control`,
      description:
        "停止桌面控制并释放租约（kill switch）。任务完成、用户要求停止、或遇到不可重试错误时立即调用。",
      scope: "shared",
      parameters: { type: "object", properties: {} },
      execute: async (_args, execCtx) =>
        guarded(deps, () => deps.service.stop(runIdOf(execCtx))),
    },
  ];
  const inputTool = (
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    action: (args: Record<string, unknown>) => CuInputAction,
  ): ToolDefinition => ({
    name: `${CU_TOOL_PREFIX}${name}`,
    scope: "shared",
    description,
    parameters: {
      type: "object",
      properties: { app: APP_REF_SCHEMA, ...properties },
      required: ["app", ...required],
    },
    execute: async (args, context) =>
      guarded(deps, async () => {
        if (!deps.service.perform) throw new Error("后端不支持完整输入原语");
        return deps.service.perform(
          args.app,
          action(args),
          runIdOf(context),
          context,
        );
      }),
  });
  tools.push({
    name: `${CU_TOOL_PREFIX}list_displays`,
    access: "read",
    description:
      "发现全部显示器：返回全局逻辑边界（可能为负）、缩放比例和主屏标识。",
    scope: "shared",
    parameters: { type: "object", properties: {} },
    execute: async (_args, context) =>
      guarded(deps, () => deps.service.listDisplays!(context)),
  });
  tools.push(
    inputTool(
      "mouse_move",
      "把代理或系统指针移动到目标坐标。",
      {
        target: TARGET_SCHEMA,
        delivery_mode: { type: "string", enum: ["background", "foreground"] },
      },
      ["target"],
      (args) => ({
        kind: "move",
        target: parseTarget(args.target),
        deliveryMode: resolveDeliveryMode(args.delivery_mode),
      }),
    ),
  );
  tools.push(
    inputTool(
      "drag",
      "在两个坐标间拖拽；完成或取消时释放按钮。",
      {
        from: TARGET_SCHEMA,
        to: TARGET_SCHEMA,
        delivery_mode: { type: "string", enum: ["background", "foreground"] },
        from_zoom: { type: "boolean" },
      },
      ["from", "to"],
      (args) => ({
        kind: "drag",
        from: parseTarget(args.from),
        to: parseTarget(args.to),
        deliveryMode: resolveDeliveryMode(args.delivery_mode),
        ...(args.from_zoom === true ? { fromZoom: true } : {}),
      }),
    ),
  );
  tools.push(
    inputTool(
      "scroll",
      "滚动目标窗口；默认后台投递不抢焦点。",
      {
        direction: { type: "string", enum: ["up", "down", "left", "right"] },
        amount: { type: "integer", minimum: 1 },
        target: TARGET_SCHEMA,
        delivery_mode: { type: "string", enum: ["background", "foreground"] },
      },
      ["direction", "amount"],
      (args) => {
        if (
          !["up", "down", "left", "right"].includes(String(args.direction)) ||
          !Number.isSafeInteger(args.amount) ||
          Number(args.amount) <= 0
        )
          throw new Error("滚动需要合法方向和正整数步数");
        return {
          kind: "scroll",
          direction: args.direction as "up" | "down" | "left" | "right",
          amount: Number(args.amount),
          ...(args.target ? { target: parseTarget(args.target) } : {}),
          deliveryMode: resolveDeliveryMode(args.delivery_mode),
        };
      },
    ),
  );
  tools.push(
    inputTool(
      "key",
      "按下并释放按键或组合键；例如 [cmd, a]、[ctrl, shift, s]、[return]。",
      {
        keys: {
          type: "array",
          items: { type: "string", minLength: 1 },
          minItems: 1,
        },
        delivery_mode: { type: "string", enum: ["background", "foreground"] },
      },
      ["keys"],
      (args) => {
        if (
          !Array.isArray(args.keys) ||
          !args.keys.length ||
          !args.keys.every((key) => typeof key === "string" && key.length)
        )
          throw new Error("keys 必须是非空按键列表");
        return {
          kind: "keys",
          keys: args.keys,
          deliveryMode: resolveDeliveryMode(args.delivery_mode),
        };
      },
    ),
  );
  tools.push(
    inputTool(
      "focus_window",
      "按应用和windowId激活目标窗口；使用list_windows返回的标识。",
      {},
      [],
      () => ({ kind: "focus" }),
    ),
  );
  tools.push({
    name: `${CU_TOOL_PREFIX}set_value`,
    description:
      "直接设置表单控件值（文本框、下拉选择器、滑块等），并通过回读区分已提交（committed）与未验证状态。",
    scope: "shared",
    parameters: {
      type: "object",
      properties: {
        app: APP_REF_SCHEMA,
        target: TARGET_SCHEMA,
        element_token: { type: "string" },
        value: { type: "string" },
        ui_tree_revision: { type: "integer", minimum: 0 },
      },
      required: ["app", "value"],
    },
    execute: async (args, context) =>
      guarded(deps, () => {
        if (!deps.service.setValue) throw new Error("后端不支持 set_value");
        return deps.service.setValue(
          args.app,
          {
            target: args.target as RawTarget | undefined,
            ...(typeof args.element_token === "string"
              ? { elementToken: args.element_token }
              : {}),
            value: String(args.value ?? ""),
            ...(typeof args.ui_tree_revision === "number"
              ? { uiTreeRevision: args.ui_tree_revision }
              : {}),
          },
          runIdOf(context),
          context,
        );
      }),
  });
  tools.push({
    name: `${CU_TOOL_PREFIX}invoke_menu`,
    description:
      '逐级解析并触发原生应用菜单项（如 ["文件", "另存为..."]），不猜屏幕像素坐标。',
    scope: "shared",
    parameters: {
      type: "object",
      properties: {
        app: APP_REF_SCHEMA,
        path: {
          type: "array",
          items: { type: "string", minLength: 1 },
          minItems: 1,
          maxItems: 16,
        },
        delivery_mode: { type: "string", enum: ["background", "foreground"] },
      },
      required: ["app", "path"],
    },
    execute: async (args, context) =>
      guarded(deps, () => {
        if (!deps.service.invokeMenu) throw new Error("后端不支持 invoke_menu");
        if (
          !Array.isArray(args.path) ||
          !args.path.length ||
          !args.path.every((s) => typeof s === "string" && s.length > 0)
        ) {
          throw new Error("path 必须是非空菜单标签数组");
        }
        return deps.service.invokeMenu(
          args.app,
          {
            path: args.path,
            ...(args.delivery_mode === "foreground" ||
            args.delivery_mode === "background"
              ? { deliveryMode: args.delivery_mode }
              : defaultDeliveryMode() !== "background"
                ? { deliveryMode: defaultDeliveryMode() }
                : {}),
          },
          runIdOf(context),
          context,
        );
      }),
  });
  tools.push({
    name: `${CU_TOOL_PREFIX}zoom`,
    access: "read",
    description:
      "对窗口局部区域 (x1,y1)-(x2,y2) 进行放大裁切截图，便于精准识别小按钮后再用 from_zoom=true 点击。",
    scope: "shared",
    parameters: {
      type: "object",
      properties: {
        app: APP_REF_SCHEMA,
        x1: { type: "number" },
        y1: { type: "number" },
        x2: { type: "number" },
        y2: { type: "number" },
      },
      required: ["app", "x1", "y1", "x2", "y2"],
    },
    execute: async (args, context) =>
      guarded(deps, () => {
        if (!deps.service.zoom) throw new Error("后端不支持 zoom");
        return deps.service.zoom(
          args.app,
          {
            x1: Number(args.x1),
            y1: Number(args.y1),
            x2: Number(args.x2),
            y2: Number(args.y2),
          },
          runIdOf(context),
          context,
        );
      }),
  });
  tools.push({
    name: `${CU_TOOL_PREFIX}verify_state`,
    access: "read",
    description:
      "基于确定性断言（窗口标题/边界、控件存在/启用/值匹配等）校验目标窗口状态，并返回结构化证据。",
    scope: "shared",
    parameters: {
      type: "object",
      properties: {
        app: APP_REF_SCHEMA,
        expect: {
          type: "array",
          items: { type: "object" },
          minItems: 1,
          maxItems: 8,
        },
        include_screenshot: { type: "boolean" },
      },
      required: ["app", "expect"],
    },
    execute: async (args, context) =>
      guarded(deps, () => {
        if (!deps.service.verifyState)
          throw new Error("后端不支持 verify_state");
        if (!Array.isArray(args.expect) || !args.expect.length) {
          throw new Error("expect 至少需要一条状态断言");
        }
        return deps.service.verifyState(
          args.app,
          {
            expect: args.expect as Array<Record<string, unknown>>,
            ...(typeof args.include_screenshot === "boolean"
              ? { includeScreenshot: args.include_screenshot }
              : {}),
          },
          runIdOf(context),
          context,
        );
      }),
  });
  tools.push({
    name: `${CU_TOOL_PREFIX}run_steps`,
    description:
      "在单次调用内按顺序执行多步连续动作（支持 wait_for/expect 检查及 observe 末尾差量观察），减少多轮往返延迟。",
    scope: "shared",
    parameters: {
      type: "object",
      properties: {
        app: APP_REF_SCHEMA,
        steps: {
          type: "array",
          items: { type: "object" },
          minItems: 1,
          maxItems: 64,
        },
        delay_ms: { type: "integer", minimum: 0, maximum: 2000 },
        delivery_mode: { type: "string", enum: ["background", "foreground"] },
        foreground_fallback: { type: "boolean" },
        observe: { type: "object" },
      },
      required: ["steps"],
    },
    execute: async (args, context) =>
      guarded(deps, () => {
        if (!deps.service.runSteps) throw new Error("后端不支持 run_steps");
        if (!Array.isArray(args.steps) || !args.steps.length) {
          throw new Error("steps 至少需要一个动作步骤");
        }
        return deps.service.runSteps(
          args.app,
          {
            steps: args.steps as Array<Record<string, unknown>>,
            ...(typeof args.delay_ms === "number"
              ? { delayMs: args.delay_ms }
              : {}),
            ...(args.delivery_mode === "foreground" ||
            args.delivery_mode === "background"
              ? { deliveryMode: args.delivery_mode }
              : defaultDeliveryMode() !== "background"
                ? { deliveryMode: defaultDeliveryMode() }
                : {}),
            ...(typeof args.foreground_fallback === "boolean"
              ? { foregroundFallback: args.foreground_fallback }
              : {}),
            ...(args.observe && typeof args.observe === "object"
              ? { observe: args.observe as Record<string, unknown> }
              : {}),
          },
          runIdOf(context),
          context,
        );
      }),
  });
  tools.push({
    name: `${CU_TOOL_PREFIX}run_script`,
    description:
      "在沙箱 JS 引擎内单次运行包含循环、条件与状态校验的自动化脚本（通过内置 cua API 驱动窗口）。",
    scope: "shared",
    parameters: {
      type: "object",
      properties: {
        script: { type: "string", minLength: 1 },
        max_calls: { type: "integer", minimum: 1, maximum: 500 },
        timeout_ms: { type: "integer", minimum: 100, maximum: 120000 },
      },
      required: ["script"],
    },
    execute: async (args, context) =>
      guarded(deps, () => {
        if (!deps.service.runScript) throw new Error("后端不支持 run_script");
        return deps.service.runScript(
          {
            script: String(args.script ?? ""),
            ...(typeof args.max_calls === "number"
              ? { maxCalls: args.max_calls }
              : {}),
            ...(typeof args.timeout_ms === "number"
              ? { timeoutMs: args.timeout_ms }
              : {}),
          },
          runIdOf(context),
          context,
        );
      }),
  });
  tools.push({
    name: `${CU_TOOL_PREFIX}set_agent_cursor`,
    description: "开启或隐藏当前会话的桌面 Agent 光标指示叠加层。",
    scope: "shared",
    parameters: {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
      },
      required: ["enabled"],
    },
    execute: async (args, context) =>
      guarded(deps, () => {
        if (!deps.service.setCursorOverlay)
          throw new Error("后端不支持光标控制");
        return deps.service.setCursorOverlay(
          { enabled: args.enabled === true },
          runIdOf(context),
          context,
        );
      }),
  });
  const backends = deps.backends;
  if (backends) {
    tools.push({
      name: `${CU_TOOL_PREFIX}list_backends`,
      access: "read",
      description:
        "列出实际已装配的桌面后端；外部MCP引用原库存连接，不复制启动配置。",
      scope: "shared",
      parameters: { type: "object", properties: {} },
      execute: async (_args, context) =>
        guarded(deps, () => backends.list(context)),
    });
    tools.push({
      name: `${CU_TOOL_PREFIX}select_backend`,
      description:
        "选择list_backends给出的桌面实现。输入进行中或其它Run持有控制权时拒绝；切换后必须重新观察，旧帧不能复用。",
      scope: "shared",
      parameters: {
        type: "object",
        properties: { id: { type: "string", minLength: 1 } },
        required: ["id"],
      },
      execute: async (args, context) =>
        guarded(deps, () => backends.select(String(args.id ?? ""), context)),
    });
  }
  return tools.map((definition) => ({
    ...definition,
    exposure: "deferred",
    access: definition.access ?? "execute",
    projectArguments: (args) =>
      definition.name === `${CU_TOOL_PREFIX}key` &&
      Array.isArray(args.keys) &&
      args.keys.every((key) => typeof key === "string")
        ? { ...args, key: args.keys.join("+") }
        : args,
    execute: async (args, context) => {
      if (!context.runId || (context.delegationDepth ?? 0) > 0)
        return {
          isError: true,
          content: [{ type: "text", text: "桌面控制需要可信主Run上下文" }],
          structuredContent: { error: { code: "context_required" } },
        };
      try {
        return projectResult(
          definition.name,
          (await definition.execute(args, context)) as CuToolResult,
        );
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: error instanceof Error ? error.message : String(error),
            },
          ],
          structuredContent: {
            error: { code: "invalid_target", actionSent: false },
          },
        };
      }
    },
  }));
}
