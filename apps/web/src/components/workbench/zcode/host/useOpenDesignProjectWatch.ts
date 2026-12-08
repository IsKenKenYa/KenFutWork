import { useEffect, useRef } from "react";
import { surfaceJson } from "./surfaceApi";

/** 优先吃服务端 SSE 即时推送；兜底轮询间隔用于未连 SSE 或外部写入场景。 */
const POLL_INTERVAL_MS = 4_000;
export const OPEN_DESIGN_PROJECT_CREATED_EVENT =
  "kenfutwork:open-design-project-created";

interface LastProjectResponse {
  project?: { projectId?: string; name?: string };
}

/**
 * 盯住「最近创建的 OpenDesign 项目」：agent 通过工具新建项目后回调打开那块画布的标签。
 * 启动时已存在的旧项目只记账、不抢焦点——新画布要不要打开是用户的动作。
 */
export function useOpenDesignProjectWatch(
  enabled: boolean,
  onProjectCreated?: (projectId: string, name: string | null) => void,
) {
  const created = useRef(onProjectCreated);
  created.current = onProjectCreated;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let seen: string | null | undefined;
    let primed = false;

    const notifyProject = (projectId: string, name: string | null) => {
      if (cancelled || !projectId) return;
      primed = true;
      if (projectId === seen) return;
      seen = projectId;
      created.current?.(projectId, name);
    };

    const tick = async () => {
      try {
        const data = await surfaceJson<LastProjectResponse>(
          "/api/open-design/last-project",
        );
        if (cancelled) return;
        const projectId = data?.project?.projectId ?? null;
        if (!primed) {
          primed = true;
          seen = projectId;
          return;
        }
        if (!projectId) {
          seen = null;
          return;
        }
        if (projectId === seen) return;
        seen = projectId;
        created.current?.(projectId, data?.project?.name ?? null);
      } catch {
        // 探针失败不打断画布，下一轮再试。
      }
    };

    const onPush = (event: Event) => {
      const detail = (
        event as CustomEvent<{ projectId?: unknown; name?: unknown }>
      ).detail;
      if (typeof detail?.projectId === "string" && detail.projectId.trim()) {
        notifyProject(
          detail.projectId,
          typeof detail.name === "string" ? detail.name : null,
        );
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener(OPEN_DESIGN_PROJECT_CREATED_EVENT, onPush);
    }
    void tick();
    const timer = setInterval(() => void tick(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
      if (typeof window !== "undefined") {
        window.removeEventListener(OPEN_DESIGN_PROJECT_CREATED_EVENT, onPush);
      }
    };
  }, [enabled]);
}
