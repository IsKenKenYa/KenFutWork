"use client";

import type { ModelInfo } from "@kenfutwork/shared";
import { Bot, ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import {
  type AgentSubagentListResponse,
  fetchInstanceSettings,
  fetchModels,
  fetchSubagents,
  updateInstanceSettings,
} from "@/lib/server-api";
import { SETTINGS_CONTROL_WIDTH } from "@/lib/settings-layout";
import {
  resolveRoleModelOptions,
  resolveRoleReasoningOptions,
  type SubagentModelOverrides,
  updateSubagentRoleOverride,
} from "@/lib/subagent-overrides";

/**
 * 设置 → 子智能体（R5-2：参考图里的「子智能体」条目）。
 *
 * 内容来自 `GET /api/agent/subagents`，而那份清单**就是 agent 装配处用的那一份**
 * ——所以这里列出的子代理真的会被派活，
 * 同时支持为每个角色单独指定模型与思考档位覆盖（未选时继承父会话设置）。
 */
/** 声明的子代理（带 tools）与内置分发工具（不带）合成一行行同形状的展示条目。 */
function subagentRows(data: AgentSubagentListResponse): Array<{
  name: string;
  label: string;
  description: string;
  tools?: string[];
  configurable: boolean;
}> {
  return [
    ...data.subagents.map((entry) => ({ ...entry, configurable: true })),
    ...data.builtin.map((entry) => ({ ...entry, configurable: false })),
  ];
}

export function SubagentsSection({
  accessToken,
}: {
  accessToken: string | null;
}) {
  const [data, setData] = useState<AgentSubagentListResponse | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [overrides, setOverrides] = useState<SubagentModelOverrides>({});
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const overridesRef = useRef<SubagentModelOverrides>({});
  const savingInFlight = useRef(false);
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSettingsLoaded(false);
    Promise.all([
      fetchSubagents(accessToken),
      fetchInstanceSettings(accessToken),
      fetchModels(accessToken),
    ])
      .then(([subagentsRes, settingsRes, modelList]) => {
        if (cancelled) return;
        const loadedOverrides = settingsRes?.settings?.subagentModelOverrides;
        if (!loadedOverrides || typeof loadedOverrides !== "object") {
          setError("实例设置响应不完整");
          return;
        }
        setData(subagentsRes);
        setModels(Array.isArray(modelList) ? modelList : []);
        overridesRef.current = loadedOverrides;
        setOverrides(loadedOverrides);
        setSettingsLoaded(true);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "读取子智能体设置失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken]);

  async function saveRolePatch(
    roleName: string,
    patch: { model?: string; reasoningLevel?: string },
  ) {
    if (!settingsLoaded || savingInFlight.current) return;
    const next = updateSubagentRoleOverride(
      overridesRef.current,
      roleName,
      patch,
    );
    savingInFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      const saved = await updateInstanceSettings(accessToken, {
        subagentModelOverrides: next,
      });
      const persisted = saved?.settings?.subagentModelOverrides ?? next;
      overridesRef.current = persisted;
      setOverrides(persisted);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "保存子智能体设置失败");
    } finally {
      savingInFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <section aria-label="子智能体设置">
      <h3 className="mb-1 text-base font-medium">子智能体</h3>
      <p className="mb-3 text-sm text-muted-foreground">
        运行记录见 Code 子代理目录
      </p>

      {error ? (
        <p
          role="alert"
          className="mb-3 rounded-md border border-destructive/40 bg-destructive/5 px-2 py-1.5 text-xs text-destructive"
        >
          {error}
        </p>
      ) : null}
      {!data ? (
        error ? null : (
          <p className="text-sm text-muted-foreground">正在读取…</p>
        )
      ) : (
        <div className="space-y-3">
          <ul className="divide-y rounded-lg border">
            {subagentRows(data).map((entry) => {
              const currentModel = overrides[entry.name]?.model ?? "";
              const currentReasoning =
                overrides[entry.name]?.reasoningLevel ?? "";
              const modelOptions = resolveRoleModelOptions(
                models,
                currentModel,
              );
              const reasoningOptions = resolveRoleReasoningOptions(
                models,
                currentModel,
                currentReasoning,
              );
              const disabled = !settingsLoaded || saving;
              return (
                <li
                  key={entry.name}
                  className="flex items-start justify-between gap-3 px-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <Bot className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">
                        {entry.label}
                        <code className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          {entry.name}
                        </code>
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {entry.description}
                      </p>
                      {entry.tools && entry.tools.length > 0 ? (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          工具：{entry.tools.join("、")}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {entry.configurable ? (
                    <div className="flex shrink-0 items-center gap-2">
                      {modelOptions.length > 0 ? (
                        <Select
                          value={currentModel}
                          disabled={disabled}
                          onValueChange={(value) =>
                            void saveRolePatch(entry.name, {
                              model: value,
                            })
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label={`${entry.label}模型`}
                            className={`${SETTINGS_CONTROL_WIDTH} h-8 text-xs`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="">继承当前模型</SelectItem>
                            {modelOptions.map((option) => (
                              <SelectItem
                                key={option.value}
                                value={option.value}
                              >
                                {option.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : null}
                      <Select
                        value={currentReasoning}
                        disabled={disabled}
                        onValueChange={(value) =>
                          void saveRolePatch(entry.name, {
                            reasoningLevel: value,
                          })
                        }
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={`${entry.label}思考档位`}
                          className="h-8 w-28 text-xs"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="">继承默认档位</SelectItem>
                          {reasoningOptions.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            onClick={() => router.push("/workbench")}
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            前往 Code 查看子智能体
          </button>
        </div>
      )}
    </section>
  );
}
