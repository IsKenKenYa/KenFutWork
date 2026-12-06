"use client";

import {
  harnessStorageMetricsResponseSchema,
  type InstanceSettings,
} from "@kenfutwork/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type AgentGovernanceSettings,
  selectAgentGovernanceSettings,
} from "@/lib/agent-governance-settings";
import { getServerBaseUrl } from "@/lib/env";
import { SETTINGS_ROW, SETTINGS_TITLE } from "@/lib/settings-layout";
import {
  type SaveInstanceSettings,
  useInstanceSettings,
} from "@/lib/use-instance-settings";
import { AgentGovernanceSection } from "./agent-governance-section";
import { Button } from "./ui/button";
import { ListError, ListLoading } from "./workbench/list-state";

type StorageMetrics = ReturnType<
  typeof harnessStorageMetricsResponseSchema.parse
>;

function formatStorageBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function HarnessStorageMetricsBar({ enabled }: { enabled: boolean }) {
  const [metrics, setMetrics] = useState<StorageMetrics | null>(null);
  const [loading, setLoading] = useState(false);

  const loadMetrics = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(
        `${getServerBaseUrl()}/api/instance/harness-storage-metrics`,
        { credentials: "include" },
      );
      if (!response.ok) return;
      const parsed = harnessStorageMetricsResponseSchema.safeParse(
        await response.json(),
      );
      if (parsed.success) setMetrics(parsed.data);
    } catch {
      // 存储读数读取失败不阻塞治理表单渲染
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void loadMetrics();
  }, [enabled, loadMetrics]);

  const pgBytes = useMemo(
    () =>
      metrics?.pgRelations.reduce((sum, item) => sum + item.physicalBytes, 0) ??
      0,
    [metrics],
  );

  if (!metrics) return null;

  return (
    <section className="mb-4 rounded-lg border border-border/60 p-3">
      <div className={SETTINGS_ROW}>
        <div className={SETTINGS_TITLE}>会话存储容量</div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span>
            {`${formatStorageBytes(metrics.instance.objectBytes + pgBytes)} · ${metrics.instance.objectCount} 对象`}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void loadMetrics()}
          >
            刷新
          </Button>
        </div>
      </div>
    </section>
  );
}

/** Design 与 Code 共用这一处治理选择/部分保存；不另建配置或再次 GET。 */
export function AgentGovernanceSettingsView({
  settings,
  save,
}: {
  settings: InstanceSettings;
  save: SaveInstanceSettings;
}) {
  const initial = useMemo(
    () => selectAgentGovernanceSettings(settings),
    [settings],
  );
  const onSave = useCallback(
    async (next: AgentGovernanceSettings) => {
      const saved = await save(next);
      if (!saved) throw new Error("设置页面已变化，请重新加载后保存。");
    },
    [save],
  );
  return <AgentGovernanceSection initial={initial} onSave={onSave} />;
}

/** Code 已有实例弹窗的治理内容；首个成功响应之前只显示加载或错误。 */
export function AgentGovernanceSettingsPanel({
  enabled,
}: {
  enabled: boolean;
}) {
  const settings = useInstanceSettings(enabled, null);
  if (!enabled) return null;
  if (settings.status === "loading")
    return <ListLoading label="正在加载 Agent 治理设置…" rows={2} />;
  if (settings.error)
    return (
      <div className="space-y-3">
        <ListError message={settings.error} />
        <Button
          type="button"
          variant="outline"
          onClick={() => void settings.reload()}
        >
          重新加载
        </Button>
      </div>
    );
  if (!settings.settings) return null;
  return (
    <div>
      <HarnessStorageMetricsBar enabled={enabled} />
      <AgentGovernanceSettingsView
        settings={settings.settings}
        save={settings.save}
      />
    </div>
  );
}
