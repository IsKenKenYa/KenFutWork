// 已修改（KenFutWork）：切换权限档时同步会话/草稿的审批模式，并在初始化与退出规划时与当前权限档保持一致；
// 本机智能体插件启用时，在同一面板右侧并列展示第三列「智能体」，不再在输入工具条单独占位。
import type { RegisteredHarnessProviderSummary } from "@kenfutwork/shared";
import {
  TID_CHAT_MODE_SELECT_TRIGGER,
  TID_V4_COMPOSER_INPUT,
  type ZCodeConfigOption,
} from "@zcode/shared";
import { ControlHintTooltip } from "@zui/ControlHintTooltip.js";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import {
  type ExecutionModeController,
  executionModeIcons,
} from "@zui/host/ExecutionModeChip.js";
import {
  notifyAgentsChanged,
  notifyGroupChatsChanged,
  subscribeAgentsChanged,
  useLocalAgentsPluginEnabled,
} from "@zui/host/localAgentsPluginState.js";
import {
  PERMISSION_MENU_TIERS,
  type PermissionTier,
  permissionTierIcons,
  permissionTierLabel,
  tierToCodeMode,
  usePermissionTier,
} from "@zui/host/PermissionTierControl.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  canSwitchNeedsLoginToHostProvider,
  enableHostProviderForAgent,
  fetchAvailableAgents,
  inferAgentIconKind,
  isSelectableWorkbenchAgent,
  updateConversationAgent,
} from "@zui/lib/agentDirectory.js";
import { AgentIcon } from "@zui/lib/agentIcons.js";
import { isCoarseTouchDevice } from "@zui/lib/pickerFocus.js";
import { useShortcutCommandLabel } from "@zui/shortcuts/useShortcutBindings.js";
import {
  getNextConfigSelectValue,
  useToolbarShortcutBindings,
} from "@zui/v4/composer/toolbarShortcuts.js";
import type { V4ComposerToolbarProps } from "@zui/v4/composer/V4ComposerToolbar.js";
import { ChevronDownIcon, WorkflowIcon } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

function noop(): void {}

/**
 * 会话设置菜单：权限档（变更前确认 / 自动审批 / 完全访问）与执行方式（自主 / 计划 /
 * 对话 / 目标 / 创造）合并为**一个**下拉，两组并列在同一面板里。
 *
 * 为什么合并：此前工具条上并排三个入口（模式、执行方式、权限），用户要点开其中两个
 * 才知道各自管什么；且旧「模式」菜单列的是 ZCode 上游的 build/edit/plan/yolo，
 * 与本仓库的权限三档同名不同义，最容易看错。现在一个入口、两组选项，各改各的一项。
 */
