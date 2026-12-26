// 已修改（KenFutWork）：切换权限档时同步会话/草稿的审批模式，并在初始化与退出规划时与当前权限档保持一致；
// 本机智能体插件启用时，在同一面板右侧并列展示第三列「智能体」，不再在输入工具条单独占位。
import type { RegisteredHarnessProviderSummary } from "@kenfutwork/shared";
import { useLiquidGlassRuntime } from "@kenfutwork/ui";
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
  notifyGroupChatsChanged,
  subscribeAgentsChanged,
  useLocalAgentsPluginEnabled,
} from "@zui/host/localAgentsPluginState.js";
import {
  PERMISSION_MENU_TIERS,
  type PermissionTier,
  permissionTierIcons,
  permissionTierLabel,
  sessionPermissionTier,
  tierToCodeMode,
  usePermissionTier,
} from "@zui/host/PermissionTierControl.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  fetchAvailableAgents,
  inferAgentIconKind,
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
import { createPortal } from "react-dom";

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
  onApplyPermission,
  permissionMenuTarget,
  sessionMode,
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
  onApplyPermission?: ((mode: string) => Promise<boolean>) | undefined;
  permissionMenuTarget?: HTMLDivElement | null;
  sessionMode?: string | undefined;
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
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  const { intl } = useZCodeIntl();
  const modeShortcutLabel = useShortcutCommandLabel("cycleSessionMode");
  const { tier: defaultTier, save } = usePermissionTier();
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
  const applyPermission =
    sessionId && !isGroupChat && selectedAgentRef === "first-party"
      ? onApplyPermission
      : undefined;
  const tier =
    applyPermission && sessionMode && defaultTier
      ? sessionPermissionTier(sessionMode, defaultTier)
      : defaultTier;
  const inPlanRef = useRef(inPlanMode);
  inPlanRef.current = inPlanMode;
  const tierChangedInPlanRef = useRef(false);
  const savingTierRef = useRef(false);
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
      agents.filter(
        (entry) =>
          entry.available !== false ||
          (entry.agentRef ?? entry.id) === effectiveAgentRef,
      ),
    [agents, effectiveAgentRef],
  );
  const hasExternalBinding =
    effectiveAgentRef !== "first-party" && effectiveAgentRef.length > 0;
  const showAgentColumn =
    !isGroupChat &&
    (hasExternalBinding || (pluginEnabled && availableAgents.length > 1));

  const handleSelectAgent = useCallback(
    async (nextRef: string) => {
      setAgentError(null);
      if (nextRef === effectiveAgentRef) return;
      if (hasMessages) {
        setAgentBlockedTarget(nextRef);
        return;
      }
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
    [effectiveAgentRef, hasMessages, onSelectAgentRef, sessionId],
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
    async (next: PermissionTier) => {
      if (savingTierRef.current) return;
      savingTierRef.current = true;
      setTierSaving(true);
      try {
        const mode = tierToCodeMode(next);
        if (applyPermission) {
          await applyPermission(mode);
          return;
        }
        if (!(await save(next)) || prevScopeKeyRef.current !== scopeKey) return;
        if (inPlanRef.current) tierChangedInPlanRef.current = true;
        else onSwitchMode?.(mode);
      } finally {
        savingTierRef.current = false;
        setTierSaving(false);
      }
    },
    [applyPermission, onSwitchMode, save, scopeKey],
  );
  const cycle = useCallback(() => {
    // 保存中的快捷键不再排队：重复触发会连续写权限档。
    if (tierSaving) return;
    const next = getNextConfigSelectValue(modeOption);
    if (next) {
      void selectTier(next as PermissionTier);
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
  const TriggerIcon =
    ModeIcon ?? (tier ? permissionTierIcons[tier] : WorkflowIcon);
  const modeSummaryLabel = currentMode
    ? `${currentMode.label} · ${selectedLabel}`
    : selectedLabel;
  // 审批卡会隐藏输入区，原菜单随卡片移动，保留同一份选择与快捷键。
  const target = applyPermission ? permissionMenuTarget : null;
  const menu = (
    <div className="flex min-w-0 items-center gap-1">
      <DropdownMenu
        glassBehavior="grow"
        open={activeConfigPicker === "mode"}
        onOpenChange={(open) => onConfigPickerOpenChange("mode", open)}
      >
        <ControlHintTooltip
          title={`${intl.formatMessage({ id: "chat.toolbar.mode.label" })}：${modeSummaryLabel}`}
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
                "group/mode h-7 gap-1 rounded-lg px-2 text-ui-base data-[composer-compact=true]:size-7 data-[composer-compact=true]:justify-center data-[composer-compact=true]:gap-0 data-[composer-compact=true]:px-0",
                tier === "full-access" &&
                  "text-warning hover:text-warning aria-expanded:text-warning",
              )}
            >
              <span className="flex min-w-0 items-center gap-1 group-data-[composer-compact=true]/mode:gap-0">
                <TriggerIcon className="size-3.5 shrink-0" />
                {currentMode ? (
                  <>
                    <span className="whitespace-nowrap group-data-[composer-compact=true]/mode:hidden">
                      {currentMode.label}
                    </span>
                    <span className="group-data-[composer-compact=true]/mode:hidden">
                      ·
                    </span>
                  </>
                ) : null}
                <span className="min-w-0 truncate group-data-[composer-compact=true]/mode:hidden">
                  {selectedLabel}
                </span>
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-foreground-subtle group-data-[composer-compact=true]/mode:hidden" />
            </Button>
          </DropdownMenuTrigger>
        </ControlHintTooltip>
        <DropdownMenuContent
          side="top"
          sideOffset={4}
          className={
            liquidGlassActive
              ? "w-auto max-w-[min(42rem,calc(100vw-2rem))]"
              : "w-auto max-w-[min(32rem,calc(100vw-2rem))]"
          }
          onCloseAutoFocus={(event) => {
            if (target) return;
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
          <div className="flex items-stretch gap-1 p-1">
            <div className={liquidGlassActive ? "w-36 shrink-0" : "w-28 shrink-0"}>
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
                      className={cn(
                        "min-h-9",
                        liquidGlassActive
                          ? "h-9! gap-1.5! px-2.5! text-sm! [&>span:last-child]:pl-2!"
                          : "pl-2 pr-7",
                      )}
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
            <div className={liquidGlassActive ? "w-44 shrink-0" : "w-36 shrink-0"}>
              <div className="px-2 pb-1 pt-1 text-ui-sm text-foreground-subtle">
                权限
              </div>
              <DropdownMenuRadioGroup value={tier ?? ""} aria-label="权限">
                {permissions.map((entry) => {
                  const TierIcon = permissionTierIcons[entry.value];
                  return (
                    <DropdownMenuRadioItem
                      key={entry.value}
                      value={entry.value}
                      onSelect={() => void selectTier(entry.value)}
                      disabled={disabled || tierSaving}
                      className={cn(
                        "min-h-9 items-center",
                        liquidGlassActive
                          ? "h-9! gap-1.5! px-2.5! text-sm! [&>span:last-child]:pl-2!"
                          : "pl-2 pr-7",
                      )}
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
                <div
                  className={
                    liquidGlassActive
                      ? "flex w-56 shrink-0 flex-col"
                      : "flex w-48 shrink-0 flex-col"
                  }
                >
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
                        return (
                          <DropdownMenuRadioItem
                            key={ref}
                            value={ref}
                            disabled={disabled || agentSaving}
                            closeOnClick={
                              !(hasMessages && ref !== effectiveAgentRef)
                            }
                            className={cn(
                              "min-h-9",
                              liquidGlassActive
                                ? "h-9! gap-1.5! px-2.5! text-sm! [&>span:last-child]:pl-2!"
                                : "pl-2 pr-7",
                            )}
                            onSelect={(event) => {
                              if (hasMessages && ref !== effectiveAgentRef) {
                                event.preventDefault();
                                setAgentBlockedTarget(ref);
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
                          </DropdownMenuRadioItem>
                        );
                      })}
                    </DropdownMenuRadioGroup>
                  </div>
                  {agentBlockedTarget ? (
                    <div className="mt-1 flex items-center justify-between gap-1 rounded-md bg-muted px-2 py-1 text-[11px] text-foreground">
                      <span>已有消息</span>
                      {onRequestNewChatWithAgent ? (
                        <button
                          type="button"
                          className="font-medium underline"
                          onClick={() => {
                            const target = agentBlockedTarget;
                            setAgentBlockedTarget(null);
                            onConfigPickerOpenChange("mode", false);
                            onRequestNewChatWithAgent(target);
                          }}
                        >
                          新建对话
                        </button>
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
  return target ? createPortal(menu, target) : menu;
}
export const V4ComposerModeSwitch = memo(V4ComposerModeSwitchImpl);
