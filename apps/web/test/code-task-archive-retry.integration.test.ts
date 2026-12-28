// @vitest-environment node
import { zcodeUiProtocol as protocol } from "@kenfutwork/shared";
import { expect, it } from "vitest";
import { withProjectionResources } from "./setup/code-task-project-projection.fixture.js";

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "归档失败后再次点击读取当前任务版本，迟到的旧请求仍然被拒绝",
  async () => {
    await withProjectionResources(async ({ session, client }) => {
      const service = client.services.zcodeTaskService;
      const target = {
        taskId: session.sessionId,
        workspacePath: session.workspacePath,
        workspaceIdentity: JSON.stringify([
          session.projectId,
          session.workspacePath,
        ]),
      };
      const archived = await service.archiveTask(target);
      const oldControl = protocol.conversationTaskControlSchema.parse(
        archived.taskControl,
      );
      const restored = await session.client.request("/api/code-ui/rpc", {
        service: "zcode-task",
        method: "unarchiveTask",
        args: [{ ...target, taskControl: oldControl }],
      });
      expect(restored.status, JSON.stringify(restored.body)).toBe(200);
      const current = protocol.conversationSnapshotSchema.parse(
        await session.snapshot(),
      );
      expect(current.taskControl?.branchGeneration).toBe(
        oldControl.branchGeneration + 1,
      );
      await expect(service.archiveTask(target)).rejects.toMatchObject({
        status: 409,
      });
      expect(
        protocol.conversationSnapshotSchema.parse(await session.snapshot())
          .taskControl,
      ).toEqual(current.taskControl);

      const retried = await service.archiveTask(target);
      expect(retried.taskControl?.branchGeneration).toBe(
        oldControl.branchGeneration + 2,
      );
      await expect(
        service.archiveTask({ ...target, taskControl: oldControl }),
      ).rejects.toMatchObject({ status: 409 });
      expect(client.workspaces.taskObservation(target.taskId)).toMatchObject({
        projectId: session.projectId,
        branchGeneration: retried.taskControl?.branchGeneration,
      });
      await service.unarchiveTask(target);
    });
  },
  120_000,
);
