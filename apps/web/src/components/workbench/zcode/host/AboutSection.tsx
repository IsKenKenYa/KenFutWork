import {
  type RuntimeCapabilitiesResponse,
  runtimeCapabilitiesResponseSchema,
} from "@kenfutwork/shared";
import appLogoUrl from "@zui/assets/kenfutwork-mark.png";
import { Badge } from "@zui/components/ui/badge.js";
import { Button } from "@zui/components/ui/button.js";
import { useDesktopUpdateMenu } from "@zui/hooks/useDesktopUpdateMenu.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { Check, Copy, ExternalLink, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { getSurfaceApiBase, surfaceJson } from "./surfaceApi";

// png 的环境声明有两套：zcode 构建里是 vite/client 的 string，
// web 工程里是 next 的 StaticImageData——运行时（code-ui vite 构建）恒为 string。
const logoSrc = appLogoUrl as unknown as string;

/**
 * 设置 → 关于（宿主件，T16）。
 *
 * 恢复旧版独立关于页（`apps/web/src/components/workbench/about-section.tsx`）的信息面板
 * 形态：标识 + 产品名 + 一句话 + 服务端 + 地址 + 第三方许可 + 隐私承诺 + 法律文档，全部居中。
 * code-ui 是独立静态应用、不与 web 应用共享模块，故按同一契约在宿主侧重实现；数据面仍走
 * `/api/health`（cookie 会话，与 surfaceApi 同口径）。
 *
 * 「检查更新」走 vendored 桌面更新缝（useDesktopUpdateMenu → executeDesktopCommand /
 * onUpdateStateChanged），与帮助菜单同一入口；非桌面形态或 Preview 身份按平台能力如实隐藏。
 * 产品名后不写版本号：`/api/health` 的 version 是服务端包版本，只随「服务端」行如实出现。
 */

/** 第三方模型的许可署名（与旧关于页同源；Kokoro Apache-2.0、espeak-ng 数据 GPL-3.0）。 */
const THIRD_PARTY_NOTICES: ReadonlyArray<readonly [string, string]> = [
  ["SenseVoiceSmall", "FunASR 许可"],
  ["sherpa-onnx", "Apache-2.0"],
  ["Silero VAD", "MIT"],
  ["Kokoro 多语版", "Apache-2.0"],
  ["espeak-ng 数据", "GPL-3.0"],
];

/** 法律文档：仓库根的属主文件，只给链接与标签，不在界面里复述条款。 */
const LEGAL_DOCUMENTS: ReadonlyArray<readonly [string, string]> = [
  [
    "最终用户许可协议",
    "https://github.com/IsKenKenYa/KenFutWork/blob/main/legal/EULA.md",
  ],
  [
    "隐私政策",
    "https://github.com/IsKenKenYa/KenFutWork/blob/main/legal/PRIVACY.md",
  ],
  [
    "第三方声明",
    "https://github.com/IsKenKenYa/KenFutWork/blob/main/legal/THIRD-PARTY-NOTICES.md",
  ],
];

interface HealthPayload {
  ok: boolean;
  version: string;
  service: string;
}

