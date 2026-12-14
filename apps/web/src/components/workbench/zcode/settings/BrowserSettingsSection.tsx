// 修改说明：本文件基于 ZCode 源码修改（KenFutWork）。浏览器分区改挂宿主自己的浏览器工具开关、外部浏览器连接与「AI 任务默认浏览器」偏好。
import { Button } from "@zui/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { Switch } from "@zui/components/ui/switch.js";
import { toast } from "@zui/components/ui/toast.js";
import {
  SettingsGroupCard,
  SettingsRow,
} from "@zui/settings/SettingsPageParts.js";
import { useEffect, useState } from "react";
import { surfaceJson } from "../host/surfaceApi";

/**
 * 浏览器设置分区（KenFutWork 口径）。
 *
 * 原分区内容面向 ZCode 桌面端内置浏览器（browser-use 插件开关、Chrome 数据导入/清理），
 * 本宿主没有这条链路；分区改挂旧工作台浏览器设置（`workbench/browser-settings-section.tsx`
 * 的配置项），数据面原样保留、不造第二份真相：
 * - 服务端开关：GET/PUT `/api/permissions/tier`（browserControlEnabled 等，cookie 会话）；
 * - CDP 外部浏览器：`/api/browser/cdp/*`（status/connect/disconnect）；
 * - 「AI 任务默认浏览器」：localStorage `workbench:browser-open-target`
 *   （与 web 端 markdown-renderer 读的同一份偏好，同源 iframe 共享）。
 * 旧页里「默认搜索引擎」「面板历史导入/清除」的读取方已随旧画布工作台退役，无消费方即不摆开关。
 */

/** 分区挂载点传参与上游一致；宿主行不消费这些值。 */
interface BrowserSettingsSectionProps {
  isDesktop: boolean;
  isWindowsDesktop?: boolean;
  workspacePath?: string | null;
  workspaceIdentity?: string;
  embeddedBrowserAllowInsecureCertificates?: boolean;
  onEmbeddedBrowserAllowInsecureCertificatesChange?: (
    enabled: boolean,
  ) => Promise<void>;
}

interface PermissionTierView {
  browserControlEnabled: boolean;
  browserAutoScreenshot: boolean;
  browserHeadless: boolean;
  browserDevtoolsReadEnabled: boolean;
  browserEvalEnabled: boolean;
}

/** 开关行定义：key 即 PUT patch 字段，label 即行标签（一行一配置项）。 */
const SERVER_FLAGS: ReadonlyArray<{
  key: keyof Pick<
    PermissionTierView,
    | "browserControlEnabled"
    | "browserAutoScreenshot"
    | "browserHeadless"
    | "browserDevtoolsReadEnabled"
    | "browserEvalEnabled"
  >;
  label: string;
}> = [
  { key: "browserControlEnabled", label: "允许 AI 控制浏览器" },
  { key: "browserAutoScreenshot", label: "自动截图" },
  { key: "browserHeadless", label: "后台运行（不显示窗口）" },
  { key: "browserDevtoolsReadEnabled", label: "允许 AI 读取开发者工具数据" },
  { key: "browserEvalEnabled", label: "允许 AI 在页面执行脚本" },
];

type CdpStatus =
  | { status: "disconnected" }
  | { status: "connecting" }
  | {
      status: "connected";
      browser: string;
      tabs: number;
      currentUrl: string;
      headless: boolean;
    }
  | { status: "error"; message: string };

type BrowserOpenTarget = "panel" | "system";

const OPEN_TARGET_KEY = "workbench:browser-open-target";
const OPEN_TARGETS: ReadonlyArray<{ value: BrowserOpenTarget; label: string }> =
  [
    { value: "panel", label: "内置浏览器" },
    { value: "system", label: "外部浏览器" },
  ];

