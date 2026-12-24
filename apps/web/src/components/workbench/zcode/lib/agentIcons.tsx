import type { HarnessIconKind } from "@kenfutwork/shared";
import { resolveAgentIconLabel } from "@zui/lib/agentDirectory.js";
import { Users } from "lucide-react";

/**
 * 统一的智能体品牌矢量图标集：覆盖内置引擎与全部本机 CLI 智能体。
 * 在 xs（16px）/ sm（20px）/ md（28px）三档均渲染清晰矢量轮廓，不再退回双字母色块。
 */
function BrandSvg({
  iconKind,
  className,
}: {
  iconKind: HarnessIconKind;
  className: string;
}) {
  switch (iconKind) {
    case "first-party":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 2.5L14.7 9.3L21.5 12L14.7 14.7L12 21.5L9.3 14.7L2.5 12L9.3 9.3L12 2.5Z"
            fill="currentColor"
          />
        </svg>
      );
    case "claude-code":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <g stroke="#D97757" strokeWidth="2.1" strokeLinecap="round">
            <path d="M12 3V8.2" />
            <path d="M12 15.8V21" />
            <path d="M3 12H8.2" />
            <path d="M15.8 12H21" />
            <path d="M5.6 5.6L9.3 9.3" />
            <path d="M14.7 14.7L18.4 18.4" />
            <path d="M18.4 5.6L14.7 9.3" />
            <path d="M9.3 14.7L5.6 18.4" />
          </g>
        </svg>
      );
    case "codex":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <g stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round">
            <path d="M12 3.2a3.8 3.8 0 0 1 3.3 1.9l2.4 4.2a3.8 3.8 0 0 1 0 3.8l-2.4 4.2a3.8 3.8 0 0 1-6.6 0l-2.4-4.2a3.8 3.8 0 0 1 0-3.8l2.4-4.2A3.8 3.8 0 0 1 12 3.2Z" />
            <path d="M12 3.2v6.1l5.3 3.1" />
            <path d="M18.3 8.8l-5.3 3.1v6.2" />
            <path d="M12 20.8v-6.1l-5.3-3.1" />
            <path d="M5.7 15.2l5.3-3.1V5.9" />
          </g>
        </svg>
      );
    case "opencode":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4.5 2.5H19.5V21.5H4.5V2.5ZM8.3 6.3V17.7H15.7V6.3H8.3Z"
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
          />
          <rect
            x="8.3"
            y="10.2"
            width="7.4"
            height="7.5"
            fill="currentColor"
            opacity="0.32"
          />
        </svg>
      );
    case "deepseek":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4.2 13.8C4.2 8.9 7.8 5.4 12.6 5.4C15.9 5.4 18.6 7.1 19.8 9.8C20.5 9.4 21.4 9.5 21.8 10.1C21.1 11.4 20.3 12.2 19.6 12.6C19.2 16.4 16 19.1 11.7 19.1C7.4 19.1 4.2 16.9 4.2 13.8Z"
            fill="#4D6BFE"
          />
          <path
            d="M6.4 9.2C5.2 8.2 4.1 8.3 3.2 9.1C4.3 9.7 5.1 10.6 5.6 11.7"
            stroke="#4D6BFE"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="15.2" cy="11.4" r="1.25" fill="#FFFFFF" />
        </svg>
      );
    case "command-code":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#18181B" />
          <path
            d="M9.6 9.6V8a1.6 1.6 0 1 0-1.6 1.6h8a1.6 1.6 0 1 0-1.6-1.6v8a1.6 1.6 0 1 0 1.6-1.6H8A1.6 1.6 0 1 0 9.6 16V9.6Z"
            stroke="#FFFFFF"
            strokeWidth="1.55"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "antigravity":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M5.2 19.2C7.4 13.8 9.5 6.4 12 4.2C14.5 6.4 16.6 13.8 18.8 19.2C16.9 18.6 14.9 15.1 12 15.1C9.1 15.1 7.1 18.6 5.2 19.2Z"
            fill="currentColor"
          />
        </svg>
      );
    case "gemini":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 2.5C12.9 7.8 16.2 11.1 21.5 12C16.2 12.9 12.9 16.2 12 21.5C11.1 16.2 7.8 12.9 2.5 12C7.8 11.1 11.1 7.8 12 2.5Z"
            fill="#4F7DF3"
          />
        </svg>
      );
    case "grok":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <circle
            cx="11.6"
            cy="12.4"
            r="6.8"
            stroke="currentColor"
            strokeWidth="2"
          />
          <path
            d="M5.4 18.8L18.8 4.8"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </svg>
      );
    case "kimi":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M6.5 5.5V18.5M6.5 12.4L14.2 5.5M10.4 9.1L15.6 18.5"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="17.8" cy="6.2" r="2.2" fill="#007AFF" />
        </svg>
      );
    case "kiro":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 3.5C7.9 3.5 5 6.6 5 10.7V19.2C5 20 5.9 20.4 6.5 19.9L8.9 18L11.4 19.9C11.8 20.2 12.2 20.2 12.6 19.9L15.1 18L17.5 19.9C18.1 20.4 19 20 19 19.2V10.7C19 6.6 16.1 3.5 12 3.5Z"
            fill="#8B5CF6"
          />
          <ellipse cx="9.6" cy="11.2" rx="1.15" ry="1.65" fill="#FFFFFF" />
          <ellipse cx="14.4" cy="11.2" rx="1.15" ry="1.65" fill="#FFFFFF" />
        </svg>
      );
    case "copilot":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4.2 12.6C4.2 8.2 7.4 5.5 12 5.5C16.6 5.5 19.8 8.2 19.8 12.6V14.4C19.8 16.9 17.8 18.5 15.2 18.5H8.8C6.2 18.5 4.2 16.9 4.2 14.4V12.6Z"
            stroke="currentColor"
            strokeWidth="1.8"
          />
          <path
            d="M7.8 12.5H10.5M13.5 12.5H16.2"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M2.5 12.5H4.2M19.8 12.5H21.5"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );
    case "devin":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <circle cx="8.2" cy="7.5" r="3" fill="currentColor" />
          <circle cx="15.8" cy="12" r="3" fill="currentColor" />
          <circle cx="8.2" cy="16.5" r="3" fill="currentColor" />
          <path
            d="M10.4 9L13.5 10.8M13.5 13.2L10.4 15"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </svg>
      );
    case "droid":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="2.2" fill="currentColor" />
          <g stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
            <path d="M12 4.2V7.4" />
            <path d="M12 16.6V19.8" />
            <path d="M5.2 8.1L8 9.7" />
            <path d="M16 14.3L18.8 15.9" />
            <path d="M18.8 8.1L16 9.7" />
            <path d="M8 14.3L5.2 15.9" />
          </g>
        </svg>
      );
    case "mistral-vibe":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <rect x="3" y="4.5" width="3.6" height="3.6" fill="#F97316" />
          <rect x="17.4" y="4.5" width="3.6" height="3.6" fill="#F97316" />
          <rect x="3" y="8.1" width="7.2" height="3.6" fill="#FB923C" />
          <rect x="13.8" y="8.1" width="7.2" height="3.6" fill="#FB923C" />
          <rect x="3" y="11.7" width="18" height="3.6" fill="#EA580C" />
          <rect x="3" y="15.3" width="3.6" height="4.2" fill="#C2410C" />
          <rect x="10.2" y="15.3" width="3.6" height="4.2" fill="#C2410C" />
          <rect x="17.4" y="15.3" width="3.6" height="4.2" fill="#C2410C" />
        </svg>
      );
    case "muse-code":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4.2 14.8C4.2 10.6 6.2 7.5 8.6 7.5C10.5 7.5 11.4 9.5 12 11.2C12.6 9.5 13.5 7.5 15.4 7.5C17.8 7.5 19.8 10.6 19.8 14.8C19.8 16.7 18.6 17.8 17.1 17.8C15.1 17.8 13.8 15.2 12 12.2C10.2 15.2 8.9 17.8 6.9 17.8C5.4 17.8 4.2 16.7 4.2 14.8Z"
            stroke="#0081FB"
            strokeWidth="2.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "qwen":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 3.2L19.4 7.5V16.1L12 20.4L4.6 16.1V7.5L12 3.2Z"
            stroke="#6366F1"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path
            d="M12 7.2L16.2 9.6V14.4L12 16.8L7.8 14.4V9.6L12 7.2Z"
            fill="#818CF8"
          />
        </svg>
      );
    case "minimax-code":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4.5 17.5V7.5L9.5 13.5L14.5 7.5V17.5"
            stroke="#E11D48"
            strokeWidth="2.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M16.8 11.2C18.5 11.2 19.8 12.5 19.8 14.2C19.8 16 18.5 17.3 16.8 17.3"
            stroke="#FB7185"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case "qoder":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <circle
            cx="11.5"
            cy="11.5"
            r="6.2"
            stroke="currentColor"
            strokeWidth="2.1"
          />
          <path
            d="M14.8 14.8L19.2 19.2"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "hermes":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M7 13.5C7 9.5 9.2 6.8 12.6 6.8C15.8 6.8 18 9.2 18 12.8V16.8C18 17.6 17.3 18.2 16.5 18.2H8.5C7.7 18.2 7 17.6 7 16.8V13.5Z"
            fill="currentColor"
          />
          <path
            d="M4 9.5L8.2 8.2M4.5 12.2L7.5 11.4"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="14.5" cy="12" r="1.15" fill="#FFFFFF" />
        </svg>
      );
    case "cline":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M16.8 8.2A6.5 6.5 0 1 0 16.8 15.8"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <circle cx="16.8" cy="12" r="1.4" fill="currentColor" />
        </svg>
      );
    case "pi":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4.5 6.5H19.5M8.8 6.5V17.5M15.2 6.5V15.5C15.2 16.9 16.1 17.5 17.4 17.5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "omp":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <circle
            cx="12"
            cy="12"
            r="6.6"
            stroke="currentColor"
            strokeWidth="2.1"
          />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" />
        </svg>
      );
    case "acp":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M9 6V10M15 6V10M7.5 10H16.5V12.5C16.5 15 14.5 17 12 17C9.5 17 7.5 15 7.5 12.5V10ZM12 17V20"
            stroke="#0284C7"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    default:
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="4.5"
            y="6"
            width="15"
            height="12"
            rx="3.5"
            stroke="currentColor"
            strokeWidth="1.8"
          />
          <circle cx="9.5" cy="12" r="1.2" fill="currentColor" />
          <circle cx="14.5" cy="12" r="1.2" fill="currentColor" />
        </svg>
      );
  }
}

