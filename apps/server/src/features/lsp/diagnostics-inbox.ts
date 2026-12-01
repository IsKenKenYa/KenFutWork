/**
 * 自动诊断的「刚修改文件」清单（按 run 隔离）。
 *
 * 写工具执行成功后登记文件路径，下一次模型请求前取走并查询语言服务器；
 * run 结束（turn-stopping）时清空，防止长期实例里按 runId 累积泄漏。
 *
 * 单 run 保留上限是内存护栏而不是业务策略：模型连续改几十个文件时，
 * 只保留最近修改的最后若干个（更新的写入更重要），超出部分直接丢弃。
 */

/** 单 run 最多保留的待诊断文件数（内存护栏，非用户可调的业务上限）。 */
const MAX_TRACKED_FILES_PER_RUN = 50;

/**
 * 同时保有记录的 run 上限（内存护栏）。`turn-stopping` 被前置 listener 打断时，
 * 该 run 的清空会被跳过；超出上限按先进先出淘汰最旧的 run，
 * 避免长期实例里的记录无限累积。
 */
const MAX_TRACKED_RUNS = 128;

export interface PendingDiagnosticsFile {
  /** 工具参数里的原始路径（相对 Task 主目录或授权目录内绝对路径）。 */
  filePath: string;
  /** 产生这次写入的工具名（Write / Edit / ApplyPatch）。 */
  toolName: string;
  recordedAt: number;
}

export interface LspDiagnosticsInbox {
  /** 登记本 run 刚修改的文件；重复路径只保留最新一条。 */
  record(input: {
    runId: string;
    filePaths: readonly string[];
    toolName: string;
    now?: number;
  }): void;
  /** 取走本 run 的待诊断文件（消费即清空，避免同一改动反复注入上下文）。 */
  take(runId: string, limit: number): PendingDiagnosticsFile[];
  /** run 结束时清空该 run 的记录。 */
  clear(runId: string): void;
  /** 当前保有记录的 run 数（诊断与泄漏排查用）。 */
  pendingRuns(): number;
}

export function createLspDiagnosticsInbox(): LspDiagnosticsInbox {
  const runs = new Map<string, PendingDiagnosticsFile[]>();
  return {
    record({ runId, filePaths, toolName, now }) {
      const paths = filePaths.filter((path) => path.trim().length > 0);
      if (paths.length === 0) return;
      const existing = runs.get(runId) ?? [];
      for (const filePath of paths) {
        const previous = existing.findIndex(
          (entry) => entry.filePath === filePath,
        );
        if (previous >= 0) existing.splice(previous, 1);
        existing.push({ filePath, toolName, recordedAt: now ?? Date.now() });
      }
      // 只保留最近修改的若干文件：更早的写入会被后续写入覆盖掉诊断价值。
      const kept = existing.slice(-MAX_TRACKED_FILES_PER_RUN);
      // 先删再写：Map 的插入顺序就是淘汰顺序，刚登记的 run 排到最后。
      runs.delete(runId);
      runs.set(runId, kept);
      while (runs.size > MAX_TRACKED_RUNS) {
        const oldest = runs.keys().next().value;
        if (oldest === undefined) break;
        runs.delete(oldest);
      }
    },
    take(runId, limit) {
      const existing = runs.get(runId) ?? [];
      if (existing.length === 0) return [];
      const take = existing.splice(0, Math.max(1, limit));
      if (existing.length === 0) runs.delete(runId);
      return take;
    },
    clear(runId) {
      runs.delete(runId);
    },
    pendingRuns() {
      return runs.size;
    },
  };
}
