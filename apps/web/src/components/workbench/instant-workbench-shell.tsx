"use client";

import type { WorkbenchMode } from "@kenfutwork/shared";
import type { WorkbenchBootSnapshot } from "@/lib/workbench-boot-snapshot";

const MODE_LABELS: Record<WorkbenchMode, string> = {
  code: "Code",
  design: "Design",
  work: "Work",
  flow: "Flow",
};

export interface InstantWorkbenchShellProps {
  snapshot: WorkbenchBootSnapshot;
  draftPrompt: string;
  queuedSubmit: boolean;
  onDraftChange: (value: string) => void;
  onQueueSubmit: () => void;
}

/**
 * 极速首屏交互外壳（冷启动倒置，Tier 3C）：
 * 在主工作台引擎与 SSE 通道后台拉起期间，先用本地脱敏快照在首帧展示项目列表与模式栏，
 * 并提供可直接输入的草稿框；引擎就绪后单帧无缝切换并自动把已输入的草稿移交给真实对话。
 */
export function InstantWorkbenchShell({
  snapshot,
  draftPrompt,
  queuedSubmit,
  onDraftChange,
  onQueueSubmit,
}: InstantWorkbenchShellProps) {
  return (
    <div
      data-testid="instant-workbench-shell"
      role="status"
      aria-busy="true"
      aria-label="正在连接本机工作台"
      className="fixed inset-0 z-50 flex h-dvh w-full bg-background text-foreground"
    >
      <aside className="hidden w-64 shrink-0 flex-col border-r border-border/60 bg-muted/20 p-3 md:flex">
        <div className="mb-3 flex items-center gap-2 px-2 py-1">
          {/* biome-ignore lint/performance/noImgElement: output: "export" 未开 images.unoptimized */}
          <img
            src="/logo-mark.png"
            alt=""
            className="h-5 w-auto select-none brand-mark"
            draggable={false}
          />
          <span className="text-sm font-medium tracking-tight">KenFutWork</span>
        </div>
        <div className="mb-2 px-2 text-xs text-muted-foreground">最近项目</div>
        <ul className="flex-1 space-y-1 overflow-y-auto">
          {snapshot.workspaces.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm text-foreground/85"
            >
              <span className="truncate">{item.name}</span>
              <span className="ml-2 shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {MODE_LABELS[item.kind]}
              </span>
            </li>
          ))}
        </ul>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-border/60 px-4">
          <div className="flex items-center gap-1 rounded-full bg-muted/60 p-1">
            {snapshot.availableModes.map((modeItem) => {
              const active = modeItem === snapshot.activeMode;
              return (
                <span
                  key={modeItem}
                  className={`rounded-full px-3 py-1 text-xs font-medium ${
                    active
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground"
                  }`}
                >
                  {MODE_LABELS[modeItem]}
                </span>
              );
            })}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="h-2 w-2 animate-pulse rounded-full bg-foreground/60" />
            <span>正在连接本机引擎…</span>
          </div>
        </header>

        <section className="flex flex-1 flex-col items-center justify-center px-6">
          <div className="w-full max-w-2xl space-y-3">
            <div className="rounded-2xl border border-border/80 bg-card p-3 shadow-sm">
              <textarea
                data-testid="instant-shell-composer"
                aria-label="提前输入提示词"
                rows={3}
                value={draftPrompt}
                onChange={(event) => onDraftChange(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing &&
                    draftPrompt.trim().length > 0
                  ) {
                    event.preventDefault();
                    onQueueSubmit();
                  }
                }}
                placeholder="可以直接开始输入想法，本机引擎就绪后自动衔接…"
                className="w-full resize-none bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {queuedSubmit
                    ? "已暂存输入，引擎连接就绪后自动填入新任务…"
                    : "工作台后台连接中，已输入内容不会丢失"}
                </span>
                {draftPrompt.trim().length > 0 ? (
                  <button
                    type="button"
                    onClick={onQueueSubmit}
                    className="rounded-md bg-foreground px-2.5 py-1 text-xs text-background"
                  >
                    {queuedSubmit ? "已排队" : "就绪后填入"}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
