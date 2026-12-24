import {
  type ContextRequestSummary,
  contextMessageSchema,
  contextRequestInputSchema,
} from "@kenfutwork/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  type InspectedRequest,
  inspectionStream,
} from "./contextInspectionModel";
import {
  contextInspectionErrorMessage,
  type InspectionCall,
  readContextPart,
} from "./contextInspectionReader";
import { useContextRequestList } from "./useContextRequestList";

export interface InspectedContent extends InspectedRequest {
  output: string;
}

async function loadRequest(
  call: InspectionCall,
  taskId: string,
  summary: ContextRequestSummary,
  signal: AbortSignal,
): Promise<InspectedContent> {
  const [input, output] = await Promise.all([
    readContextPart(call, taskId, summary.id, "input", signal),
    readContextPart(call, taskId, summary.id, "output", signal),
  ]);
  return {
    summary,
    input: contextRequestInputSchema.parse(JSON.parse(input)),
    output: JSON.stringify(
      z.array(contextMessageSchema).nullable().parse(JSON.parse(output)),
      null,
      2,
    ),
  };
}

export function useContextInspection(call: InspectionCall, taskId: string) {
  const list = useContextRequestList(call, taskId);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const scope = useMemo(
    () => ({ call, taskId, cache: new Map<string, InspectedContent>() }),
    [call, taskId],
  );
  const [loaded, setLoaded] = useState({
    scope,
    contents: new Map<string, InspectedContent>(),
  });
  const contents = loaded.scope === scope ? loaded.contents : null;
  const activeRead = useRef<AbortController | null>(null);
  const selected = list.requests.find((r) => r.id === list.selectedId) ?? null;
  const stream = useMemo(
    () => (selected ? inspectionStream(list.requests, selected) : []),
    [list.requests, selected],
  );

  const readSequence = useCallback(
    async (
      targets: ContextRequestSummary[],
      options?: { silentAfterFirst?: boolean },
    ) => {
      activeRead.current?.abort();
      const controller = new AbortController();
      activeRead.current = controller;
      const firstNeedsRead =
        targets[0] !== undefined &&
        scope.cache.get(targets[0].id)?.summary.status !== targets[0].status;
      setReading(firstNeedsRead || !options?.silentAfterFirst);
      setError(null);
      try {
        for (let i = 0; i < targets.length; i += 1) {
          const target = targets[i];
          if (!target) continue;
          if (scope.cache.get(target.id)?.summary.status === target.status) {
            if (i === 0 && options?.silentAfterFirst) setReading(false);
            continue;
          }
          const value = await loadRequest(
            scope.call,
            scope.taskId,
            target,
            controller.signal,
          );
          controller.signal.throwIfAborted();
          scope.cache.set(target.id, value);
          setLoaded({ scope, contents: new Map(scope.cache) });
          if (i === 0 && options?.silentAfterFirst) {
            setReading(false);
          }
        }
      } catch (error) {
        const cancelled = controller.signal.aborted;
        controller.abort();
        if (!cancelled)
          setError(
            contextInspectionErrorMessage(
              error,
              "上下文读取失败，请重新读取。",
            ),
          );
      } finally {
        if (activeRead.current === controller) setReading(false);
      }
    },
    [scope],
  );

  useEffect(() => {
    activeRead.current?.abort();
    if (!selected) {
      setReading(false);
      return;
    }
    const index = stream.findIndex((r) => r.id === selected.id);
    const previous = index > 0 ? stream[index - 1] : undefined;
    // 先加载当前选中项与上一条（支撑增量对比），随后静默预取列表其余请求以展示真实输入摘要与合并轨迹。
    const seen = new Set<string>();
    const ordered: ContextRequestSummary[] = [];
    for (const candidate of [
      selected,
      ...(previous ? [previous] : []),
      ...list.requests,
    ]) {
      if (seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      ordered.push(candidate);
    }
    void readSequence(ordered, { silentAfterFirst: true });
    return () => activeRead.current?.abort();
  }, [list.requests, selected, stream, readSequence]);

  const inspected = useMemo(
    () =>
      stream.flatMap((r) => {
        const item = contents?.get(r.id);
        return item ? [{ input: item.input, summary: r }] : [];
      }),
    [stream, contents],
  );

  const allLoaded = useMemo(() => {
    const ordered = [...list.requests].sort((a, b) => a.sequence - b.sequence);
    return ordered.flatMap((summary) => {
      const item = contents?.get(summary.id);
      return item ? [item] : [];
    });
  }, [list.requests, contents]);

  const content = selected ? (contents?.get(selected.id) ?? null) : null;
  return {
    ...list,
    selected,
    error: list.error ?? error,
    reading,
    inspected,
    contents: contents ?? new Map<string, InspectedContent>(),
    allLoaded,
    content,
    outputPending: !!content && content.summary.status !== selected?.status,
    readHistory: () => readSequence(list.requests),
    cancelRead: () => {
      activeRead.current?.abort();
      setReading(false);
    },
  };
}
