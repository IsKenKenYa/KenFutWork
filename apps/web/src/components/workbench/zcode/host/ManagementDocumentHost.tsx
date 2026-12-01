"use client";

import type { ExecutionMode, ManagementTarget } from "@kenfutwork/shared";
import type { UserInfo } from "@zcode/shared";
import { useEffect, useRef, useState } from "react";
import { CodeHttpChannelClient } from "./httpChannelClient.js";
import { ManagementDocument } from "./managementDocument.js";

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
  const [client, setClient] = useState<CodeHttpChannelClient | null>(null);
  const onCloseRef = useRef(onClose);
  const onCreateTaskRef = useRef(onCreateTask);
  onCloseRef.current = onClose;
  onCreateTaskRef.current = onCreateTask;

  useEffect(() => {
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
      nextClient.dispose();
    };
  }, [apiBase]);

  return (
    <section
      data-testid="management-document-host"
      aria-label="管理设置"
      hidden={!visible}
      className="kenfutwork-code-shell fixed inset-0 z-40 h-dvh w-full overflow-hidden bg-background"
    >
      {client ? (
        <ManagementDocument
          client={client}
          initialTarget={target}
          user={user}
          visible={visible}
          onClose={() => onCloseRef.current()}
          onCreateTask={(prompt, executionMode) =>
            onCreateTaskRef.current?.(prompt, executionMode)
          }
        />
      ) : null}
    </section>
  );
}
