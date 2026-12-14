// 修改说明：本文件基于 ZCode 源码修改（KenFutWork）。浏览器分区改挂宿主自己的浏览器工具开关、外部浏览器连接与「AI 任务默认浏览器」偏好。
import { Button } from "@zui/components/ui/button.js";
import { Input } from "@zui/components/ui/input.js";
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
  { key: "browserHeadless", label: "无头浏览器" },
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

interface CdpDebugTarget {
  id: string;
  type: string;
  title: string;
  url: string;
}

interface CdpTargetsPayload {
  endpoint: string;
  port: number;
  browser: string;
  targets: CdpDebugTarget[];
}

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
  const [debugPort, setDebugPort] = useState("9222");
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [discoveredTargets, setDiscoveredTargets] =
    useState<CdpTargetsPayload | null>(null);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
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

  const resolveDebugPort = (): number | null => {
    const parsed = Number.parseInt(debugPort.trim(), 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
      return null;
    }
    return parsed;
  };

  const discoverTargets = async () => {
    const port = resolveDebugPort();
    if (port === null) {
      setDiscoverError("请输入 1 到 65535 的端口");
      setDiscoveredTargets(null);
      return;
    }
    setDiscoverBusy(true);
    setDiscoverError(null);
    try {
      const payload = await surfaceJson<CdpTargetsPayload>(
        `/api/browser/cdp/targets?port=${port}`,
      );
      setDiscoveredTargets(payload);
    } catch (error) {
      setDiscoveredTargets(null);
      setDiscoverError(readableError(error));
    } finally {
      setDiscoverBusy(false);
    }
  };

  const attachTarget = async (targetId: string) => {
    const port = resolveDebugPort();
    if (port === null || cdpBusy) return;
    setCdpBusy(true);
    setDiscoverError(null);
    try {
      const payload = await surfaceJson<{ cdp: CdpStatus }>(
        "/api/browser/cdp/attach",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ port, targetId }),
        },
      );
      setCdp(payload.cdp);
    } catch (error) {
      const message = readableError(error);
      setDiscoverError(message);
      toast(message);
      try {
        const statusPayload = await surfaceJson<{ cdp: CdpStatus }>(
          "/api/browser/cdp/status",
        );
        setCdp(statusPayload.cdp);
      } catch {
        // 状态刷新失败时不掩盖附着错误提示
      }
    } finally {
      setCdpBusy(false);
    }
  };

  const cdpInlineStatus =
    cdp === null
      ? "读取中…"
      : cdp.status === "connected"
        ? `${cdp.browser} · ${cdp.tabs} 个标签`
        : null;
  const cdpError = cdp?.status === "error" ? cdp.message : null;

  return (
    <div className="space-y-5">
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
                  <span className="truncate text-ui-base text-foreground-subtle">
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
                    {cdpBusy ? "连接中…" : "连接"}
                  </Button>
                )}
              </div>
            }
            detail={
              cdpError ? (
                <div role="alert" className="text-ui-base text-destructive">
                  {cdpError}
                </div>
              ) : undefined
            }
          />
        </SettingsGroupCard>
      </section>

      <section className="space-y-3">
        <div className="text-ui-base font-medium text-foreground-subtle">
          连接已登录浏览器
        </div>
        <SettingsGroupCard>
          <SettingsRow
            label="调试端口"
            controlLayout="wide"
            control={
              <div className="flex flex-nowrap items-center justify-end gap-2">
                <Input
                  type="number"
                  min={1}
                  max={65535}
                  aria-label="调试端口"
                  value={debugPort}
                  onChange={(event) => {
                    setDebugPort(event.target.value);
                    setDiscoveredTargets(null);
                    setDiscoverError(null);
                  }}
                  className="h-9 w-24 bg-input"
                />
                <Button
                  type="button"
                  size="lg"
                  variant="outline"
                  disabled={discoverBusy}
                  onClick={() => void discoverTargets()}
                  className="shrink-0 bg-input"
                >
                  {discoverBusy ? "探测中…" : "发现标签页"}
                </Button>
              </div>
            }
          />
          {discoverError ? (
            <div
              role="alert"
              className="border-t border-border px-4 py-3 text-ui-base text-destructive"
            >
              {discoverError}
            </div>
          ) : null}
          {discoveredTargets ? (
            discoveredTargets.targets.length === 0 ? (
              <div className="border-t border-border px-4 py-3 text-ui-base text-foreground-subtle">
                暂无可附着标签页
              </div>
            ) : (
              <ul
                aria-label="调试浏览器标签页"
                className="divide-y divide-border border-t border-border"
              >
                {discoveredTargets.targets.map((target) => (
                  <li
                    key={target.id}
                    className="flex items-center justify-between gap-3 px-4 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-ui-base font-medium text-foreground">
                        {target.title || "未命名标签页"}
                      </div>
                      <div className="truncate text-ui-xs text-foreground-subtle">
                        {target.url}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={cdpBusy}
                      aria-label={`附着 ${target.title || target.url}`}
                      onClick={() => void attachTarget(target.id)}
                      className="shrink-0 bg-input"
                    >
                      附着
                    </Button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </SettingsGroupCard>
      </section>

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
    </div>
  );
}
