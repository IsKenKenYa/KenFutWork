"use client";

import { usePathname } from "next/navigation";
import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";

import { AppearanceBridge, InstanceThemeSync } from "../lib/instance-theme";
import {
  LocalInstanceBoundary,
  LocalInstanceProvider,
} from "../lib/local-instance-context";
import { ToastProvider } from "./toast";

/** 纯静态前端预览路由（不调用任何后端接口、不读取实例数据），不套本机实例连接边界。 */
const STANDALONE_PREVIEW_ROUTES = new Set(["/loading-preview"]);

export function Providers({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const normalizedPath = pathname ? pathname.replace(/\/+$/, "") || "/" : "";
  const isStandalonePreview = STANDALONE_PREVIEW_ROUTES.has(normalizedPath);
  // 组件预览使用页内主题，切换时不读取或写入本机实例。
  if (normalizedPath === "/design-system") return children;

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      // 显式固定 storageKey：首屏引导脚本、InstanceThemeSync 与 zcode iframe 都读
      // 同一个 "theme" 键，避免 next-themes 默认值变动后刷新丢失选择。
      storageKey="theme"
      // 切档瞬间禁用全局 transition，避免半套浅色/深色 token 交错闪一下。
      disableTransitionOnChange
    >
      <AppearanceBridge>
        {isStandalonePreview ? (
          <ToastProvider>{children}</ToastProvider>
        ) : (
          <LocalInstanceProvider>
            <InstanceThemeSync />
            <ToastProvider>
              <LocalInstanceBoundary>{children}</LocalInstanceBoundary>
            </ToastProvider>
          </LocalInstanceProvider>
        )}
      </AppearanceBridge>
    </ThemeProvider>
  );
}
