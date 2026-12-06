import { createHash } from "node:crypto";
import type { zcodeUiProtocol as protocol } from "@kenfutwork/shared";
import type { CodeUiService } from "../code-ui/service.js";
import type { ExecutionScopes } from "../execution/scope-service.js";
import type { LocalInstanceService } from "../local-instance/types.js";
import { ScheduleError, type ScheduleRunner } from "./types.js";

/**
 * 触发键 → 稳定命令标识。
 *
 * 同一个任务同一次应触发时刻永远得到同一个标识：创建会话与提交输入都复用它，
 * 崩溃后重试或两个调度进程同时推进时，Code UI 的命令幂等记录会收敛到同一条输入，
 * 不会重复创建任务或重复发起运行。
 */
function stableCommandId(triggerKey: string, purpose: string): string {
  return `schedule-${createHash("sha256")
    .update(`${purpose}:${triggerKey}`)
    .digest("hex")
    .slice(0, 40)}`;
}

/**
 * 定时任务的消费方：在目标项目里创建 Code Task，并立即提交保存的提示词。
 *
 * 使用 `serviceActor()`（实例服务身份）而不是某个浏览器会话：
 * 调度发生在没有接入客户端的后台时刻，运行归属仍是本实例。
 */
export function createCodeUiScheduleRunner(deps: {
  codeUi: Pick<CodeUiService, "createSession" | "admitExternalRun">;
  executionScopes: Pick<ExecutionScopes, "openTask">;
  localInstance: Pick<LocalInstanceService, "serviceActor">;
}): ScheduleRunner {
  return {
    async run({ schedule, triggerKey }) {
      const actor = await deps.localInstance.serviceActor();
      const envelope: protocol.CommandEnvelope = {
        clientId: actor.accessClientId ?? "host.schedules",
        commandId: stableCommandId(triggerKey, "create"),
        sessionId: null,
        type: "createSession",
        payload: { workspaceId: schedule.projectId },
        issuedAt: Date.now(),
      };
      let ack: protocol.CommandAck;
      try {
        ack = await deps.codeUi.createSession(actor, envelope);
      } catch (error) {
        throw new ScheduleError(
          "trigger_failed",
          `创建定时任务会话失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (ack.status !== "accepted" && ack.status !== "duplicate")
        throw new ScheduleError(
          "trigger_failed",
          ack.message ?? "定时任务会话未被接纳。",
        );
      if (ack.result?.type !== "createSession")
        throw new ScheduleError(
          "trigger_failed",
          "定时任务会话回执缺少会话标识。",
        );
      const sessionId = ack.result.sessionId;
      const handle = await deps.executionScopes.openTask(actor, sessionId);
      let admitted: Awaited<ReturnType<CodeUiService["admitExternalRun"]>>;
      try {
        admitted = await deps.codeUi.admitExternalRun(
          actor,
          handle,
          stableCommandId(triggerKey, "input"),
          schedule.prompt,
          {
            sessionId,
            conversationId: sessionId,
            taskId: sessionId,
            projectId: schedule.projectId,
            prompt: schedule.prompt,
            preset: "code",
          },
          { automationId: `schedule:${schedule.id}` },
        );
      } catch (error) {
        throw new ScheduleError(
          "trigger_failed",
          `提交定时任务提示词失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      // publish 从派发一路走到本轮 Run 结束；这里只交出该过程，不阻塞调度扫描。
      // 派发失败（投影刷新、任务存在性检查等）由调度器回写为 failed。
      const dispatch = admitted.publish();
      // 调度器在记录接纳成功后还会等待回写，先挂空处理器避免该窗口内的未处理拒绝。
      void dispatch.catch(() => {});
      return {
        runId: admitted.runId,
        sessionId,
        dispatch,
      };
    },
  };
}