export function HostAboutSection({
  isDesktop = false,
}: {
  isDesktop?: boolean;
}) {
  const { intl } = useZCodeIntl();
  const updateMenu = useDesktopUpdateMenu(isDesktop);
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [capabilities, setCapabilities] =
    useState<RuntimeCapabilitiesResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    surfaceJson<HealthPayload>("/api/health")
      .then((payload) => {
        if (!cancelled) setHealth(payload);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    surfaceJson<unknown>("/api/system/runtime-capabilities")
      .then((payload) => runtimeCapabilitiesResponseSchema.parse(payload))
      .then((parsed) => {
        if (!cancelled) setCapabilities(parsed);
      })
      .catch(() => {
        // 能力自省接口暂不可用时不阻塞关于页健康状态展示
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const server = failed
    ? "未连接"
    : health
      ? `${health.service} · v${health.version}`
      : "读取中…";
  const address = getSurfaceApiBase();
  const statusDotClass = failed
    ? "bg-destructive"
    : health?.ok
      ? "bg-emerald-500"
      : "bg-foreground-subtle/50 animate-pulse";

  const handleCopyAddress = async () => {
    if (!address || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板权限受限时静默保留地址文本
    }
  };

  return (
    <section
      aria-label="关于"
      className="mx-auto w-full max-w-lg space-y-5 py-6"
    >
      <div className="rounded-2xl border border-border bg-surface/60 px-6 py-7 text-center">
        <div className="mx-auto mb-3.5 flex size-14 items-center justify-center rounded-2xl border border-border/80 bg-background/80">
          {/* biome-ignore lint/performance/noImgElement: code-ui 是 vite 独立构建（无 next/image），与 vendored WindowsTopLeftLogo 同一口径 */}
          <img
            src={logoSrc}
            alt="KenFutWork"
            className="brand-mark-on-dark h-8 w-auto select-none"
            draggable={false}
          />
        </div>
        <p className="text-lg font-semibold tracking-tight text-foreground">
          KenFutWork
        </p>
        <p className="mt-1 text-ui-sm text-foreground-subtle">
          BYOK 的 AI 工作台
        </p>

        <div className="mt-5 flex flex-col items-center gap-2.5">
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-background/80 px-3.5 py-1 text-ui-sm text-foreground">
            <span
              className={`size-2 shrink-0 rounded-full ${statusDotClass}`}
              aria-hidden="true"
            />
            <span className="break-all font-medium">{server}</span>
          </div>

          {capabilities ? (
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <Badge variant="outline">
                {capabilities.deploymentMode === "cloud"
                  ? "云端模式"
                  : "本地优先"}
              </Badge>
              <Badge
                variant={
                  capabilities.cloudAgentConfigured ? "default" : "secondary"
                }
              >
                {capabilities.cloudAgentConfigured
                  ? "云端 Agent 已连接"
                  : "本地 Agent"}
              </Badge>
              <Badge variant="outline">
                {capabilities.storageDriver === "cloud-object"
                  ? "云端对象存储"
                  : "本地文件夹存储"}
              </Badge>
            </div>
          ) : null}

          {address ? (
            <div className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border/70 bg-background/50 py-1 pr-1.5 pl-3 text-ui-xs text-foreground-subtle">
              <span className="truncate font-mono">{address}</span>
              <Button
                bare
                type="button"
                aria-label="复制服务地址"
                onClick={() => void handleCopyAddress()}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
              >
                {copied ? (
                  <Check
                    className="size-3.5 text-emerald-500"
                    aria-hidden="true"
                  />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )}
              </Button>
            </div>
          ) : null}
        </div>

        {updateMenu.visible ? (
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="mt-5"
            disabled={updateMenu.disabled}
            onClick={updateMenu.checkForUpdates}
          >
            {intl.formatMessage(
              { id: updateMenu.labelId },
              updateMenu.labelValues,
            )}
          </Button>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-surface/40">
        <div className="flex items-center justify-between gap-3 border-b border-border/80 px-4 py-2.5">
          <span className="text-ui-xs font-medium text-foreground-subtle">
            第三方模型许可
          </span>
          <span className="inline-flex items-center gap-1.5 text-ui-xs text-foreground-subtle">
            <ShieldCheck
              className="size-3.5 shrink-0 text-emerald-500"
              aria-hidden="true"
            />
            <span>本地处理 · 录音不留存</span>
          </span>
        </div>
        <ul className="divide-y divide-border/60">
          {THIRD_PARTY_NOTICES.map(([name, license]) => (
            <li
              key={name}
              className="flex items-center justify-between gap-4 px-4 py-2.5 text-ui-sm"
            >
              <span className="font-medium text-foreground">{name}</span>
              <span className="shrink-0 rounded-md border border-border/80 bg-background/60 px-2 py-0.5 font-mono text-ui-xs text-foreground-subtle">
                {license}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <nav
        aria-label="法律文档"
        className="flex flex-wrap items-center justify-center gap-2 pt-1"
      >
        {LEGAL_DOCUMENTS.map(([label, href]) => (
          <a
            key={href}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-surface/40 px-3 py-1.5 text-ui-xs text-foreground-subtle transition-colors hover:border-border hover:bg-hover hover:text-foreground"
          >
            <span>{label}</span>
            <ExternalLink
              className="size-3 shrink-0 opacity-70"
              aria-hidden="true"
            />
          </a>
        ))}
      </nav>
    </section>
  );
}
