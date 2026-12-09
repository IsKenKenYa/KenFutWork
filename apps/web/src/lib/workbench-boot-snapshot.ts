"use client";

import type { WorkbenchMode, WorkbenchModes } from "@kenfutwork/shared";

/**
 * 工作台本地启动快照（冷启动倒置，Tier 3C）：
 * 仅存储侧栏项目展示名与模式标签等脱敏 UI 外壳数据，严禁保存凭据、令牌、路径或聊天正文；
 * 下次打开软件时在 <20ms 内先绘出真实工作台骨架并允许提前输入草稿，同时后台拉起宿主通道。
 */
export const WORKBENCH_BOOT_SNAPSHOT_KEY =
  "kenfutwork:workbench-boot-snapshot:v1";

const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_WORKSPACES = 24;
const MAX_NAME_LENGTH = 80;
const VALID_MODES = new Set<WorkbenchMode>(["code", "design", "flow", "work"]);

export interface WorkbenchBootWorkspaceItem {
  id: string;
  name: string;
  kind: WorkbenchMode;
}

export interface WorkbenchBootSnapshot {
  version: 1;
  updatedAt: number;
  activeMode: WorkbenchMode;
  availableModes: WorkbenchModes;
  workspaces: WorkbenchBootWorkspaceItem[];
}

function normalizeMode(raw: unknown, fallback: WorkbenchMode): WorkbenchMode {
  return typeof raw === "string" && VALID_MODES.has(raw as WorkbenchMode)
    ? (raw as WorkbenchMode)
    : fallback;
}

function normalizeAvailableModes(raw: unknown): WorkbenchModes {
  if (!Array.isArray(raw)) return ["code", "design"];
  const modes = Array.from(
    new Set(
      raw.filter(
        (item): item is WorkbenchMode =>
          typeof item === "string" && VALID_MODES.has(item as WorkbenchMode),
      ),
    ),
  );
  return modes.length > 0 ? (modes as WorkbenchModes) : ["code", "design"];
}

function sanitizeWorkspaces(raw: unknown): WorkbenchBootWorkspaceItem[] {
  if (!Array.isArray(raw)) return [];
  const items: WorkbenchBootWorkspaceItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as { id?: unknown; name?: unknown; kind?: unknown };
    const id = typeof rec.id === "string" ? rec.id.trim().slice(0, 64) : "";
    const name =
      typeof rec.name === "string"
        ? rec.name.trim().slice(0, MAX_NAME_LENGTH)
        : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      name,
      kind: normalizeMode(rec.kind, "code"),
    });
    if (items.length >= MAX_WORKSPACES) break;
  }
  return items;
}

export function readWorkbenchBootSnapshot(
  now: number = Date.now(),
): WorkbenchBootSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(WORKBENCH_BOOT_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || parsed.version !== 1) {
      return null;
    }
    const updatedAt =
      typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt)
        ? parsed.updatedAt
        : 0;
    if (updatedAt <= 0 || now - updatedAt > SNAPSHOT_TTL_MS) {
      return null;
    }
    const workspaces = sanitizeWorkspaces(parsed.workspaces);
    if (workspaces.length === 0) return null;
    return {
      version: 1,
      updatedAt,
      activeMode: normalizeMode(parsed.activeMode, "code"),
      availableModes: normalizeAvailableModes(parsed.availableModes),
      workspaces,
    };
  } catch {
    return null;
  }
}

export function writeWorkbenchBootSnapshot(input: {
  activeMode: WorkbenchMode;
  availableModes: WorkbenchModes;
  workspaces: ReadonlyArray<{ id: string; name: string; kind?: string }>;
  now?: number;
}): WorkbenchBootSnapshot | null {
  if (typeof window === "undefined") return null;
  const workspaces = sanitizeWorkspaces(input.workspaces);
  if (workspaces.length === 0) return null;
  const snapshot: WorkbenchBootSnapshot = {
    version: 1,
    updatedAt: input.now ?? Date.now(),
    activeMode: normalizeMode(input.activeMode, "code"),
    availableModes: normalizeAvailableModes(input.availableModes),
    workspaces,
  };
  try {
    window.localStorage.setItem(
      WORKBENCH_BOOT_SNAPSHOT_KEY,
      JSON.stringify(snapshot),
    );
    return snapshot;
  } catch {
    return null;
  }
}

export function clearWorkbenchBootSnapshot(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WORKBENCH_BOOT_SNAPSHOT_KEY);
  } catch {
    // 忽略存储受限环境
  }
}
