import type {
  VoiceDiagnoseReport,
  VoiceModelCandidate,
  VoiceSettings,
} from "@kenfutwork/shared";
import { Button } from "@zui/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { LoaderCircleIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * 设置 → 语音（code-ui 管理文档分区）。
 *
 * KenFutWork 语音助手（听/想/说）的档位、模型下载与性能检测；数据面是本机
 * 服务端 `/api/voice/*`（cookie 认证，经宿主 client 的统一 apiBase）。
 * 文案只写标签，不写句子（用户口径 2026-09-27）；检测不足给数字读数，
 * 理由与推导留在 docs/插件/语音助手插件规划.md。检测阈值与 web 侧
 * `lib/voice-profile.ts` 同口径（RTF ≤ 1、TTFT ≤ 3s、速率 ≥ 5t/s）。
 */

type SegmentKey = "listen" | "think" | "speak";

const SEGMENTS: Array<{ key: SegmentKey; label: string }> = [
  { key: "listen", label: "语音识别" },
  { key: "think", label: "对话模型" },
  { key: "speak", label: "语音播报" },
];

export interface VoiceDataClient {
  request<T>(path: string, body?: unknown): Promise<T>;
  requestWithSignal<T>(
    path: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<T>;
  putRequest<T>(path: string, body: unknown): Promise<T>;
  deleteRequest<T>(path: string): Promise<T>;
}

export function VoiceSection({ client }: { client: VoiceDataClient }) {
  const [settings, setSettings] = useState<VoiceSettings | null>(null);
  const [models, setModels] = useState<VoiceModelCandidate[]>([]);
  const [report, setReport] = useState<VoiceDiagnoseReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const diagnoseAbort = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    try {
      const [settingsResponse, modelsResponse, diagnoseResponse] =
        await Promise.all([
          client.request<{ settings: VoiceSettings }>("/api/voice/settings"),
          client.request<{ models: VoiceModelCandidate[] }>(
            "/api/voice/models",
          ),
          client.request<{ report: VoiceDiagnoseReport | null }>(
            "/api/voice/diagnose",
          ),
        ]);
      setSettings(settingsResponse.settings);
      setModels(modelsResponse.models);
      setReport(diagnoseResponse.report);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "读取失败");
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const downloading = models.some(
    (model) => model.download.state === "downloading",
  );
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(() => {
      void client
        .request<{ models: VoiceModelCandidate[] }>("/api/voice/models")
        .then((response) => setModels(response.models))
        .catch(() => undefined);
    }, 1_000);
    return () => clearInterval(timer);
  }, [client, downloading]);

  const advice = useMemo(() => adviceOf(report), [report]);

  const patch = useCallback(
    async (body: Record<string, unknown>, label: string) => {
      setBusy(label);
      setMessage(null);
      try {
        const response = await client.putRequest<{ settings: VoiceSettings }>(
          "/api/voice/settings",
          body,
        );
        setSettings(response.settings);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "保存失败");
      } finally {
        setBusy(null);
      }
    },
    [client],
  );

  const recommendation = useMemo(() => recommendVoiceModels(models), [models]);

  const selectByValue = useCallback(
    (segment: SegmentKey, value: string) => {
      if (value === "none") return patch({ [segment]: null }, segment);
      const candidate = models.find((model) => modelValue(model) === value);
      if (!candidate) return Promise.resolve();
      return patch(
        {
          [segment]: {
            kind: candidate.kind,
            id: candidate.id,
            ...(candidate.model ? { model: candidate.model } : {}),
          },
        },
        segment,
      );
    },
    [models, patch],
  );

  const applyAdvice = useCallback(() => {
    const body: Record<string, unknown> = {
      mode: advice.recommendedMode,
      speakReplies: advice.recommendedSpeakReplies,
    };
    for (const segment of SEGMENTS) {
      const pick = recommendation[segment.key];
      if (!pick) continue;
      body[segment.key] = {
        kind: pick.kind,
        id: pick.id,
        ...(pick.model ? { model: pick.model } : {}),
      };
    }
    void patch(body, "advice");
  }, [advice, patch, recommendation]);

  /**
   * 内置模型的下载 / 取消。这条设置页原先没有下载入口，选了未下载的模型后
   * 「重新检测」只能失败（朗读/转换永远量不出来）——所以下载动作就放在模型行上。
   */
  const modelAction = useCallback(
    async (candidate: VoiceModelCandidate) => {
      const key = modelBusyKey(candidate);
      setBusy(key);
      setMessage(null);
      try {
        const path = `/api/voice/models/${encodeURIComponent(candidate.id)}/download`;
        const response =
          candidate.download.state === "downloading"
            ? await client.deleteRequest<{ model: VoiceModelCandidate }>(path)
            : await client.request<{ model: VoiceModelCandidate }>(path, {});
        setModels((current) =>
          current.map((entry) =>
            entry.kind === "builtin" && entry.id === response.model.id
              ? response.model
              : entry,
          ),
        );
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "下载失败");
      } finally {
        setBusy(null);
      }
    },
    [client],
  );

  const runDiagnose = useCallback(async () => {
    const controller = new AbortController();
    diagnoseAbort.current = controller;
    setDiagnosing(true);
    setMessage(null);
    try {
      const response = await client.requestWithSignal<{
        report: VoiceDiagnoseReport;
      }>("/api/voice/diagnose", {}, controller.signal);
      setReport(response.report);
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage(error instanceof Error ? error.message : "检测失败");
      }
    } finally {
      if (diagnoseAbort.current === controller) {
        diagnoseAbort.current = null;
        setDiagnosing(false);
      }
    }
  }, [client]);

  if (loading || !settings) {
    return (
      <div className="space-y-2 p-4 text-ui-sm text-foreground-subtle">
        读取中…
      </div>
    );
  }

  return (
    <section aria-label="语音" className="w-full space-y-4">
      <div className="space-y-3">
        {/* 语音模式 + 三段模型：一张卡片 */}
        <div className="w-full overflow-hidden rounded-xl border border-border bg-card">
          <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-3">
            <span className="text-ui-base text-foreground">语音模式</span>
            <fieldset className="min-w-0" aria-label="语音模式">
              <div className="inline-flex rounded-full bg-background p-0.5">
                {(
                  [
                    { value: "transcribe" as const, label: "仅语音转文字" },
                    { value: "loop" as const, label: "语音对话" },
                  ] satisfies Array<{
                    value: VoiceSettings["mode"];
                    label: string;
                  }>
                ).map((option) => (
                  <label
                    key={option.value}
                    className="cursor-pointer rounded-full px-3 py-1 text-ui-sm font-medium text-foreground-subtle transition-colors has-[:checked]:bg-card has-[:checked]:text-foreground has-[:checked]:shadow-xs"
                  >
                    <input
                      type="radio"
                      name="voice-mode"
                      value={option.value}
                      checked={settings.mode === option.value}
                      onChange={() =>
                        void patch({ mode: option.value }, "mode")
                      }
                      className="sr-only"
                    />
                    {option.label}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
          {SEGMENTS.filter(
            (segment) => settings.mode === "loop" || segment.key === "listen",
          ).map((segment) => {
            const selected = findSelected(models, settings[segment.key]);
            const needsDownload =
              selected !== undefined &&
              selected.kind === "builtin" &&
              selected.download.state !== "ready";
            return (
              <div
                key={segment.key}
                className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 last:border-b-0"
              >
                <span className="text-ui-base text-foreground">
                  {segment.label}
                </span>
                <div className="flex min-w-0 items-center gap-2">
                  {needsDownload ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy === modelBusyKey(selected)}
                      onClick={() => void modelAction(selected)}
                    >
                      {selected.download.state === "downloading"
                        ? `取消 ${downloadPercent(selected)}%`
                        : `下载 ${formatBytes(selected.sizeBytes)}`}
                    </Button>
                  ) : null}
                  <Select
                    value={selectionValue(settings[segment.key])}
                    onValueChange={(value) =>
                      void selectByValue(segment.key, value)
                    }
                  >
                    <SelectTrigger size="lg" className="w-[300px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent side="top" align="end">
                      <SelectItem value="none">不用</SelectItem>
                      {models
                        .filter((model) => model.segment === segment.key)
                        .map((candidate) => (
                          <SelectItem
                            key={modelValue(candidate)}
                            value={modelValue(candidate)}
                            disabled={Boolean(candidate.unavailableReason)}
                          >
                            {candidate.label}
                            {candidate.unavailableReason === undefined
                              ? ` · ${candidateMeta(candidate)}`
                              : ` · ${candidate.unavailableReason}`}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            );
          })}
        </div>

        {/* 性能检测：硬件 + 每段推荐 */}
        <div className="w-full overflow-hidden rounded-xl border border-border bg-card">
          <div className="flex w-full items-center justify-between gap-2 px-4 py-3">
            <span className="text-ui-base font-medium text-foreground">
              性能检测
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  diagnosing
                    ? diagnoseAbort.current?.abort()
                    : void runDiagnose()
                }
              >
                {diagnosing ? (
                  <>
                    <LoaderCircleIcon className="size-3.5 animate-spin" />
                    取消检测
                  </>
                ) : (
                  "重新检测"
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy === "advice"}
                onClick={applyAdvice}
              >
                应用推荐
              </Button>
            </div>
          </div>
          {report ? (
            <div className="w-full space-y-1 border-t border-border px-4 py-3 text-ui-base text-foreground-subtle">
              <p>
                CPU {report.hardware.cpuModel} · {report.hardware.cpuCores} 核 ·
                内存 {formatBytes(report.hardware.totalMemoryBytes)}
              </p>
              <p>
                {report.hardware.gpu
                  ? `GPU ${report.hardware.gpu}`
                  : "未检测到 GPU"}
                {report.hardware.gpuMemoryBytes === undefined
                  ? ""
                  : ` · 显存 ${formatBytes(report.hardware.gpuMemoryBytes)}`}
              </p>
              <p className="pt-1">
                推荐模式：
                {advice.recommendedMode === "loop"
                  ? "语音对话"
                  : "仅语音转文字"}
              </p>
              <p>推荐模型：</p>
              {SEGMENTS.filter(
                (segment) =>
                  settings.mode === "loop" || segment.key === "listen",
              ).map((segment) => {
                const selected = findSelected(models, settings[segment.key]);
                const pick = recommendation[segment.key];
                const status = formatSegmentStatus(
                  report,
                  segment.key,
                  selected,
                  pick,
                );
                return (
                  <p key={segment.key}>
                    {segment.label}：{status}
                  </p>
                );
              })}
            </div>
          ) : null}
        </div>

        {message ? (
          <p role="status" className="text-ui-base text-destructive">
            {message}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

function modelValue(candidate: VoiceModelCandidate): string {
  return `${candidate.kind}:${candidate.id}:${candidate.model ?? ""}`;
}

function selectionValue(selection: VoiceSettings[SegmentKey]): string {
  if (!selection) return "none";
  return `${selection.kind}:${selection.id}:${selection.model ?? ""}`;
}

/** 当前选中的候选（下载按钮要按它的下载态决定文案与动作）。 */
function findSelected(
  models: readonly VoiceModelCandidate[],
  selection: VoiceSettings[SegmentKey],
): VoiceModelCandidate | undefined {
  if (!selection) return undefined;
  return models.find(
    (candidate) =>
      candidate.kind === selection.kind &&
      candidate.id === selection.id &&
      (candidate.model ?? "") === (selection.model ?? ""),
  );
}

function modelBusyKey(candidate: VoiceModelCandidate): string {
  return `model:${candidate.kind}:${candidate.id}`;
}

function downloadPercent(candidate: VoiceModelCandidate): number {
  const { downloadedBytes, totalBytes } = candidate.download;
  if (totalBytes <= 0) return 0;
  return Math.min(100, Math.floor((downloadedBytes / totalBytes) * 100));
}

/** 选择器里的一行标签：来源 + 体积（未下载要说清，否则会以为选了就能用）。 */
function candidateMeta(candidate: VoiceModelCandidate): string {
  const source = candidate.kind === "builtin" ? "本机" : "在线";
  if (candidate.kind === "builtin" && candidate.download.state !== "ready") {
    return candidate.download.state === "downloading"
      ? `${source} · 下载中`
      : `${source} · 未下载`;
  }
  return candidate.sizeBytes > 0
    ? `${source} · ${formatBytes(candidate.sizeBytes)}`
    : source;
}

/**
 * 每段的速度读数：实测优先，未实测才回退到候选的预估标注；
 * 在线端点没有统一读数，未实测就说「未实测」。
 *
 * 「听」段与「想」段统一报「首字」——用户读的是「说完到出字要等多久」，同一个词才可比。
 * 取值：稳态取「实时率 × 音频时长」（整段返回的耗时，就是这一次的等待），
 * 没有稳态样本时取首次调用耗时（含模型载入，正是第一次说话实际等的时间）。
 * 「说」段只保留首包耗时；倍速是实时率换算，界面上不出现。
 */
/**
 * 性能检测里的单行可读状态：
 * - 优先反映当前选中模型的实时下载态与就绪态，不再把本地绝对路径与内部代号
 *   （「听/想/说」段、C:\Users\...）直接铺到用户界面上。
 */
function formatSegmentStatus(
  report: VoiceDiagnoseReport | null,
  segment: SegmentKey,
  selected: VoiceModelCandidate | undefined,
  pick: VoiceModelCandidate | undefined,
): string {
  if (
    selected?.kind === "builtin" &&
    selected.download.state === "downloading"
  ) {
    return `下载中（${downloadPercent(selected)}%）`;
  }
  const result = report?.[segment];
  if (result?.state === "measured") {
    const metric = segmentMetric(report, segment);
    return pick
      ? `${pick.label}（${pick.kind === "builtin" ? "本机" : "在线"}） · ${metric}`
      : metric;
  }
  if (
    (selected?.kind === "builtin" && selected.download.state !== "ready") ||
    (result && /模型文件缺失|模型未下载|未下载/u.test(result.summary))
  ) {
    return "模型未下载（点击上方下载）";
  }
  if (!selected || (result && /未选择/u.test(result.summary))) {
    return "未选择模型（请在上方选择）";
  }
  if (result) {
    const cleaned = sanitizeDiagnoseReason(result.summary);
    return cleaned || "检测未就绪";
  }
  const metric = segmentMetric(report, segment);
  return pick
    ? `${pick.label}（${pick.kind === "builtin" ? "本机" : "在线"}） · ${metric}`
    : metric;
}

/** 剥离内部段落代号与本机绝对路径，保留用户可读的简短原因。 */
function sanitizeDiagnoseReason(raw: string): string {
  return raw
    .replace(/^[「『]?[听说想][」』]?段?(?:探测|检测)失败[：:]\s*/u, "")
    .replace(/[（(][^）)]*(?:[A-Za-z]:\\|\/models\/)[^）)]*[）)]/gu, "")
    .replace(/[A-Za-z]:\\[^\s、，。；）)]+/gu, "")
    .replace(/\/(?:Users|home|var|opt|tmp|app)\/[^\s、，。；）)]+/gu, "")
    .replace(/到「设置\s*→\s*语音」点「下载」[。.]?/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/[：:、，]+$/u, "")
    .trim();
}

function segmentMetric(
  report: VoiceDiagnoseReport | null,
  segment: SegmentKey,
): string {
  const result = report?.[segment];
  if (!result) return "未实测";
  if (result.state !== "measured")
    return sanitizeDiagnoseReason(result.summary);
  if (segment === "listen") {
    const rtf = result.listen?.rtfMedian;
    const clipSeconds = result.listen?.lastClipSeconds;
    if (rtf !== undefined && clipSeconds !== undefined) {
      return `首字 ${(rtf * clipSeconds).toFixed(1)}s`;
    }
    const load = result.listen?.modelLoadMs;
    return load === undefined ? "已就绪" : `首字 ${(load / 1000).toFixed(1)}s`;
  }
  if (segment === "speak") {
    return result.summary.replace(/\s*·?\s*比实时[快慢].*$/, "");
  }
  return result.summary;
}

/** 每段的首选来源：听/说优先本机离线（离线、隐私），想优先在线实例（质量）。 */
const SEGMENT_PREFERENCE: Record<SegmentKey, "builtin" | "instance"> = {
  listen: "builtin",
  think: "instance",
  speak: "builtin",
};

/** 每段的推荐模型：同段可选项里按首选来源挑，没有再退回同段第一项。 */
export function recommendVoiceModels(
  candidates: readonly VoiceModelCandidate[],
): Partial<Record<SegmentKey, VoiceModelCandidate>> {
  const usable = candidates.filter(
    (candidate) =>
      candidate.unavailableReason === undefined &&
      // 未下载的内置模型选上也测不了：推荐不能推一个点下去只会报缺失的档
      (candidate.kind !== "builtin" || candidate.download.state === "ready"),
  );
  const picked: Partial<Record<SegmentKey, VoiceModelCandidate>> = {};
  for (const segment of ["listen", "think", "speak"] as const) {
    const pool = usable.filter((candidate) => candidate.segment === segment);
    const choice =
      pool.find(
        (candidate) => candidate.kind === SEGMENT_PREFERENCE[segment],
      ) ?? pool[0];
    if (choice) picked[segment] = choice;
  }
  return picked;
}

type VoiceProfileAdvice = {
  recommendedMode: VoiceSettings["mode"];
  recommendedSpeakReplies: boolean;
};

function adviceOf(report: VoiceDiagnoseReport | null): VoiceProfileAdvice {
  if (!report) {
    return { recommendedMode: "transcribe", recommendedSpeakReplies: false };
  }
  // 检测判定沿用 web 侧 lib/voice-profile 的阈值口径；这里只消费实测结论。
  const asrOk =
    report.listen.state !== "measured" ||
    (report.listen.listen?.rtfMedian !== undefined &&
      report.listen.listen.rtfMedian <= 1);
  const think = report.think.think;
  const llmOk =
    report.think.state !== "measured" ||
    !think ||
    (think.ttftSeconds <= 3 &&
      (think.tokensPerSecond === undefined || think.tokensPerSecond >= 5));
  return asrOk && llmOk
    ? { recommendedMode: "loop", recommendedSpeakReplies: false }
    : { recommendedMode: "transcribe", recommendedSpeakReplies: false };
}