function V4ComposerModeSwitchImpl({
  disabled,
  activeConfigPicker,
  onConfigPickerOpenChange,
  executionModeController,
  onSwitchMode,
  onSyncDefaultMode,
  sessionId = null,
  draftMode,
  draftModeSource,
  planEnabled,
  hasMessages = false,
  isGroupChat = false,
  selectedAgentRef = "first-party",
  onSelectAgentRef,
  onRequestNewChatWithAgent,
}: {
  disabled: boolean;
  activeConfigPicker: V4ComposerToolbarProps["activeConfigPicker"];
  onConfigPickerOpenChange: V4ComposerToolbarProps["onConfigPickerOpenChange"];
  /** 执行方式控制器（composer 持有唯一策略状态，菜单只借用它的读与写）。 */
  executionModeController: ExecutionModeController;
  onSwitchMode?: ((mode: string) => void) | undefined;
  onSyncDefaultMode?: ((mode: string) => void) | undefined;
  sessionId?: string | null | undefined;
  draftMode?: string | undefined;
  draftModeSource?: "default" | "explicit" | undefined;
  planEnabled?: boolean | undefined;
  hasMessages?: boolean | undefined;
  isGroupChat?: boolean | undefined;
  selectedAgentRef?: string | undefined;
  onSelectAgentRef?: ((agentRef: string) => void) | undefined;
  onRequestNewChatWithAgent?: ((agentRef: string) => void) | undefined;
}) {
  const { intl } = useZCodeIntl();
  const modeShortcutLabel = useShortcutCommandLabel("cycleSessionMode");
  const { tier, save } = usePermissionTier();
  const [tierSaving, setTierSaving] = useState(false);
  const pluginEnabled = useLocalAgentsPluginEnabled();
  const [agents, setAgents] = useState<RegisteredHarnessProviderSummary[]>([]);
  const [agentSaving, setAgentSaving] = useState(false);
  const [agentBlockedTarget, setAgentBlockedTarget] = useState<string | null>(
    null,
  );
  const [agentError, setAgentError] = useState<string | null>(null);
  const {
    mode: executionMode,
    modes,
    select: selectExecutionMode,
  } = executionModeController;
  const inPlanMode = executionMode === "plan" || planEnabled === true;
  const inPlanRef = useRef(inPlanMode);
  inPlanRef.current = inPlanMode;
  const tierChangedInPlanRef = useRef(false);
  /** 权限档保存序号：保存完成时只有最新一次请求允许改会话模式。 */
  const tierSaveSeqRef = useRef(0);
  const prevExecutionModeRef = useRef(executionMode);
  const initialTierSyncedScopeRef = useRef<string | null>(null);
  const scopeKey = sessionId ?? "__draft__";
  const prevScopeKeyRef = useRef(scopeKey);
  if (prevScopeKeyRef.current !== scopeKey) {
    prevScopeKeyRef.current = scopeKey;
    tierChangedInPlanRef.current = false;
    prevExecutionModeRef.current = executionMode;
    if (agentBlockedTarget !== null) setAgentBlockedTarget(null);
    if (agentError !== null) setAgentError(null);
  }

  useEffect(() => {
    if (tier === null || draftMode === undefined) return;
    if (sessionId && executionMode === undefined && planEnabled === undefined) {
      return;
    }
    if (initialTierSyncedScopeRef.current === scopeKey) return;
    initialTierSyncedScopeRef.current = scopeKey;
    if (inPlanMode || draftModeSource === "explicit") return;
    (onSyncDefaultMode ?? onSwitchMode)?.(tierToCodeMode(tier));
  }, [
    draftMode,
    draftModeSource,
    executionMode,
    inPlanMode,
    onSwitchMode,
    onSyncDefaultMode,
    planEnabled,
    scopeKey,
    sessionId,
    tier,
  ]);

  useEffect(() => {
    const prev = prevExecutionModeRef.current;
    prevExecutionModeRef.current = executionMode;
    if (
      prev === "plan" &&
      executionMode !== undefined &&
      executionMode !== "plan"
    ) {
      const tierChangedInPlan = tierChangedInPlanRef.current;
      tierChangedInPlanRef.current = false;
      if (tier === null) return;
      if (tierChangedInPlan) {
        onSwitchMode?.(tierToCodeMode(tier));
      } else if (
        draftMode !== undefined &&
        (draftModeSource !== "explicit" || draftMode === "plan")
      ) {
        (onSyncDefaultMode ?? onSwitchMode)?.(tierToCodeMode(tier));
      }
    }
  }, [
    draftMode,
    draftModeSource,
    executionMode,
    onSwitchMode,
    onSyncDefaultMode,
    tier,
  ]);

  useEffect(() => {
    if (!pluginEnabled) {
      setAgents([]);
      return;
    }
    let cancelled = false;
    const loadAgents = () => {
      void fetchAvailableAgents()
        .then((list) => {
          if (!cancelled) setAgents(list);
        })
        .catch(() => {});
    };
    loadAgents();
    const unsubscribe = subscribeAgentsChanged(loadAgents);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [pluginEnabled]);

  useEffect(() => {
    if (activeConfigPicker !== "mode") {
      setAgentBlockedTarget(null);
      setAgentError(null);
      return;
    }
    if (!pluginEnabled) return;
    let cancelled = false;
    void fetchAvailableAgents()
      .then((list) => {
        if (!cancelled) setAgents(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeConfigPicker, pluginEnabled]);

  const effectiveAgentRef = selectedAgentRef || "first-party";
  const availableAgents = useMemo(
    () =>
      agents
        .filter(
          (entry) =>
            isSelectableWorkbenchAgent(entry) ||
            (entry.agentRef ?? entry.id) === effectiveAgentRef,
        )
        .sort((a, b) => {
          const rankA = a.available !== false ? 0 : 1;
          const rankB = b.available !== false ? 0 : 1;
          return rankA - rankB;
        }),
    [agents, effectiveAgentRef],
  );
  const hasExternalBinding =
    effectiveAgentRef !== "first-party" && effectiveAgentRef.length > 0;
  const showAgentColumn =
    !isGroupChat &&
    (hasExternalBinding || (pluginEnabled && availableAgents.length > 1));

  const ensureAgentReady = useCallback(
    async (nextRef: string): Promise<boolean> => {
      const target = agents.find(
        (entry) => (entry.agentRef ?? entry.id) === nextRef,
      );
      if (!target || !canSwitchNeedsLoginToHostProvider(target)) return true;
      setAgentSaving(true);
      try {
        const switched = await enableHostProviderForAgent(target);
        if (!switched.ok) {
          setAgentError(switched.message);
          return false;
        }
        const refreshed = await fetchAvailableAgents(fetch, { refresh: true });
        if (refreshed.length > 0) setAgents(refreshed);
        notifyAgentsChanged();
        return true;
      } finally {
        setAgentSaving(false);
      }
    },
    [agents],
  );

  const handleSelectAgent = useCallback(
    async (nextRef: string) => {
      setAgentError(null);
      if (nextRef === effectiveAgentRef) return;
      if (hasMessages) {
        setAgentBlockedTarget(nextRef);
        return;
      }
      const ready = await ensureAgentReady(nextRef);
      if (!ready) return;
      if (sessionId) {
        setAgentSaving(true);
        try {
          const result = await updateConversationAgent(sessionId, nextRef);
          if (!result.ok) {
            if (result.status === 409) {
              setAgentBlockedTarget(nextRef);
              return;
            }
            setAgentError(result.message);
            return;
          }
          notifyGroupChatsChanged();
        } finally {
          setAgentSaving(false);
        }
      }
      setAgentBlockedTarget(null);
      onSelectAgentRef?.(nextRef);
    },
    [
      effectiveAgentRef,
      ensureAgentReady,
      hasMessages,
      onSelectAgentRef,
      sessionId,
    ],
  );

  const permissions = PERMISSION_MENU_TIERS;
  const selectedLabel = tier ? permissionTierLabel(tier) : null;
  const modeOption = useMemo<ZCodeConfigOption>(
    () => ({
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: tier ?? "default",
      options: permissions.map((mode) => ({
        value: mode.value,
        name: mode.label,
      })),
    }),
    [tier],
  );
  const selectTier = useCallback(
    (next: PermissionTier) => {
      tierSaveSeqRef.current += 1;
      const seq = tierSaveSeqRef.current;
      setTierSaving(true);
      // 先落盘再动会话模式：保存失败不能留下「模式已切、档位没存」的错位，
      // 也不能在规划期间留下待应用的修改标记。
      void save(next)
        .then((ok) => {
          if (!ok || seq !== tierSaveSeqRef.current) return;
          if (inPlanRef.current) {
            tierChangedInPlanRef.current = true;
          } else {
            onSwitchMode?.(tierToCodeMode(next));
          }
        })
        .finally(() => {
          if (seq === tierSaveSeqRef.current) setTierSaving(false);
        });
    },
    [onSwitchMode, save],
  );
  const cycle = useCallback(() => {
    // 保存中的快捷键不再排队：重复触发会连续写权限档。
    if (tierSaving) return;
    const next = getNextConfigSelectValue(modeOption);
    if (next) {
      selectTier(next as PermissionTier);
    }
  }, [modeOption, selectTier, tierSaving]);
  useToolbarShortcutBindings({
    hasAnyOption: Boolean(selectedLabel),
    toolbarDisabled: disabled,
    modelMenuDisabled: true,
    modeOption,
    onCycleSessionMode: cycle,
    onOpenModelMenu: noop,
    onCycleThoughtLevel: noop,
  });
  if (!selectedLabel) return null;
  // 触发器要能同时读到「怎么跑」（执行方式）与「跑之前要不要问」（权限档），
  // 只写权限档时用户看不出当前执行方式，得点开菜单才知道。
  const currentMode = (modes ?? []).find((entry) => entry.id === executionMode);
  const ModeIcon = currentMode
    ? (executionModeIcons[currentMode.id] ?? WorkflowIcon)
    : null;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <DropdownMenu
        presentation="grow"
        open={activeConfigPicker === "mode"}
        onOpenChange={(open) => onConfigPickerOpenChange("mode", open)}
      >
        <ControlHintTooltip
          title={intl.formatMessage({ id: "chat.toolbar.mode.label" })}
          shortcut={modeShortcutLabel}
          open={activeConfigPicker === "mode" ? false : undefined}
        >
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled || tierSaving || !tier}
              data-testid={TID_CHAT_MODE_SELECT_TRIGGER}
              data-composer-collapse-priority="1"
              data-execution-mode={executionMode}
              data-agent-ref={effectiveAgentRef}
              aria-label={intl.formatMessage({ id: "chat.toolbar.mode.label" })}
              className={cn(
                "group/mode h-7 gap-1 rounded-lg px-2 text-ui-base",
                tier === "full-access" &&
                  "text-warning hover:text-warning aria-expanded:text-warning",
              )}
            >
              <span className="flex min-w-0 items-center gap-1">
                {ModeIcon ? <ModeIcon className="size-3.5 shrink-0" /> : null}
                {currentMode ? (
                  <>
                    <span>{currentMode.label}</span>
                    <span>·</span>
                  </>
                ) : null}
                <span className="min-w-0 truncate">{selectedLabel}</span>
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-foreground-subtle" />
            </Button>
          </DropdownMenuTrigger>
        </ControlHintTooltip>
        <DropdownMenuContent
          side="top"
          sideOffset={4}
          className="w-auto max-w-[min(32rem,calc(100vw-2rem))]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!isCoarseTouchDevice())
              document
                .querySelector<HTMLElement>(
                  `[data-testid="${TID_V4_COMPOSER_INPUT}"]`,
                )
                ?.focus();
          }}
        >
          {/* 并列面板：左列执行方式、中列权限，智能体团队插件启用时右侧并列第三列智能体（超出时独立滚动）。 */}
          <div className="flex items-stretch gap-1 overflow-x-auto p-1">
            <div className="w-28 shrink-0">
              <div className="px-2 pb-1 pt-1 text-ui-sm text-foreground-subtle">
                执行方式
              </div>
              <DropdownMenuRadioGroup
                value={executionMode ?? ""}
                onValueChange={(next) => void selectExecutionMode(next)}
                aria-label="执行方式"
              >
                {(modes ?? []).map((mode) => {
                  const ModeIcon = executionModeIcons[mode.id] ?? WorkflowIcon;
                  return (
                    <DropdownMenuRadioItem
                      key={mode.id}
                      value={mode.id}
                      disabled={disabled}
                      compact
                    >
                      <ModeIcon className="size-4 shrink-0" />
                      <span className="truncate">{mode.label}</span>
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            </div>
            <div
              className="my-1 w-px self-stretch bg-border"
              aria-hidden="true"
            />
            <div className="w-36 shrink-0">
              <div className="px-2 pb-1 pt-1 text-ui-sm text-foreground-subtle">
                权限
              </div>
              <DropdownMenuRadioGroup
                value={tier ?? ""}
                onValueChange={(next) => {
                  selectTier(next as PermissionTier);
                }}
                aria-label="权限"
              >
                {permissions.map((entry) => {
                  const TierIcon = permissionTierIcons[entry.value];
                  return (
                    <DropdownMenuRadioItem
                      key={entry.value}
                      value={entry.value}
                      disabled={disabled || tierSaving}
                      compact
                      className="items-center"
                    >
                      <TierIcon className="size-4 shrink-0" />
                      <span className="truncate">{entry.label}</span>
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            </div>
            {showAgentColumn ? (
              <>
                <div
                  className="my-1 w-px self-stretch bg-border"
                  aria-hidden="true"
                />
                <div className="flex w-48 shrink-0 flex-col">
                  <div className="px-2 pb-1 pt-1 text-ui-sm text-foreground-subtle">
                    智能体
                  </div>
                  <div className="max-h-48 overflow-y-auto pr-0.5">
                    <DropdownMenuRadioGroup
                      value={effectiveAgentRef}
                      onValueChange={(next) => {
                        void handleSelectAgent(next);
                      }}
                      aria-label="智能体"
                    >
                      {availableAgents.map((agent) => {
                        const ref = agent.agentRef ?? agent.id;
                        const iconKind =
                          agent.iconKind ?? inferAgentIconKind(ref);
                        const needsHostSwitch =
                          canSwitchNeedsLoginToHostProvider(agent);
                        return (
                          <DropdownMenuRadioItem
                            key={ref}
                            value={ref}
                            disabled={disabled || agentSaving}
                            compact
                            onSelect={(event) => {
                              if (hasMessages && ref !== effectiveAgentRef) {
                                event.preventDefault();
                                setAgentBlockedTarget(ref);
                                return;
                              }
                              if (needsHostSwitch) {
                                event.preventDefault();
                                void handleSelectAgent(ref);
                              }
                            }}
                          >
                            <AgentIcon
                              iconKind={iconKind}
                              size="xs"
                              decorative
                            />
                            <span className="min-w-0 truncate">
                              {agent.displayName}
                            </span>
                            {needsHostSwitch ? (
                              <span className="ml-auto shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                切内置模型
                              </span>
                            ) : null}
                          </DropdownMenuRadioItem>
                        );
                      })}
                    </DropdownMenuRadioGroup>
                  </div>
                  {agentBlockedTarget ? (
                    <div className="mt-1 flex items-center justify-between gap-1 rounded-md bg-muted px-2 py-1 text-[11px] text-foreground">
                      <span>已有消息</span>
                      {onRequestNewChatWithAgent ? (
                        <Button
                          bare
                          type="button"
                          disabled={agentSaving}
                          className="font-medium underline disabled:opacity-50"
                          onClick={() => {
                            const target = agentBlockedTarget;
                            void ensureAgentReady(target).then((ok) => {
                              if (!ok) return;
                              setAgentBlockedTarget(null);
                              onConfigPickerOpenChange("mode", false);
                              onRequestNewChatWithAgent(target);
                            });
                          }}
                        >
                          新建对话
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  {agentError ? (
                    <div
                      role="alert"
                      className="mt-1 px-2 text-[11px] text-destructive"
                    >
                      {agentError}
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
export const V4ComposerModeSwitch = memo(V4ComposerModeSwitchImpl);