/** 可被受控启动的品牌在界面上的名字（与服务端探测的品牌一一对应）。 */
const BROWSER_BRAND_LABELS: Record<"chrome" | "edge" | "chromium", string> = {
  chrome: "Chrome",
  edge: "Edge",
  chromium: "Chromium",
};

function readOpenTarget(): BrowserOpenTarget {
  try {
    return window.localStorage.getItem(OPEN_TARGET_KEY) === "system"
      ? "system"
      : "panel";
  } catch {
    return "panel";
  }
}

function readableError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "保存失败";
}

export function BrowserSettingsSection(_props: BrowserSettingsSectionProps) {
  const [flags, setFlags] = useState<PermissionTierView | null>(null);
  const [cdp, setCdp] = useState<CdpStatus | null>(null);
  const [cdpBusy, setCdpBusy] = useState(false);
  const [openTarget, setOpenTarget] = useState<BrowserOpenTarget>("panel");
  /**
   * 外部浏览器品牌（用户口径 2026-11-23：要能选 Edge / Chrome）。
   *
   * 只列出服务端**确实探测到**的品牌——没装的给个选项等于摆假开关。
   * 默认取第一个可用（服务端顺序是 Chrome → Edge → Chromium）。
   */
  const [browsers, setBrowsers] = useState<
    Array<{ brand: "chrome" | "edge" | "chromium"; executable: string }>
  >([]);
  const [browserBrand, setBrowserBrand] = useState<
    "chrome" | "edge" | "chromium"
  >("chrome");

  useEffect(() => {
    setOpenTarget(readOpenTarget());
    let cancelled = false;
    // 读不到就保持关闭（宁严勿松），与旧设置页同一口径
    surfaceJson<PermissionTierView>("/api/permissions/tier")
      .then((view) => {
        if (!cancelled) setFlags(view);
      })
      .catch(() => {});
    surfaceJson<{ cdp: CdpStatus }>("/api/browser/cdp/status")
      .then((payload) => {
        if (!cancelled) setCdp(payload.cdp);
      })
      .catch(() => {});
    surfaceJson<{
      browsers: Array<{
        brand: "chrome" | "edge" | "chromium";
        executable: string;
      }>;
    }>("/api/browser/cdp/browsers")
      .then((payload) => {
        if (cancelled) return;
        setBrowsers(payload.browsers);
        const first = payload.browsers[0];
        if (first) setBrowserBrand(first.brand);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  /** 服务端开关：先写库再改界面，失败回滚。 */
  const toggleFlag = async (
    key: (typeof SERVER_FLAGS)[number]["key"],
    next: boolean,
  ) => {
    if (!flags) return;
    setFlags({ ...flags, [key]: next });
    try {
      setFlags(
        await surfaceJson<PermissionTierView>("/api/permissions/tier", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ [key]: next }),
        }),
      );
    } catch (error) {
      setFlags((current) => (current ? { ...current, [key]: !next } : current));
      toast(readableError(error));
    }
  };

  const connectCdp = async () => {
    setCdpBusy(true);
    try {
      const payload = await surfaceJson<{ cdp: CdpStatus }>(
        "/api/browser/cdp/connect",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ brand: browserBrand }),
        },
      );
      setCdp(payload.cdp);
    } catch (error) {
      toast(readableError(error));
    } finally {
      setCdpBusy(false);
    }
  };

  const disconnectCdp = async () => {
    setCdpBusy(true);
    try {
      const payload = await surfaceJson<{ cdp: CdpStatus }>(
        "/api/browser/cdp/disconnect",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
      );
      setCdp(payload.cdp);
    } catch (error) {
      toast(readableError(error));
    } finally {
      setCdpBusy(false);
    }
  };

  // 用户手动关闭外部浏览器窗口属于正常断开，不按异常报错标红；所有状态文案统一放同一行不换行。
  const isWindowClosed =
    cdp?.status === "error" && /浏览器实例已退出/u.test(cdp.message);
  const cdpInlineStatus =
    cdp === null
      ? "读取中…"
      : cdp.status === "connected"
        ? `${cdp.browser} · ${cdp.tabs} 个标签`
        : isWindowClosed
          ? "窗口已关闭"
          : cdp.status === "error"
            ? cdp.message
            : null;
  const cdpStatusIsError = cdp?.status === "error" && !isWindowClosed;

  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <div className="text-ui-base font-medium text-foreground-subtle">
          通用
        </div>
        <SettingsGroupCard>
          <SettingsRow
            label="AI 任务默认浏览器"
            control={
              <Select
                value={openTarget}
                onValueChange={(next) => {
                  if (next !== "panel" && next !== "system") return;
                  setOpenTarget(next);
                  try {
                    window.localStorage.setItem(OPEN_TARGET_KEY, next);
                  } catch {
                    // 存储失败不阻塞设置
                  }
                }}
              >
                <SelectTrigger
                  size="lg"
                  aria-label="AI 任务默认浏览器"
                  className="w-full min-w-0 justify-between"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {OPEN_TARGETS.map((target) => (
                    <SelectItem key={target.value} value={target.value}>
                      {target.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
        </SettingsGroupCard>
      </section>

      <section className="space-y-3">
        <div className="text-ui-base font-medium text-foreground-subtle">
          浏览器工具
        </div>
        <SettingsGroupCard>
          {SERVER_FLAGS.map(({ key, label }) => (
            <SettingsRow
              key={key}
              label={label}
              control={
                <Switch
                  aria-label={label}
                  checked={flags?.[key] ?? false}
                  disabled={flags === null}
                  onCheckedChange={(checked) => void toggleFlag(key, checked)}
                />
              }
            />
          ))}
        </SettingsGroupCard>
      </section>

      <section className="space-y-3">
        <div className="text-ui-base font-medium text-foreground-subtle">
          外部浏览器
        </div>
        <SettingsGroupCard>
          {/* 浏览器选择（用户口径 2026-11-23：外部浏览器只是「连接到 Chrome」，
              要能选 Edge / Chrome 等）。只列服务端探测到的品牌，没装就不出现。 */}
          <SettingsRow
            label="外部浏览器"
            control={
              <Select
                value={browserBrand}
                onValueChange={(next) => {
                  if (
                    next === "chrome" ||
                    next === "edge" ||
                    next === "chromium"
                  )
                    setBrowserBrand(next);
                }}
                disabled={cdpBusy || cdp?.status === "connected"}
              >
                <SelectTrigger
                  size="lg"
                  aria-label="外部浏览器"
                  className="w-full min-w-0 justify-between"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {browsers.map((entry) => (
                    <SelectItem key={entry.brand} value={entry.brand}>
                      {BROWSER_BRAND_LABELS[entry.brand]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          <SettingsRow
            label="连接状态"
            controlLayout="wide"
            control={
              <div className="flex min-w-0 flex-nowrap items-center justify-end gap-3">
                {cdpInlineStatus ? (
                  <span
                    role={cdpStatusIsError ? "alert" : undefined}
                    title={cdpInlineStatus}
                    className={
                      cdpStatusIsError
                        ? "max-w-[360px] truncate text-ui-base text-destructive"
                        : "max-w-[360px] truncate text-ui-base text-foreground-subtle"
                    }
                  >
                    {cdpInlineStatus}
                  </span>
                ) : null}
                {cdp?.status === "connected" ? (
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    disabled={cdpBusy}
                    onClick={() => void disconnectCdp()}
                    className="w-24 shrink-0 bg-input"
                  >
                    断开
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    disabled={cdpBusy || cdp === null}
                    onClick={() => void connectCdp()}
                    className="w-24 shrink-0 bg-input"
                  >
                    {cdpBusy
                      ? "连接中…"
                      : cdp?.status === "error"
                        ? "重新连接"
                        : "连接"}
                  </Button>
                )}
              </div>
            }
          />
        </SettingsGroupCard>
      </section>
    </div>
  );
}
