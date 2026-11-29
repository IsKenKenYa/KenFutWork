import type { ServerEnv } from "../../config/env.js";
import type { BackendRuntime } from "../legacy-sdk-boundary.js";
import { createDevelopmentBackend } from "./dev.js";
import { createProductionBackendFactory } from "./prod.js";
import type { FileBackend } from "./types.js";

type AgentBackendEnv = Pick<
  ServerEnv,
  | "agentBackendMode"
  | "agentFilesRoot"
  | "canvasWorkDirs"
  | "sandboxRoot"
  | "skillsRoot"
  | "runtimePathAdditions"
  | "javaHome"
>;

// deepagents ≥1.13: backend 工厂为同步签名，返回 BackendProtocolV2 兼容实例
export type AgentBackendFactory = (runtime: BackendRuntime) => FileBackend;

export type AgentBackendResult = {
  factory: AgentBackendFactory;
  sandboxDir?: string;
  /**
   * 沙箱目录是否随 run 结束清理。dev（filesystem 模式）为 per-run 目录 → true；
   * prod（state 模式）为 per-canvas 持久工作区 → false（文件跨 run 保留）。
   */
  ephemeral: boolean;
};

export function createAgentBackend(
  env: AgentBackendEnv,
  canvasId?: string,
  options?: { hasInstanceSkills?: boolean },
): AgentBackendResult {
  if (env.agentBackendMode === "filesystem") {
    return createDevelopmentBackend(env, {
      ...(canvasId != null ? { canvasId } : {}),
      ...(options?.hasInstanceSkills ? { hasInstanceSkills: true } : {}),
      ...(env.runtimePathAdditions?.length
        ? { runtimePathAdditions: env.runtimePathAdditions }
        : {}),
      ...(env.javaHome ? { javaHome: env.javaHome } : {}),
    });
  }

  if (!canvasId) {
    throw new Error(
      "canvasId is required for production (state) backend mode. " +
        "Each agent run must be scoped to a project.",
    );
  }

  const workDir = env.canvasWorkDirs?.[canvasId];
  return createProductionBackendFactory(canvasId, {
    ...(workDir ? { workDir } : {}),
    ...(env.sandboxRoot ? { sandboxRoot: env.sandboxRoot } : {}),
    ...(env.skillsRoot ? { skillsRoot: env.skillsRoot } : {}),
    ...(options?.hasInstanceSkills ? { hasInstanceSkills: true } : {}),
    ...(env.runtimePathAdditions?.length
      ? { runtimePathAdditions: env.runtimePathAdditions }
      : {}),
    ...(env.javaHome ? { javaHome: env.javaHome } : {}),
  });
}