export function AgentIcon({
  iconKind,
  size = "sm",
  className = "",
  decorative = false,
}: {
  iconKind: HarnessIconKind;
  size?: "xs" | "sm" | "md";
  className?: string;
  decorative?: boolean;
}) {
  const boxCls = size === "xs" ? "size-4" : size === "md" ? "size-7" : "size-5";
  const svgCls =
    size === "xs"
      ? "size-3.5 shrink-0"
      : size === "md"
        ? "size-5 shrink-0"
        : "size-4 shrink-0";
  return (
    <span
      data-agent-icon={iconKind}
      aria-hidden={decorative ? true : undefined}
      title={decorative ? undefined : resolveAgentIconLabel(iconKind)}
      className={`inline-flex shrink-0 items-center justify-center text-foreground ${boxCls} ${className}`}
    >
      <BrandSvg iconKind={iconKind} className={svgCls} />
    </span>
  );
}

/** 群聊标识：展示管理员图标与成员数量角标，区别于文件夹折叠分组。 */
export function GroupChatBadge({
  adminIconKind,
  memberCount,
}: {
  adminIconKind: HarnessIconKind;
  memberCount: number;
}) {
  return (
    <span
      data-conversation-kind="group"
      className="relative inline-flex shrink-0 items-center"
    >
      <AgentIcon iconKind={adminIconKind} size="sm" />
      <span className="ml-0.5 inline-flex items-center gap-0.5 rounded bg-muted px-1 text-[10px] font-medium text-muted-foreground tabular-nums">
        <Users className="size-2.5" />
        {memberCount}
      </span>
    </span>
  );
}
