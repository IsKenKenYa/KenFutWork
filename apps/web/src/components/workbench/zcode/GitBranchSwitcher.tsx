import { useGlass } from "@kenfutwork/ui";
import type { GitRepositorySummary } from "@zcode/shared";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@zui/components/ui/command.js";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@zui/components/ui/popover.js";
import {
  matchesGitBranchSearch,
  resolveGitBranchTriggerLabel,
} from "@zui/git-branch-switcher/display.js";
import {
  GitBranchCreateDialog,
  GitBranchSwitchAssistDialog,
} from "@zui/git-branch-switcher/GitBranchDialogs.js";
import { GitGraphDialog } from "@zui/git-graph/GitGraphDialog.js";
import { useGitBranchSwitcher } from "@zui/hooks/useGitBranchSwitcher.js";
// KenFutWork 宿主件（G4/Q10）：工作树管理入口。
import { WorktreeMenu } from "@zui/host/WorktreeMenu.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  isCoarseTouchDevice,
  shouldRestoreChatInputFocusAfterPickerClose,
} from "@zui/lib/pickerFocus.js";
import {
  ChevronDownIcon,
  GitBranchIcon,
  GitGraph,
  LoaderIcon,
  PlusIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

interface GitBranchSwitcherProps {
  workspacePath: string;
  gitSummary: GitRepositorySummary;
  dirtyFileCount: number;
  onRefreshGit: () => void;
  className?: string;
  triggerClassName?: string;
  popoverClassName?: string;
  branchListClassName?: string;
  markAsWorkspaceHeaderBranch?: boolean;
  popoverSide?: "top" | "bottom" | "left" | "right";
  avoidPopoverCollisions?: boolean;
  showFooterActions?: boolean;
}

export function GitBranchSwitcher({
  workspacePath,
  gitSummary,
  dirtyFileCount,
  onRefreshGit,
  className,
  triggerClassName,
  popoverClassName,
  branchListClassName,
  markAsWorkspaceHeaderBranch = false,
  popoverSide = "top",
  avoidPopoverCollisions = true,
  showFooterActions = true,
}: GitBranchSwitcherProps) {
  const { intl, locale } = useZCodeIntl();
  const glass = useGlass();
  const numberFormatter = new Intl.NumberFormat(locale);
  const commandListRef = useRef<HTMLDivElement | null>(null);
  const [gitGraphDialogOpen, setGitGraphDialogOpen] = useState(false);
  const {
    open,
    setOpen,
    createDialogOpen,
    setCreateDialogOpen,
    createBranchName,
    setCreateBranchName,
    commitMessage,
    setCommitMessage,
    commitError,
    switchAssistStep,
    switchAssistState,
    branchesResult,
    loadingBranches,
    mutationPending,
    switchBranch,
    createBranchAndSwitch,
    openSwitchCommitDialog,
    closeSwitchAssistDialog,
    commitAndSwitchBranch,
  } = useGitBranchSwitcher({
    workspacePath,
    currentBranchName: gitSummary.branchName,
    headRefType: gitSummary.headRefType,
    onRefreshGit,
  });

  const isVisible = gitSummary.isGitAvailable && gitSummary.isRepository;
  const displayedCurrentBranchName =
    branchesResult?.currentBranchName ?? gitSummary.branchName;
  const triggerLabel = useMemo(
    () =>
      resolveGitBranchTriggerLabel({
        headRefType: gitSummary.headRefType,
        currentBranchName: displayedCurrentBranchName,
        detachedLabel: intl.formatMessage({ id: "git.head.detached" }),
        fallbackLabel: intl.formatMessage({ id: "git.branchSwitcher.label" }),
      }),
    [displayedCurrentBranchName, gitSummary.headRefType, intl],
  );
  const currentBranchDirtyLabel = useMemo(
    () =>
      dirtyFileCount > 0
        ? intl.formatMessage(
            { id: "git.branchSwitcher.currentDirty" },
            { count: numberFormatter.format(dirtyFileCount) },
          )
        : null,
    [dirtyFileCount, intl, numberFormatter],
  );
  const switchAssistCurrentBranchLabel = useMemo(() => {
    if (!switchAssistState) {
      return triggerLabel;
    }

    return resolveGitBranchTriggerLabel({
      headRefType: gitSummary.headRefType,
      currentBranchName: switchAssistState.currentBranchName,
      detachedLabel: intl.formatMessage({ id: "git.head.detached" }),
      fallbackLabel: intl.formatMessage({ id: "git.branchSwitcher.label" }),
    });
  }, [gitSummary.headRefType, intl, switchAssistState, triggerLabel]);
  const branchSearchFilter = useCallback(
    (value: string, search: string) =>
      matchesGitBranchSearch(value, search) ? 1 : 0,
    [],
  );

  useEffect(() => {
    if (!open || !branchesResult?.branches.length) {
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      const selectedItem =
        commandListRef.current?.querySelector<HTMLElement>(
          '[data-branch-current="true"]',
        ) ?? null;
      selectedItem?.scrollIntoView({ block: "nearest" });
    });

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [branchesResult, open]);

  const handleContentKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Tab") {
        return;
      }

      const highlightedItem =
        event.currentTarget.querySelector<HTMLElement>(
          '[data-slot="command-item"][data-selected="true"]:not([data-disabled=true])',
        ) ??
        event.currentTarget.querySelector<HTMLElement>(
          '[data-slot="command-item"]:not([data-disabled=true])',
        );

      if (!highlightedItem) {
        return;
      }

      event.preventDefault();
      highlightedItem.click();
    },
    [],
  );

  if (!isVisible) {
    return null;
  }

  return (
    <>
      <div
        data-workspace-header-branch={
          markAsWorkspaceHeaderBranch ? "true" : undefined
        }
        className={cn("flex items-center px-1 pt-2", className)}
      >
        <Popover
          glassBehavior="morph"
          glassFrom={popoverSide === "top" ? "bottom" : "top"}
          open={open}
          onOpenChange={setOpen}
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size={"default"}
              disabled={mutationPending}
              aria-label={intl.formatMessage({
                id: "git.branchSwitcher.trigger.ariaLabel",
              })}
              className={cn(
                "min-w-0 rounded-full text-ui-base/relaxed",
                "max-w-full pl-3 pr-2",
                triggerClassName,
              )}
            >
              <GitBranchIcon
                data-branch-switcher-primary-icon="true"
                className="size-4 text-foreground-subtle"
              />
              <>
                <span className="min-w-0 max-w-25 truncate text-left">
                  {triggerLabel}
                </span>
                {loadingBranches || mutationPending ? (
                  <LoaderIcon
                    data-branch-switcher-trailing-icon="true"
                    className="size-3.5 animate-spin text-foreground-subtle"
                  />
                ) : (
                  <ChevronDownIcon
                    data-branch-switcher-trailing-icon="true"
                    className="size-3.5 text-foreground-subtle"
                  />
                )}
              </>
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            side={popoverSide}
            avoidCollisions={avoidPopoverCollisions}
            className={cn(glass ? "w-80! gap-0 p-1.5!" : "w-80 gap-0 bg-menu p-0", popoverClassName)}
            initialFocus={isCoarseTouchDevice() ? "none" : '[data-slot="command-input"]'}
            finalFocus={shouldRestoreChatInputFocusAfterPickerClose({ isCoarseTouchDevice: isCoarseTouchDevice() }) ? '[data-testid="chat-input"]' : "none"}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              if (isCoarseTouchDevice()) {
                // 手机触控设备打开分支列表时，自动聚焦搜索框会拉起系统键盘遮挡列表。
                // 移动端保留触发器焦点，用户需要搜索时再手动点输入框；桌面端继续自动进入搜索。
                return;
              }

              const target = event.currentTarget;
              if (!(target instanceof HTMLElement)) {
                return;
              }
              const searchInput = target.querySelector<HTMLElement>(
                '[data-slot="command-input"]',
              );
              searchInput?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (
                !shouldRestoreChatInputFocusAfterPickerClose({
                  isCoarseTouchDevice: isCoarseTouchDevice(),
                })
              ) {
                return;
              }
              const input = document.querySelector<HTMLElement>(
                '[data-testid="chat-input"]',
              );
              input?.focus();
            }}
          >
            <Command
              className="bg-transparent p-0 text-foreground"
              filter={branchSearchFilter}
              onKeyDown={handleContentKeyDown}
            >
              <CommandInput
                placeholder={intl.formatMessage({
                  id: "git.branchSwitcher.searchPlaceholder",
                })}
                className="h-8"
              />
              <CommandList
                ref={commandListRef}
                className={cn("max-h-72", branchListClassName)}
              >
                <CommandEmpty className="px-4 py-5 text-foreground-subtle">
                  {loadingBranches
                    ? intl.formatMessage({ id: "common.loading" })
                    : intl.formatMessage({ id: "git.branchSwitcher.empty" })}
                </CommandEmpty>
                <CommandGroup
                  heading={intl.formatMessage({
                    id: "git.branchSwitcher.section.branches",
                  })}
                  className="space-y-0.5 p-1 **:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:py-2 **:[[cmdk-group-heading]]:text-ui-base **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-foreground-subtle"
                >
                  {(branchesResult?.branches ?? []).map((branch) => {
                    const isCurrent =
                      branch.name === displayedCurrentBranchName;
                    return (
                      <CommandItem
                        key={branch.name}
                        value={branch.name}
                        data-checked={isCurrent ? "true" : undefined}
                        data-branch-current={isCurrent ? "true" : undefined}
                        disabled={mutationPending}
                        className={cn(
                          "items-start gap-3 rounded-lg px-3 py-2 text-ui-base",
                        )}
                        onSelect={() => {
                          void switchBranch(branch.name);
                        }}
                      >
                        <GitBranchIcon className="mt-0.5 size-4 text-foreground-subtle" />
                        <div className="min-w-0 flex-1 flex flex-col gap-1 text-left">
                          <div className="truncate text-ui-base font-medium text-foreground">
                            {branch.name}
                          </div>
                          {isCurrent && currentBranchDirtyLabel ? (
                            <p className="pt-0.5 text-ui-base text-foreground-subtle">
                              {currentBranchDirtyLabel}
                            </p>
                          ) : null}
                        </div>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              </CommandList>
            </Command>
            {showFooterActions ? (
              <div className="border-t border-border p-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="lg"
                  className="w-full justify-start px-2 text-foreground hover:bg-menu-hover hover:text-foreground"
                  disabled={mutationPending}
                  onClick={() => {
                    setOpen(false);
                    setCreateDialogOpen(true);
                  }}
                >
                  <PlusIcon className="size-4 text-foreground-subtle" />
                  {intl.formatMessage({
                    id: "git.branchSwitcher.createAction",
                  })}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="lg"
                  className="w-full justify-start px-2 text-foreground hover:bg-menu-hover hover:text-foreground"
                  onClick={() => {
                    setOpen(false);
                    setGitGraphDialogOpen(true);
                  }}
                >
                  <GitGraph className="size-4 text-foreground-subtle" />
                  {intl.formatMessage({ id: "gitGraph.menuAction" })}
                </Button>
                {/* KenFutWork 宿主件（G4/Q10）：工作树管理入口。 */}
                <WorktreeMenu
                  workspacePath={workspacePath}
                  currentBranchName={displayedCurrentBranchName}
                  onDone={onRefreshGit}
                />
              </div>
            ) : null}
          </PopoverContent>
        </Popover>
      </div>

      <GitBranchCreateDialog
        open={createDialogOpen}
        branchName={createBranchName}
        mutationPending={mutationPending}
        onOpenChange={(nextOpen) => {
          setCreateDialogOpen(nextOpen);
          if (!nextOpen) {
            setCreateBranchName("");
          }
        }}
        onBranchNameChange={setCreateBranchName}
        onCancel={() => {
          setCreateDialogOpen(false);
          setCreateBranchName("");
        }}
        onSubmit={() => {
          void createBranchAndSwitch();
        }}
      />

      <GitGraphDialog
        open={gitGraphDialogOpen}
        workspacePath={workspacePath}
        onOpenChange={setGitGraphDialogOpen}
      />

      <GitBranchSwitchAssistDialog
        step={switchAssistStep}
        state={switchAssistState}
        currentBranchLabel={switchAssistCurrentBranchLabel}
        commitMessage={commitMessage}
        commitError={commitError}
        mutationPending={mutationPending}
        onClose={closeSwitchAssistDialog}
        onOpenCommit={openSwitchCommitDialog}
        onCommitMessageChange={setCommitMessage}
        onSubmit={() => {
          void commitAndSwitchBranch();
        }}
      />
    </>
  );
}
