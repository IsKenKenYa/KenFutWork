export type ToolGate = (
  toolName: string,
  /** 子代理派发时提供目标定义的只读属性。 */
  detail?: { subagentReadOnly?: boolean },
  /** 本次调用的实参：路径/命令规则据此取被操作的路径与命令。 */
  args?: Record<string, unknown>,
) => { allowed: true } | { allowed: false; reason: string };

/**
 * 工具门的旁路钩子：运行时接上它，就能把「被拒的调用」合成成 tool.* 事件下发给
 * 客户端（此前门一拦，客户端什么都看不到），并据连续拒绝次数做有界失败。
 */
export interface ToolGateHooks {
  onDenied(entry: {
    toolCallId: string;
    toolName: string;
    reason: string;
    input?: Record<string, unknown> | undefined;
  }): void;
  onAllowed?(toolName: string): void;
}
