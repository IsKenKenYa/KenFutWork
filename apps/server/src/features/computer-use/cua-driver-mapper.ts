import type { AxNode } from "./ax-tree.js";
import type {
  CuaDriverContentBlock,
  CuaRawToolResult,
} from "./cua-driver-client.js";
import type {
  CuAccessStatus,
  CuActionResult,
  CuAppInfo,
  CuEffectStatus,
  CuTreeLimits,
  CuWindowRow,
} from "./executor.js";

const EFFECTS = new Set<CuEffectStatus>([
  "confirmed",
  "partial",
  "unverifiable",
  "suspected_noop",
  "refused",
]);

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function extractTextBlocks(
  content: CuaDriverContentBlock[] | undefined,
): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        block?.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text.trim())
    .filter(Boolean)
    .join("\n");
}

export function extractImageBlocks(
  content: CuaDriverContentBlock[] | undefined,
): Array<{ mimeType: string; data: string }> {
  if (!Array.isArray(content)) return [];
  const images: Array<{ mimeType: string; data: string }> = [];
  for (const block of content) {
    if (
      block?.type === "image" &&
      typeof block.mimeType === "string" &&
      typeof block.data === "string" &&
      block.data.length > 0
    ) {
      images.push({ mimeType: block.mimeType, data: block.data });
    }
  }
  return images;
}

function normalizeDriverRole(rawRole: string | undefined): string {
  if (!rawRole) return "generic";
  const lower = rawRole.toLowerCase();
  if (lower.startsWith("ax")) return lower.slice(2) || "generic";
  return lower;
}

export function mapDriverApps(raw: CuaRawToolResult): CuAppInfo[] {
  const sc = asRecord(raw.structuredContent);
  const apps = Array.isArray(sc?.apps) ? sc.apps : [];
  const rows: CuAppInfo[] = [];
  for (const item of apps) {
    const rec = asRecord(item);
    if (!rec) continue;
    const running = rec.running !== false;
    if (!running) continue;
    rows.push({
      pid: typeof rec.pid === "number" ? rec.pid : null,
      name: typeof rec.name === "string" ? rec.name : null,
      bundleId: typeof rec.bundle_id === "string" ? rec.bundle_id : null,
      active: rec.active === true,
      running: true,
      launchPath: typeof rec.launch_path === "string" ? rec.launch_path : null,
    });
  }
  return rows;
}

export function mapBoundsObject(
  value: unknown,
): [number, number, number, number] | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const x = rec.x;
  const y = rec.y;
  const width = rec.width;
  const height = rec.height;
  if (
    typeof x === "number" &&
    typeof y === "number" &&
    typeof width === "number" &&
    typeof height === "number"
  ) {
    return [x, y, width, height];
  }
  return null;
}

export function mapDriverWindows(raw: CuaRawToolResult): CuWindowRow[] {
  const sc = asRecord(raw.structuredContent);
  const windows = Array.isArray(sc?.windows) ? sc.windows : [];
  let maxZIndex = -1;
  for (const item of windows) {
    const rec = asRecord(item);
    if (rec && typeof rec.z_index === "number" && rec.z_index > maxZIndex) {
      maxZIndex = rec.z_index;
    }
  }
  const rows: CuWindowRow[] = [];
  for (const item of windows) {
    const rec = asRecord(item);
    if (!rec || typeof rec.window_id !== "number") continue;
    const bounds = mapBoundsObject(rec.bounds);
    const isFrontmost =
      typeof rec.z_index === "number" &&
      maxZIndex >= 0 &&
      rec.z_index === maxZIndex;
    rows.push({
      windowId: rec.window_id,
      title: typeof rec.title === "string" ? rec.title : null,
      subrole:
        typeof rec.subrole === "string"
          ? rec.subrole
          : rec.layer === 0
            ? "AXStandardWindow"
            : null,
      bounds,
      main: isFrontmost || (maxZIndex < 0 && rec.is_on_screen === true),
      focused: rec.focused === true || isFrontmost,
      ...(typeof rec.pid === "number" ? { pid: rec.pid } : {}),
      ...(typeof rec.app_name === "string" ? { appName: rec.app_name } : {}),
      ...(typeof rec.is_on_screen === "boolean"
        ? { isOnScreen: rec.is_on_screen }
        : {}),
    });
  }
  return rows;
}

