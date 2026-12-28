import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { zcodeUiProtocol as protocol } from "@kenfutwork/shared";
import { describe, expect, it, vi } from "vitest";
import { createCodeUiHttpFixture } from "./code-ui-http.fixture.js";
import {
  type Fixture,
  type Host,
  snapshot,
  waitPhase,
} from "./history-fork.fixture.js";
import { createCodeSessionFixture } from "./host-session.fixture.js";
import { heldModel } from "./model-stream.fixture.js";
import {
  modelRequestSchema,
  questions,
  questionText,
  selectedOption,
} from "./user-question-model.fixture.js";

async function waitForInteraction(fixture: Fixture, sessionId: string) {
  return vi.waitFor(
    async () => {
      const current = await snapshot(fixture, sessionId);
      expect(current.pendingInteractions).toHaveLength(1);
      return current.pendingInteractions[0]!;
    },
    { timeout: 30_000 },
  );
}

async function answerChild(
  host: Host,
  child: protocol.ConversationSnapshot,
  answer: protocol.CommandPayloadMap["resolveInteraction"]["answer"],
) {
  const response = await host.stream.rpc("sendConversationCommandV4", [
    {
      workspacePath: host.workspacePath,
      projectId: host.projectId,
      envelope: {
        sessionId: child.sessionId,
        commandId: randomUUID(),
        clientId: host.clientId,
        type: "resolveInteraction",
        taskControl: child.taskControl,
        payload: {
          interactionId: child.pendingInteractions[0]!.interactionId,
          answer,
        },
        issuedAt: Date.now(),
      },
    },
  ]);
  expect(response.body.result, JSON.stringify(response.body)).toMatchObject({
    status: "accepted",
  });
}

describe.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "父会话切换完全访问时保留子会话交互 integration",
  () => {
    it.each(["前台审批", "后台提问"] as const)(
      "%s仍能答复，子任务后续写入继续等待审批",
      async (scenario) => {
        const fixture = await createCodeUiHttpFixture();
        const detached = scenario === "后台提问";
        const question = {
          id: "ask-choice",
          name: "AskUserQuestion",
          arguments: { questions },
        };
        const write = (id: string) => ({
          id,
          name: "Write",
          arguments: { file_path: `${id}.txt`, content: id },
        });
        const model = await heldModel({
          initialTool: {
            id: "child-interaction",
            name: "Task",
            arguments: {
              subagent_type: "worker",
              description: "确认选择后写入文件",
              ownership: ["."],
              completion_criteria: "返回写入结果",
              run_in_background: detached,
            },
          },
          // 后台父子请求顺序不固定，两者各提问一次，先答复并结束父运行。
          toolsByRequest: detached
            ? { 1: question, 2: question, 4: write("next-write") }
            : { 1: write("original-write"), 2: write("next-write") },
        });
        let host: Host | undefined;
        try {
          host = await createCodeSessionFixture(model.baseUrl, {
            client: fixture.client,
            initialConfig: { mode: "build", planEnabled: false },
          });
          await host.command("sendText", { text: "派发子任务" });
          const { sessionId } = host;
          const childId = await vi.waitFor(
            async () => {
              const root = await snapshot(fixture, sessionId);
              const child = root.subagents?.running[0];
              if (!child) throw new Error("等待子任务开始");
              return child.childSessionId;
            },
            { timeout: 30_000 },
          );
          const pending = await waitForInteraction(fixture, childId);
          expect(pending.kind).toBe(detached ? "userInput" : "permission");
          if (detached) {
            const own = await waitForInteraction(fixture, sessionId);
            const response = await host.command("resolveInteraction", {
              interactionId: own.interactionId,
              answer: { action: "accept", freeText: "父会话答复" },
            });
            expect(response.body.result.status).toBe("accepted");
            await vi.waitFor(() => expect(model.requests).toHaveLength(4), {
              timeout: 30_000,
            });
            model.finish(3);
            await waitPhase(fixture, sessionId, "completedSuccess");
          }
          const parent = await snapshot(fixture, sessionId);
          const changed = await host.command(
            "switchCollaborationMode",
            { mode: "yolo" },
            undefined,
            { baseRevision: parent.revision, baseLogEpoch: parent.logEpoch },
          );
          expect(changed.body.result.status).toBe("accepted");
          const child = await snapshot(fixture, childId);
          expect(child.pendingInteractions).toEqual([pending]);
          await answerChild(
            host,
            child,
            detached
              ? {
                  action: "accept",
                  content: { answers: { [questionText]: selectedOption } },
                }
              : { optionId: "allowOnce" },
          );
          const next = await waitForInteraction(fixture, childId);
          expect(next.interactionId).not.toBe(pending.interactionId);
          expect(next.payload).toMatchObject({
            kind: "permission",
            toolName: "Write",
          });
          if (detached) {
            const reply = modelRequestSchema
              .parse(model.requests[4]?.body)
              .messages.find(
                (message) =>
                  message.role === "tool" &&
                  message.tool_call_id === question.id,
              );
            expect(JSON.parse(String(reply?.content))).toMatchObject({
              answers: { [questionText]: selectedOption },
            });
          } else {
            expect(
              await readFile(
                join(host.workspacePath, "original-write.txt"),
                "utf8",
              ),
            ).toBe("original-write");
          }
          await answerChild(host, await snapshot(fixture, childId), {
            optionId: "deny",
          });
          const last = detached ? 5 : 3;
          await vi.waitFor(
            () => expect(model.requests).toHaveLength(last + 1),
            { timeout: 30_000 },
          );
          await expect(
            readFile(join(host.workspacePath, "next-write.txt")),
          ).rejects.toMatchObject({ code: "ENOENT" });
          model.finish(last);
          await waitPhase(fixture, childId, "completedSuccess");
        } finally {
          if (host) await host.dispose();
          await model.close();
          await fixture.close();
        }
      },
      120_000,
    );
  },
);
