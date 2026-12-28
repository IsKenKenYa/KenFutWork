"use client";

import type { ExecutionMode, ManagementTarget } from "@kenfutwork/shared";
import dynamic from "next/dynamic";
import { useMemo } from "react";
import { getServerBaseUrl } from "@/lib/env";
import { useLocalInstance } from "@/lib/local-instance-context";
import type { CodeHttpChannelClient } from "./zcode/host/httpChannelClient";

const ManagementDocumentHost = dynamic(
  () =>
    import("./zcode/host/ManagementDocumentHost").then(
      (module) => module.ManagementDocumentHost,
    ),
  { ssr: false },
);

/**
 * 同页管理文档（设置/插件市场）。keep-alive 复用同一实例——重复打开不重载；
 * 目标变化经 React props 直接传入文档内切换（设置分区 ⇄ 插件市场）。
 */
export function ManagementDocumentFrame({
  target,
  visible,
  onClose,
  onCreateTask,
  sharedClient,
  prefetchModuleOnIdle = false,
  idlePrewarm = false,
}: {
  target: ManagementTarget;
  /** keep-alive 模式：false 时隐藏不卸载（避免下次打开重新连接）。 */
  visible: boolean;
  onClose: () => void;
  /** 管理文档发起的新任务（创建技能/插件）：交给父页转给 Code 壳。 */
  onCreateTask?: (prompt: string, executionMode: ExecutionMode) => void;
  /** 复用主工作台单一宿主通道，避免多建第二条 SSE 长连接。 */
  sharedClient?: CodeHttpChannelClient | null;
  /** 主工作台完成首帧渲染后仅空闲预取管理页模块（不提前挂载第二套 React/Store 树）。 */
  prefetchModuleOnIdle?: boolean;
  /** 主工作台完成首帧渲染后允许空闲预热挂载设置页（显式 opt-in）。 */
  idlePrewarm?: boolean;
}) {
  // 本地实例主人（DEC-20 免账户）：与 Code 壳同一份用户，管理页底部显示「本地用户」。
  const { instance: localInstance } = useLocalInstance();

  const apiBase = useMemo(() => {
    const origin =
      typeof window !== "undefined"
        ? window.location.origin
        : "http://127.0.0.1:3000";
    return new URL(getServerBaseUrl() || origin, origin)
      .toString()
      .replace(/\/$/, "");
  }, []);

  const hostUser = useMemo(
    () =>
      localInstance
        ? {
            id: localInstance.instanceId,
            username: "local",
            displayName: "本地用户",
          }
        : null,
    [localInstance],
  );

  return (
    <ManagementDocumentHost
      apiBase={apiBase}
      target={target}
      visible={visible}
      user={hostUser}
      onClose={onClose}
      {...(onCreateTask ? { onCreateTask } : {})}
      {...(sharedClient !== undefined ? { sharedClient } : {})}
      prefetchModuleOnIdle={prefetchModuleOnIdle}
      idlePrewarm={idlePrewarm}
    />
  );
}
