"use client";

import type { ExecutionMode, ManagementTarget } from "@kenfutwork/shared";
import type { UserInfo } from "@zcode/shared";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { CodeHttpChannelClient } from "./httpChannelClient";

const loadManagementDocument = () => import("./managementDocument");

const LazyManagementDocument = lazy(() =>
  loadManagementDocument().then((module) => ({
    default: module.ManagementDocument,
  })),
);

function DocumentReadyMarker({ onReady }: { onReady: () => void }) {
  useLayoutEffect(() => {
    onReady();
  }, [onReady]);
  return null;
}

export interface ManagementDocumentHostProps {
  apiBase: string;
  target: ManagementTarget;
  visible: boolean;
  user: UserInfo | null;
  onClose: () => void;
  onCreateTask?: (prompt: string, executionMode: ExecutionMode) => void;
  /**
   * 复用同页主工作台已建立的单一宿主通道，避免打开或预热管理页时多开第二条 SSE 长连接；
   * 传 `undefined` 时退回独立自建通道（兼容独立调用与单测）。
   */
  sharedClient?: CodeHttpChannelClient | null;
  /**
   * 主工作台完成首帧提交后允许在浏览器空闲片静默预热设置页，
   * 既不拖慢冷启动，又让首次点开设置页零等待。
   */
  idlePrewarm?: boolean;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError"
  );
}

/**
 * 同页直连版管理文档宿主组件（keep-alive 挂载在工作台同页覆盖层内，不再经 iframe 加载）。
 */
export function ManagementDocumentHost({
  apiBase,
  target,
  visible,
  user,
  onClose,
  onCreateTask,
  sharedClient,
  idlePrewarm = false,
}: ManagementDocumentHostProps) {
  // 冷启动阶段不抢占主线程与连接；等主工作台空闲后再静默预热，或用户主动点开时立即激活。
  // 一旦激活即保持挂载（keep-alive），重复切换设置页零重载延迟。
  const [activated, setActivated] = useState(visible);
  const [privateClient, setPrivateClient] =
    useState<CodeHttpChannelClient | null>(null);
  const [documentReady, setDocumentReady] = useState(false);
  const onCloseRef = useRef(onClose);
  const onCreateTaskRef = useRef(onCreateTask);
  onCloseRef.current = onClose;
  onCreateTaskRef.current = onCreateTask;

  const markDocumentReady = useCallback(() => {
    setDocumentReady(true);
  }, []);

  useEffect(() => {
    if (visible) {
      setActivated(true);
    }
  }, [visible]);

  useEffect(() => {
    if (activated || !idlePrewarm) return;
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;
    const prewarmInBackground = () => {
      if (cancelled) return;
      void loadManagementDocument();
      setActivated(true);
    };
    timerId = setTimeout(() => {
      if (cancelled) return;
      if (typeof window !== "undefined" && "requestIdleCallback" in window) {
        idleId = window.requestIdleCallback(prewarmInBackground, {
          timeout: 1_500,
        });
      } else {
        prewarmInBackground();
      }
    }, 400);
    return () => {
      cancelled = true;
      if (timerId !== null) clearTimeout(timerId);
      if (
        idleId !== null &&
        typeof window !== "undefined" &&
        "cancelIdleCallback" in window
      ) {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [activated, idlePrewarm]);

  const usesSharedClient = sharedClient !== undefined;
  useEffect(() => {
    if (!activated || usesSharedClient) {
      setPrivateClient(null);
      return;
    }
    const nextClient = new CodeHttpChannelClient({ apiBase });
    setPrivateClient(nextClient);
    let disposed = false;
    void nextClient.connect().catch((error) => {
      if (!disposed && !isAbortError(error)) {
        console.error("管理文档连接失败", error);
      }
    });
    return () => {
      disposed = true;
      setPrivateClient((current) => (current === nextClient ? null : current));
      nextClient.dispose();
    };
  }, [apiBase, activated, usesSharedClient]);

  const activeClient = usesSharedClient ? sharedClient : privateClient;
  // 文档脚本尚未提交前不覆盖空白遮罩，避免刚开机抢点设置时闪出整屏空背景。
  const showOverlay = visible && documentReady;

  return (
    <section
      data-testid="management-document-host"
      aria-label="管理设置"
      hidden={!showOverlay}
      className="kenfutwork-code-shell fixed inset-0 z-40 h-dvh w-full overflow-hidden bg-background"
    >
      {activated && activeClient ? (
        <Suspense fallback={null}>
          <LazyManagementDocument
            client={activeClient}
            initialTarget={target}
            user={user}
            visible={visible}
            onClose={() => onCloseRef.current()}
            onCreateTask={(prompt, executionMode) =>
              onCreateTaskRef.current?.(prompt, executionMode)
            }
          />
          <DocumentReadyMarker onReady={markDocumentReady} />
        </Suspense>
      ) : null}
    </section>
  );
}
