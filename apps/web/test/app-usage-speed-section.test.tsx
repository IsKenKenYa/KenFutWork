import { cleanup, render, screen } from "@testing-library/react";
import type { AppUsageSnapshot } from "@zcode/shared";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider.js";
import { AppUsageSpeedSection } from "@zui/settings/usage-stats/AppUsageSpeedSection.js";
import { afterEach, expect, test } from "vitest";

afterEach(() => cleanup());

function makeSnapshot(
  overrides: Partial<AppUsageSnapshot> = {},
): AppUsageSnapshot {
  return {
    range: "7d",
    generatedAt: 1_700_000_000_000,
    timeZone: "Asia/Shanghai",
    source: "agent-db",
    summary: {
      totalTokens: 1000,
      inputTokens: 600,
      outputTokens: 400,
      reasoningTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      cacheHitRate: 0,
      totalSessions: 2,
      totalTurns: 4,
      toolCallCount: 0,
      toolErrorRate: 0,
      modelErrorRate: 0,
      avgTimeToFirstTokenMs: null,
      avgTurnDurationMs: null,
      activeDays: 1,
      currentStreakDays: 1,
      longestSessionMs: 0,
      longestStreakDays: 1,
      peakDayTokens: 1000,
      favoriteModel: null,
    },
    heatmap: { startDate: null, endDate: null, maxTokens: 0, weeks: [] },
    dailyModelUsage: [],
    models: [],
    tools: [],
    ...overrides,
  };
}

test("展示各模型与各供应商模型的平均速度与采样次数", () => {
  render(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <AppUsageSpeedSection
        snapshot={makeSnapshot({
          modelSpeeds: [
            {
              modelId: "deepseek-v3",
              avgTokensPerSecond: 64.2,
              outputTokens: 642,
              durationMs: 10_000,
              sampleCount: 5,
            },
          ],
          providerModelSpeeds: [
            {
              providerInstanceId: "p-1",
              providerName: "DeepSeek 官方",
              modelId: "deepseek-v3",
              avgTokensPerSecond: 72.5,
              outputTokens: 290,
              durationMs: 4_000,
              sampleCount: 2,
            },
            {
              providerInstanceId: "p-2",
              providerName: "SiliconFlow",
              modelId: "deepseek-v3",
              avgTokensPerSecond: 58.7,
              outputTokens: 352,
              durationMs: 6_000,
              sampleCount: 3,
            },
          ],
        })}
      />
    </ZCodeIntlProvider>,
  );

  expect(screen.getByText("模型平均速度")).toBeTruthy();
  expect(screen.getByText("各模型平均速度")).toBeTruthy();
  expect(screen.getByText("各供应商模型平均速度")).toBeTruthy();
  expect(screen.getByText("64.2 tok/s")).toBeTruthy();
  expect(screen.getByText("72.5 tok/s")).toBeTruthy();
  expect(screen.getByText("58.7 tok/s")).toBeTruthy();
  expect(screen.getByText("DeepSeek 官方")).toBeTruthy();
  expect(screen.getByText("SiliconFlow")).toBeTruthy();
  expect(screen.getByText("5 次采样")).toBeTruthy();
});

test("无速度样本时展示空态提示", () => {
  render(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <AppUsageSpeedSection
        snapshot={makeSnapshot({ modelSpeeds: [], providerModelSpeeds: [] })}
      />
    </ZCodeIntlProvider>,
  );

  expect(screen.getByText("暂无速度统计数据")).toBeTruthy();
});