export function mapElementsToAxTree(
  elements: unknown,
  windowTitle: string | null,
  limits?: CuTreeLimits,
): { root: AxNode; elementTokens: Record<number, string> } {
  const elementTokens: Record<number, string> = {};
  const list = Array.isArray(elements) ? elements : [];
  const byIndex = new Map<
    number,
    { node: AxNode; parentIndex: number | null }
  >();
  const ordered: number[] = [];

  for (const raw of list) {
    const rec = asRecord(raw);
    if (!rec) continue;
    const index =
      typeof rec.element_index === "number" ? rec.element_index : undefined;
    if (index === undefined) continue;
    if (typeof rec.element_token === "string") {
      elementTokens[index] = rec.element_token;
    }
    const states: string[] = [];
    if (rec.enabled === false) states.push("disabled");
    if (rec.selected === true) states.push("selected");
    if (rec.focused === true) states.push("focused");
    const rawActions = Array.isArray(rec.actions)
      ? rec.actions.filter((v): v is string => typeof v === "string")
      : [];
    if (rawActions.includes("AXPress") || rawActions.includes("press")) {
      states.push("pressable");
    }
    const maxActions = limits?.maxActions;
    const actions =
      maxActions !== undefined ? rawActions.slice(0, maxActions) : rawActions;
    const node: AxNode = {
      index,
      role: normalizeDriverRole(
        typeof rec.role === "string" ? rec.role : undefined,
      ),
      title: typeof rec.label === "string" ? rec.label : null,
      value: typeof rec.value === "string" ? rec.value : null,
      ...(actions.length ? { actions } : {}),
      ...(states.length ? { states } : {}),
      children: [],
    };
    const parentIndex =
      typeof rec.parent_index === "number" ? rec.parent_index : null;
    byIndex.set(index, { node, parentIndex });
    ordered.push(index);
  }

  const rootChildren: AxNode[] = [];
  for (const index of ordered) {
    const entry = byIndex.get(index);
    if (!entry) continue;
    if (
      entry.parentIndex !== null &&
      entry.parentIndex !== index &&
      byIndex.has(entry.parentIndex)
    ) {
      byIndex.get(entry.parentIndex)?.node.children?.push(entry.node);
    } else {
      rootChildren.push(entry.node);
    }
  }

  for (const entry of byIndex.values()) {
    if (!entry.node.children?.length) {
      delete entry.node.children;
    }
  }

  return {
    root: {
      role: "window",
      title: windowTitle,
      children: rootChildren,
    },
    elementTokens,
  };
}

export function mapActionResult(
  toolName: string,
  raw: CuaRawToolResult,
): CuActionResult {
  const sc = asRecord(raw.structuredContent) ?? {};
  const rawEffect = sc.effect;
  const effect =
    typeof rawEffect === "string" && EFFECTS.has(rawEffect as CuEffectStatus)
      ? (rawEffect as CuEffectStatus)
      : undefined;
  const deliveryRaw = asRecord(sc.delivery);
  const deliveryMode:
    | "background"
    | "foreground"
    | "not_applicable"
    | "unknown" =
    deliveryRaw?.mode === "background" ||
    deliveryRaw?.mode === "foreground" ||
    deliveryRaw?.mode === "not_applicable"
      ? deliveryRaw.mode
      : "unknown";
  const delivery = deliveryRaw
    ? {
        mode: deliveryMode,
        deliveredCount:
          typeof deliveryRaw.delivered_count === "number"
            ? deliveryRaw.delivered_count
            : null,
      }
    : undefined;
  const refusalRaw = asRecord(sc.refusal) ?? asRecord(sc.error);
  const refusal =
    refusalRaw && typeof refusalRaw.code === "string"
      ? {
          code: refusalRaw.code,
          message:
            typeof refusalRaw.message === "string"
              ? refusalRaw.message
              : typeof sc.hint === "string"
                ? sc.hint
                : undefined,
        }
      : undefined;
  const nextCallRaw = asRecord(sc.next_call);
  const nextCall =
    nextCallRaw &&
    typeof nextCallRaw.tool === "string" &&
    asRecord(nextCallRaw.arguments)
      ? {
          tool: nextCallRaw.tool,
          arguments: asRecord(nextCallRaw.arguments)!,
        }
      : null;
  const evidence = Array.isArray(sc.evidence)
    ? sc.evidence
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => Boolean(item))
        .map((item) => ({
          kind: typeof item.kind === "string" ? item.kind : "unknown",
          detail: typeof item.detail === "string" ? item.detail : null,
        }))
    : undefined;
  const escalationRaw = asRecord(sc.escalation);
  const escalation =
    escalationRaw &&
    typeof escalationRaw.target === "string" &&
    typeof escalationRaw.reason === "string"
      ? { target: escalationRaw.target, reason: escalationRaw.reason }
      : null;
  const committed =
    sc.committed === "committed" ||
    sc.committed === "not_committed" ||
    sc.committed === "unproven"
      ? sc.committed
      : null;

  const refused = raw.isError === true || effect === "refused";
  const deliveredAny = (delivery?.deliveredCount ?? 0) > 0;
  const actionSent = !refused || deliveredAny;
  const text = extractTextBlocks(raw.content);
  const images = extractImageBlocks(raw.content);
  const summary =
    typeof sc.summary === "string" && sc.summary.trim()
      ? sc.summary.trim()
      : undefined;
  const detail =
    text ||
    summary ||
    refusal?.message ||
    (actionSent ? `${toolName} 已执行` : `${toolName} 被拒绝`);

  return {
    actionSent,
    detail,
    ...(raw.isError === true ? { isError: true } : {}),
    ...(effect ? { effect } : {}),
    ...(typeof sc.route === "string" ? { route: sc.route } : {}),
    ...(delivery ? { delivery } : {}),
    ...(committed ? { committed } : {}),
    ...(evidence?.length ? { evidence } : {}),
    ...(escalation ? { escalation } : {}),
    ...(typeof sc.hint === "string" ? { hint: sc.hint } : {}),
    ...(nextCall ? { nextCall } : {}),
    ...(refusal ? { refusal } : {}),
    ...(images.length ? { images } : {}),
    structured: sc,
  };
}

