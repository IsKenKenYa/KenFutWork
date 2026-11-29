"use client";

import type { ModelInfo } from "@kenfutwork/shared";
import { Bot, ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  type AgentSubagentListResponse,
  fetchInstanceSettings,
  fetchModels,
  fetchSubagents,
  updateInstanceSettings,
} from "@/lib/server-api";
import { SETTINGS_CONTROL_WIDTH } from "@/lib/settings-layout";

/**
 * 设置 → 子智能体（R5-2：参考图里的「子智能体」条目）。
 *
 * 内容来自 `GET /api/agent/subagents`，而那份清单**就是 agent 装配处用的那一份**
 * ——所以这里列出的子代理真的会被派活，
 * 同时支持为每个角色单独指定模型覆盖（未选时继承父会话模型）。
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

type SubagentModelOverrides = Record<
  string,
  { model?: string | undefined; reasoningLevel?: string | undefined }
>;

export function SubagentsSection({
  accessToken,
}: {
  accessToken: string | null;
}) {
  const [data, setData] = useState<AgentSubagentListResponse | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [overrides, setOverrides] = useState<SubagentModelOverrides>({});
  const [savingRole, setSavingRole] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    fetchSubagents(accessToken)
      .then((next) => {
        if (!cancelled) setData(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "读取子智能体失败。");
        }
      });
    fetchInstanceSettings(accessToken)
      .then((response) => {
        if (!cancelled && response?.settings?.subagentModelOverrides) {
          setOverrides(response.settings.subagentModelOverrides);
        }
      })
      .catch(() => {});
    fetchModels(accessToken)
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setModels(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accessToken]);

  async function handleModelChange(roleName: string, modelId: string) {
    const next: SubagentModelOverrides = { ...overrides };
    const current = next[roleName];
    if (!modelId) {
      if (current?.reasoningLevel) {
        next[roleName] = { reasoningLevel: current.reasoningLevel };
      } else {
        delete next[roleName];
      }
    } else {
      next[roleName] = {
        ...(current?.reasoningLevel
          ? { reasoningLevel: current.reasoningLevel }
          : {}),
        model: modelId,
      };
    }
    setSavingRole(roleName);
    setError(null);
    try {
      const saved = await updateInstanceSettings(accessToken, {
        subagentModelOverrides: next,
      });
      setOverrides(saved?.settings?.subagentModelOverrides ?? next);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "保存子智能体模型失败。");
    } finally {
      setSavingRole(null);
    }
  }

  return (
    <section aria-label="子智能体设置">
      <h3 className="mb-1 text-base font-medium">子智能体</h3>
      <p className="mb-3 text-sm text-muted-foreground">
        运行记录见 Code 子代理目录
      </p>

      {error ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/5 px-2 py-1.5 text-xs text-destructive">
          {error}
        </p>
      ) : !data ? (
        <p className="text-sm text-muted-foreground">正在读取…</p>
      ) : (
        <div className="space-y-3">
          <ul className="divide-y rounded-lg border">
            {subagentRows(data).map((entry) => {
              const currentModel = overrides[entry.name]?.model ?? "";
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
                  {entry.configurable && models.length > 0 ? (
                    <select
                      aria-label={`${entry.label}模型`}
                      value={currentModel}
                      disabled={savingRole === entry.name}
                      onChange={(event) =>
                        void handleModelChange(entry.name, event.target.value)
                      }
                      className={`${SETTINGS_CONTROL_WIDTH} rounded-md border bg-background px-2 py-1 text-xs outline-none`}
                    >
                      <option value="">继承当前模型</option>
                      {models.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.name}
                        </option>
                      ))}
                    </select>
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
