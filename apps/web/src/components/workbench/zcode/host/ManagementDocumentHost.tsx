"use client";

import type { ExecutionMode, ManagementTarget } from "@kenfutwork/shared";
import type { UserInfo } from "@zcode/shared";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { CodeHttpChannelClient } from "./httpChannelClient";

const LazyManagementDocument = lazy(() =>
  import("./managementDocument").then((module) => ({
    default: module.ManagementDocument,
  })),
);

export interface ManagementDocumentHostProps {
  apiBase: string;
  target: ManagementTarget;
  visible: boolean;
  user: UserInfo | null;
  onClose: () => void;
  onCreateTask?: (prompt: string, executionMode: ExecutionMode) => void;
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
}: ManagementDocumentHostProps) {
  // 首次打开前不建立第二条 SSE 事件流与隐藏设置页树，避免工作台冷启动期间抢占浏览器并发连接与 CPU。
  // 一旦打开即保持挂载（keep-alive），重复切换设置页仍无重载延迟。
  const [activated, setActivated] = useState(visible);
  const [client, setClient] = useState<CodeHttpChannelClient | null>(null);
  const onCloseRef = useRef(onClose);
  const onCreateTaskRef = useRef(onCreateTask);
  onCloseRef.current = onClose;
  onCreateTaskRef.current = onCreateTask;

  useEffect(() => {
    if (visible) {
      setActivated(true);
    }
  }, [visible]);

  useEffect(() => {
    if (!activated) return;
    const nextClient = new CodeHttpChannelClient({ apiBase });
    setClient(nextClient);
    let disposed = false;
    void nextClient.connect().catch((error) => {
      if (!disposed && !isAbortError(error)) {
        console.error("管理文档连接失败", error);
      }
    });
    return () => {
      disposed = true;
      setClient((current) => (current === nextClient ? null : current));
      nextClient.dispose();
    };
  }, [apiBase, activated]);

  return (
    <section
      data-testid="management-document-host"
      aria-label="管理设置"
      hidden={!visible}
      className="kenfutwork-code-shell fixed inset-0 z-40 h-dvh w-full overflow-hidden bg-background"
    >
      {activated && client ? (
        <Suspense fallback={null}>
          <LazyManagementDocument
            client={client}
            initialTarget={target}
            user={user}
            visible={visible}
            onClose={() => onCloseRef.current()}
            onCreateTask={(prompt, executionMode) =>
              onCreateTaskRef.current?.(prompt, executionMode)
            }
          />
        </Suspense>
      ) : null}
    </section>
  );
}