export function mapPermissionStatus(
  raw: CuaRawToolResult,
  platform: NodeJS.Platform = process.platform,
): CuAccessStatus {
  const sc = asRecord(raw.structuredContent) ?? {};
  const text = extractTextBlocks(raw.content);
  const sourceRaw = asRecord(sc.source);
  const source = sourceRaw
    ? {
        attribution:
          typeof sourceRaw.attribution === "string"
            ? sourceRaw.attribution
            : undefined,
        embedded:
          typeof sourceRaw.embedded === "boolean"
            ? sourceRaw.embedded
            : undefined,
        hostBundleId:
          typeof sourceRaw.host_bundle_id === "string"
            ? sourceRaw.host_bundle_id
            : null,
        responsibleBundleId:
          typeof sourceRaw.responsible_bundle_id === "string"
            ? sourceRaw.responsible_bundle_id
            : null,
        responsibleExecutable:
          typeof sourceRaw.responsible_executable === "string"
            ? sourceRaw.responsible_executable
            : null,
        executable:
          typeof sourceRaw.executable === "string"
            ? sourceRaw.executable
            : null,
        responsiblePid:
          typeof sourceRaw.responsible_pid === "number"
            ? sourceRaw.responsible_pid
            : null,
        note: typeof sourceRaw.note === "string" ? sourceRaw.note : undefined,
      }
    : undefined;

  if (platform === "win32") {
    const uia =
      sc.uia === true
        ? "granted"
        : sc.uia === false
          ? "denied"
          : "not_determined";
    const postEvents =
      sc.post_message === true
        ? "granted"
        : sc.post_message === false
          ? "denied"
          : "not_determined";
    return {
      accessibility: uia,
      screen: "granted",
      postEvents,
      hint: text || "Windows UIA 与输入权限状态已读取。",
      ...(source ? { source } : {}),
    };
  }

  const accessibility =
    sc.accessibility === true
      ? "granted"
      : sc.accessibility === false
        ? "denied"
        : "not_determined";
  const screen =
    sc.screen_recording === true || sc.screen === true
      ? "granted"
      : sc.screen_recording === false || sc.screen === false
        ? "denied"
        : "not_determined";
  const directCaptureStatus =
    typeof sc.direct_capture_status === "string"
      ? sc.direct_capture_status
      : undefined;

  return {
    accessibility,
    screen,
    postEvents: accessibility,
    ...(directCaptureStatus ? { directCaptureStatus } : {}),
    ...(source ? { source } : {}),
    hint: text || "已查询系统桌面控制权限状态。",
  };
}
