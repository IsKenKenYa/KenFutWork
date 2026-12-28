import { randomUUID } from "node:crypto";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import type {
  FlowProjectControlReceipt,
  ProjectDirectoryRelinkRequest,
} from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import { createCodeUiHttpFixture } from "../code-ui/code-ui-http.fixture.js";
import { restartCodeUiHttpFixture } from "../code-ui/code-ui-restart.fixture.js";
import { createScopeRepository } from "../execution/scope-repository.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import type { FlowProjectControl } from "../flow/project-control.js";
import { createGenerationTargets } from "../generation/file-targets.js";
import { createGoalService } from "../goals/service.js";
import { createJobService } from "../jobs/job-service.js";
import { createJobRepository } from "../jobs/repository.js";
import { createLocalInstanceService } from "../local-instance/service.js";
import { createInProcessQueue } from "../queue/providers/in-process.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import { createProjectDirectoryRelinkService } from "./directory-relink.js";
import { createProjectRepository } from "./repository.js";

async function flowFixture(
  database?: Awaited<ReturnType<typeof createTaskWorkDatabase>>,
) {
  const db = database ?? (await createTaskWorkDatabase());
  const projects = createProjectRepository(db.persistence);
  const receipts = new Map<string, FlowProjectControlReceipt>();
  const targets = new Map<string, string>();
  const quiesced: string[] = [],
    completed: string[] = [];
  let quiesceUnknown = false,
    completeUnknown = false,
    inconsistentCompleteObservation = false,
    gatewayDown = false,
    remoteOutstanding = 0;
  let held: { promise: Promise<void>; entered: () => void } | undefined;
  const createProject = async (name: string) => {
    const oldRoot = join(db.directory, `${name}-old`),
      nextRoot = join(db.directory, `${name}-next`);
    await mkdir(oldRoot);
    await mkdir(nextRoot);
    const { project, canvas } = await projects.createProject({
      instanceId: db.instanceId,
      createdByClientId: db.actor.accessClientId,
      kind: "flow",
      name,
      slug: randomUUID(),
      description: null,
      canvasName: "Flow",
      workDir: oldRoot,
      additionalDirectories: [],
    });
    targets.set(project.id, nextRoot);
    receipts.set(project.id, {
      projectId: project.id,
      generation: 1,
      draining: false,
      localSettled: false,
      activeRunIds: [`local-${project.id}`],
      remoteStopped: 0,
      remoteOutstanding,
      operationId: null,
      quiesceSettled: false,
    });
    await rename(oldRoot, `${oldRoot}-missing`);
    if (!canvas) throw new Error("Flow 项目缺少原画布");
    return { projectId: project.id, canvasId: canvas.id, oldRoot, nextRoot };
  };
  const readReceipt = (projectId: string) => {
    const receipt = receipts.get(projectId);
    if (!receipt) throw new Error("Flow fixture project missing");
    return receipt;
  };
  const control: FlowProjectControl = {
    async snapshot(_actor, projectId) {
      // 网关进程不在/不可达：宿主的 observe 会把这里的失败降级为空回执。
      if (gatewayDown) throw new Error("fetch failed");
      return structuredClone(readReceipt(projectId));
    },
    async quiesce(_actor, projectId, input) {
      expect(db.localInstance.isDraining(projectId)).toBe(true);
      expect(db.localInstance.activeAdmissionCount(projectId)).toBe(0);
      const receipt = readReceipt(projectId);
      expect(input.expectedGeneration).toBe(receipt.generation);
      expect(receipt.draining).toBe(false);
      quiesced.push(projectId);
      Object.assign(receipt, {
        generation: receipt.generation + 1,
        operationId: input.operationId,
        draining: true,
        localSettled: !quiesceUnknown,
        quiesceSettled: !quiesceUnknown,
        activeRunIds: quiesceUnknown ? receipt.activeRunIds : [],
        remoteStopped: remoteOutstanding > 0 ? 1 : 0,
        remoteOutstanding,
      });
      held?.entered();
      await held?.promise;
      return quiesceUnknown
        ? { status: "unknown", observation: structuredClone(receipt) }
        : { status: "confirmed", receipt: structuredClone(receipt) };
    },
    async completeRelink(_actor, projectId, input) {
      expect(db.localInstance.isDraining(projectId)).toBe(true);
      const receipt = readReceipt(projectId);
      expect(input).toEqual({
        operationId: receipt.operationId,
        expectedGeneration: receipt.generation,
      });
      const row = await projects.findActiveById(db.instanceId, projectId);
      expect(row?.work_dir).toBe(targets.get(projectId));
      if (inconsistentCompleteObservation) {
        // Deliberately adversarial snapshot: the schema is valid, but outstanding work means it cannot prove completion.
        return {
          status: "unknown",
          observation: {
            ...structuredClone(receipt),
            draining: false,
            remoteOutstanding: 2,
          },
        };
      }
      if (completeUnknown) {
        // The gateway completed the mutation, but its response was lost; a later snapshot can confirm it.
        receipt.draining = false;
        completed.push(projectId);
        return { status: "unknown", observation: null };
      }
      if (remoteOutstanding > 0)
        return { status: "unknown", observation: structuredClone(receipt) };
      receipt.draining = false;
      completed.push(projectId);
      return { status: "confirmed", receipt: structuredClone(receipt) };
    },
  };
  const makeService = (instance = db.localInstance) =>
    createProjectDirectoryRelinkService({
      persistence: db.persistence,
      localInstance: instance,
      goals: createGoalService(),
      flowProjectControl: control,
      closeResources: async () => {
        throw new Error("Flow不能借Code/Design取消回执证明停稳");
      },
    });
  const service = makeService();
  const primary = await createProject("Flow relink");
  const input = async (
    project = primary,
  ): Promise<ProjectDirectoryRelinkRequest> => {
    const snapshot = await service.snapshot(db.actor, project.projectId);
    if (!snapshot.flow) throw new Error("Flow fence missing");
    return {
      expectedWorkDir: snapshot.flow.previousWorkDir,
      nextWorkDir: project.nextRoot,
      expectedTasks: [],
      expectedFlow: {
        generation: snapshot.flow.generation,
        operationId: snapshot.flow.operationId,
      },
    };
  };
  return {
    db,
    primary,
    service,
    input,
    createProject,
    makeService,
    readReceipt,
    quiesced,
    completed,
    unknownQuiesce: () => {
      quiesceUnknown = true;
    },
    unknownComplete: () => {
      completeUnknown = true;
    },
    setGatewayDown(value: boolean) {
      gatewayDown = value;
    },
    setRemoteOutstanding(value: number) {
      remoteOutstanding = value;
      for (const receipt of receipts.values())
        receipt.remoteOutstanding = value;
    },
    useInconsistentCompleteObservation() {
      inconsistentCompleteObservation = true;
    },
    settle: (projectId = primary.projectId) => {
      Object.assign(readReceipt(projectId), {
        localSettled: true,
        quiesceSettled: true,
        activeRunIds: [],
      });
    },
    holdQuiesce: () => {
      let release: () => void = () => {},
        entered: () => void = () => {};
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      held = { promise, entered };
      return { entered: enteredPromise, release };
    },
    coldInstance: () =>
      createLocalInstanceService({
        repository: { ensure: async () => db.instanceId },
        dataDir: db.directory,
      }),
    close: async () => {
      db.localInstance.cancelMaintenance();
      await db.close();
    },
  };
}
describe.skipIf(process.env.KENFUTWORK_LOCAL_ROOT_PG_TEST !== "1")(
  "Flow缺失目录真实PG屏障",
  () => {
    it("存在旧根、额外根或伪造Task fence均不能停止Flow", async () => {
      const f = await flowFixture();
      try {
        const input = await f.input();
        await rename(`${f.primary.oldRoot}-missing`, f.primary.oldRoot);
        const available = await f.service.snapshot(
          f.db.actor,
          f.primary.projectId,
        );
        expect(available.flow?.phase).toBe("available");
        expect(available.workDir).toBe(f.primary.oldRoot);
        expect(f.db.localInstance.isDraining()).toBe(false);
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, input),
        ).rejects.toMatchObject({ statusCode: 400 });
        expect(f.quiesced).toEqual([]);
        await rename(f.primary.oldRoot, `${f.primary.oldRoot}-missing`);
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, {
            ...input,
            expectedTasks: [
              { taskId: randomUUID(), scopeGeneration: 1, branchGeneration: 1 },
            ],
          }),
        ).rejects.toThrow();
        await f.db.persistence
          .forInstance(f.db.instanceId)
          .execute(
            "update public.projects set additional_directories=$2::jsonb where instance_id=:instance and id=$1",
            [
              f.primary.projectId,
              JSON.stringify([
                { path: f.primary.nextRoot, access: "read-only" },
              ]),
            ],
          );
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, input),
        ).rejects.toThrow("Flow项目必须绑定单一主目录");
        expect(f.quiesced).toEqual([]);
        expect(f.db.localInstance.isDraining()).toBe(false);
        expect(f.readReceipt(f.primary.projectId).generation).toBe(1);
      } finally {
        await f.close();
      }
    }, 60000);
    it("网关不可达不阻塞目录状态：健康/缺失如实返回，恢复动作给可读原因，网关回来后代际收敛", async () => {
      const f = await flowFixture();
      try {
        await rename(`${f.primary.oldRoot}-missing`, f.primary.oldRoot);
        f.setGatewayDown(true);
        // 目录健康 + 网关不在：快照必须成功（画布门禁不再被 503 挡死），回执为空。
        const healthy = await f.service.snapshot(
          f.db.actor,
          f.primary.projectId,
        );
        expect(healthy).toMatchObject({
          workDir: f.primary.oldRoot,
          missing: false,
          flow: { phase: "available", receipt: null, generation: 1 },
        });
        // 目录缺失 + 网关不在：恢复入口保留（idle），同样不报错。
        await rename(f.primary.oldRoot, `${f.primary.oldRoot}-missing`);
        const missing = await f.service.snapshot(
          f.db.actor,
          f.primary.projectId,
        );
        expect(missing).toMatchObject({
          missing: true,
          flow: { phase: "idle", receipt: null, generation: 1 },
        });
        // 真正需要网关的恢复动作：明确说网关不在（可读 503），不留半途操作。
        const degradedInput = await f.input();
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, degradedInput),
        ).rejects.toMatchObject({
          statusCode: 503,
          message: "Flow 网关未启动或不可达，请先启动 Flow 网关再恢复目录。",
        });
        expect(f.quiesced).toEqual([]);
        expect(f.db.localInstance.isDraining()).toBe(false);
        const leftover = await f.db.persistence
          .forInstance(f.db.instanceId)
          .queryOne<{ count: string | number }>(
            "select count(*) as count from public.project_directory_relink_operations where instance_id=:instance and project_id=$1",
            [f.primary.projectId],
          );
        expect(Number(leftover?.count ?? 0)).toBe(0);
        // 网关回来（期间项目经历过一次迁移，代际已到 2）：续读自动收敛真实代际。
        f.setGatewayDown(false);
        Object.assign(f.readReceipt(f.primary.projectId), {
          generation: 2,
          localSettled: true,
          quiesceSettled: true,
          activeRunIds: [],
        });
        const converged = await f.service.snapshot(
          f.db.actor,
          f.primary.projectId,
        );
        expect(converged.flow).toMatchObject({
          phase: "idle",
          generation: 2,
          receipt: { generation: 2 },
        });
      } finally {
        await f.close();
      }
    }, 60000);
    it("项目文件读写期间不能更换目录，远端任务未结束时保留新目录等待确认", async () => {
      const f = await flowFixture();
      try {
        const request = await f.input();
        const endAdmission = f.db.localInstance.beginAdmission(
          f.primary.projectId,
        );
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, request),
        ).rejects.toThrow("项目文件正在读写");
        expect(f.quiesced).toEqual([]);
        expect(f.db.localInstance.isDraining(f.primary.projectId)).toBe(false);
        endAdmission();
        f.setRemoteOutstanding(2);
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, request),
        ).rejects.toThrow("远端任务尚未结束");
        expect(f.quiesced).toEqual([f.primary.projectId]);
        expect(f.completed).toEqual([]);
        expect(f.db.localInstance.isDraining(f.primary.projectId)).toBe(true);
        const operation = await f.db.persistence
          .forInstance(f.db.instanceId)
          .queryOne<{
            phase: string;
            gateway_receipt: FlowProjectControlReceipt;
          }>(
            "select phase,gateway_receipt from public.project_directory_relink_operations where instance_id=:instance and project_id=$1",
            [f.primary.projectId],
          );
        expect(operation?.phase).toBe("root_published");
        expect(operation?.gateway_receipt).toMatchObject({
          draining: true,
          localSettled: true,
          quiesceSettled: true,
          remoteOutstanding: 2,
        });
        expect(
          (
            await createProjectRepository(f.db.persistence).findActiveById(
              f.db.instanceId,
              f.primary.projectId,
            )
          )?.work_dir,
        ).toBe(f.primary.nextRoot);
      } finally {
        await f.close();
      }
    }, 60000);
    it("目录恢复期间保留生成回执，只有目标项目不能新增生成任务", async () => {
      const f = await flowFixture();
      const queue = createInProcessQueue();
      try {
        const { actor, persistence, localInstance } = f.db;
        const jobs = createJobService({
          repository: createJobRepository(persistence),
          generationTargets: createGenerationTargets({
            persistence,
            executionScopes: createExecutionScopes({
              repository: createScopeRepository(persistence),
              localInstance,
            }),
          }),
          localInstance,
          queue,
        });
        const { projectId, canvasId, oldRoot } = f.primary;
        const second = await f.createProject("other-flow");
        await rename(`${second.oldRoot}-missing`, second.oldRoot);
        await rename(`${oldRoot}-missing`, oldRoot);
        const input = {
          canvasId,
          requestId: randomUUID(),
          jobType: "image_generation" as const,
          payload: { prompt: "纸鹤" },
        };
        const existing = await jobs.createJob(actor, input);
        await rename(oldRoot, `${oldRoot}-missing`);
        f.unknownQuiesce();
        const request = await f.input();
        await expect(
          f.service.relink(actor, projectId, request),
        ).rejects.toThrow("Flow 项目目录尚未恢复");
        await expect(jobs.createJob(actor, input)).resolves.toMatchObject({
          id: existing.id,
        });
        const next = { ...input, requestId: randomUUID() };
        await expect(jobs.createJob(actor, next)).rejects.toMatchObject({
          statusCode: 409,
          message: "项目目录正在恢复，请完成恢复后再生成。",
        });
        await expect(
          jobs.createJob(actor, { ...next, projectId }),
        ).rejects.toMatchObject({ statusCode: 409 });
        await expect(
          jobs.createJob(actor, { ...next, canvasId: second.canvasId }),
        ).resolves.toMatchObject({ canvas_id: second.canvasId });
        f.settle();
        await f.service.relink(actor, projectId, request);
        await expect(
          jobs.createJob(actor, { ...next, requestId: randomUUID() }),
        ).resolves.toMatchObject({ canvas_id: canvasId });
      } finally {
        await queue.shutdown();
        await f.close();
      }
    }, 60000);
    it("远端任务结束后继续恢复原项目只完成一次", async () => {
      const f = await flowFixture();
      try {
        const request = await f.input();
        f.setRemoteOutstanding(2);
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, request),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(f.completed).toEqual([]);
        f.setRemoteOutstanding(0);
        const result = await f.service.relink(
          f.db.actor,
          f.primary.projectId,
          request,
        );
        expect(result.flow?.phase).toBe("complete");
        expect(f.quiesced).toEqual([f.primary.projectId]);
        expect(f.completed).toEqual([f.primary.projectId]);
      } finally {
        await f.close();
      }
    }, 60000);
    it("完成回执仍有远端任务时不开放当前项目的文件读写", async () => {
      const f = await flowFixture();
      try {
        f.useInconsistentCompleteObservation();
        const request = await f.input();
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, request),
        ).rejects.toThrow("Flow 项目目录尚未恢复");
        expect(f.completed).toEqual([]);
        expect(f.db.localInstance.isDraining(f.primary.projectId)).toBe(true);
        const operation = await f.db.persistence
          .forInstance(f.db.instanceId)
          .queryOne<{
            phase: string;
            gateway_receipt: FlowProjectControlReceipt;
          }>(
            "select phase,gateway_receipt from public.project_directory_relink_operations where instance_id=:instance and project_id=$1",
            [f.primary.projectId],
          );
        expect(operation?.phase).toBe("complete_unknown");
        expect(operation?.gateway_receipt).toMatchObject({
          draining: false,
          remoteOutstanding: 2,
        });
      } finally {
        await f.close();
      }
    }, 60000);

    it("Flow 停止回执未确认时另一个项目仍可新建会话，重启后也可继续", async () => {
      const host = await createCodeUiHttpFixture();
      let cold:
        | Awaited<ReturnType<typeof restartCodeUiHttpFixture>>
        | undefined;
      try {
        const f = await flowFixture({
          ...host.database,
          localInstance: host.app.kernel.get("localInstance"),
        });
        const createSession = (app: typeof host.app) =>
          app.kernel.get("codeUi").createSession(host.actor, {
            clientId: randomUUID(),
            commandId: randomUUID(),
            sessionId: null,
            type: "createSession",
            payload: { workspaceId: f.db.context.scope.projectId },
            issuedAt: Date.now(),
          });
        f.unknownQuiesce();
        const request = await f.input();
        await expect(
          f.service.relink(host.actor, f.primary.projectId, request),
        ).rejects.toThrow("Flow 项目目录尚未恢复");
        await expect(createSession(host.app)).resolves.toMatchObject({
          status: "accepted",
          result: { type: "createSession" },
        });
        cold = await restartCodeUiHttpFixture(host);
        await expect(createSession(cold.app)).resolves.toMatchObject({
          status: "accepted",
          result: { type: "createSession" },
        });
        const relink = cold.app.kernel.get("projectDirectoryRelink");
        await expect(
          relink.snapshot(host.actor, f.primary.projectId),
        ).resolves.toMatchObject({
          workDir: f.primary.oldRoot,
          flow: {
            phase: "quiesce_unknown",
            operationId: request.expectedFlow?.operationId,
          },
        });
        await expect(
          relink.relink(host.actor, f.primary.projectId, {
            ...request,
            nextWorkDir: join(f.db.directory, "other-target"),
          }),
        ).rejects.toMatchObject({ statusCode: 409 });
        const local = cold.app.kernel.get("localInstance");
        expect(local.isDraining(f.primary.projectId)).toBe(true);
        await cold.app.kernel
          .get("projects")
          .archiveProject(host.actor, f.primary.projectId);
        expect(local.isDraining(f.primary.projectId)).toBe(false);
        const reopened = f.coldInstance();
        await f.makeService(reopened).initialize();
        expect(reopened.isDraining(f.primary.projectId)).toBe(false);
      } finally {
        await cold?.close();
        await host.close();
      }
    }, 60000);

    it("停止未确认时保留原目录，同一操作不重复停止或接受另一目标", async () => {
      const f = await flowFixture();
      try {
        f.unknownQuiesce();
        const request = await f.input();
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, request),
        ).rejects.toThrow("Flow 项目目录尚未恢复");
        expect(f.db.localInstance.isDraining(f.primary.projectId)).toBe(true);
        expect(() =>
          f.db.localInstance.beginAdmission(f.primary.projectId),
        ).toThrow("项目目录正在恢复");
        expect(
          (
            await createProjectRepository(f.db.persistence).findActiveById(
              f.db.instanceId,
              f.primary.projectId,
            )
          )?.work_dir,
        ).toBe(f.primary.oldRoot);
        const snapshot = await f.service.snapshot(
          f.db.actor,
          f.primary.projectId,
        );
        expect(snapshot.flow).toMatchObject({
          phase: "quiesce_unknown",
          operationId: request.expectedFlow?.operationId,
          previousWorkDir: f.primary.oldRoot,
          nextWorkDir: f.primary.nextRoot,
          receipt: {
            localSettled: false,
            activeRunIds: [`local-${f.primary.projectId}`],
          },
        });
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, {
            ...request,
            nextWorkDir: join(f.db.directory, "different-target"),
          }),
        ).rejects.toThrow();
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, request),
        ).rejects.toThrow("Flow 项目目录尚未恢复");
        expect(f.quiesced).toEqual([f.primary.projectId]);
        Object.assign(f.readReceipt(f.primary.projectId), {
          localSettled: true,
          quiesceSettled: true,
        });
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, request),
        ).rejects.toThrow("Flow 项目目录尚未恢复");
        expect(f.readReceipt(f.primary.projectId).activeRunIds).toEqual([
          `local-${f.primary.projectId}`,
        ]);
        f.settle();
        const result = await f.service.relink(
          f.db.actor,
          f.primary.projectId,
          request,
        );
        expect(result.flow?.phase).toBe("complete");
        expect(f.quiesced).toEqual([f.primary.projectId]);
        expect(f.completed).toEqual([f.primary.projectId]);
      } finally {
        await f.close();
      }
    }, 60000);
    it("新目录完成回执丢失时重启后只确认原操作", async () => {
      const f = await flowFixture();
      const cold = f.coldInstance();
      try {
        f.unknownComplete();
        const request = await f.input();
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, request),
        ).rejects.toThrow("Flow 项目目录尚未恢复");
        expect(
          (
            await createProjectRepository(f.db.persistence).findActiveById(
              f.db.instanceId,
              f.primary.projectId,
            )
          )?.work_dir,
        ).toBe(f.primary.nextRoot);
        const reopened = f.makeService(cold);
        expect(cold.isDraining()).toBe(false);
        await reopened.initialize();
        expect(cold.isDraining(f.primary.projectId)).toBe(true);
        expect(() => cold.beginAdmission(f.primary.projectId)).toThrow();
        const snapshot = await reopened.snapshot(
          f.db.actor,
          f.primary.projectId,
        );
        expect(snapshot).toMatchObject({
          workDir: f.primary.nextRoot,
          flow: {
            phase: "complete_unknown",
            previousWorkDir: f.primary.oldRoot,
            nextWorkDir: f.primary.nextRoot,
            operationId: request.expectedFlow?.operationId,
          },
        });
        const result = await reopened.relink(
          f.db.actor,
          f.primary.projectId,
          request,
        );
        expect(result.flow?.phase).toBe("complete");
        expect(cold.isDraining(f.primary.projectId)).toBe(false);
        expect(f.quiesced).toEqual([f.primary.projectId]);
        expect(f.completed).toEqual([f.primary.projectId]);
      } finally {
        cold.cancelMaintenance();
        await f.close();
      }
    }, 60000);
    it("未确认的 Flow 项目不影响另一个项目继续恢复目录", async () => {
      const f = await flowFixture();
      try {
        const second = await f.createProject("second-flow"),
          secondRequest = await f.input(second);
        f.unknownQuiesce();
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, await f.input()),
        ).rejects.toThrow("Flow 项目目录尚未恢复");
        expect(f.quiesced).toEqual([f.primary.projectId]);
        expect(f.readReceipt(second.projectId)).toMatchObject({
          generation: 1,
          draining: false,
          activeRunIds: [`local-${second.projectId}`],
        });
        await expect(
          f.service.relink(f.db.actor, second.projectId, secondRequest),
        ).rejects.toThrow("Flow 项目目录尚未恢复");
        f.settle(second.projectId);
        await expect(
          f.service.relink(f.db.actor, second.projectId, secondRequest),
        ).resolves.toMatchObject({ workDir: second.nextRoot });
        expect(f.quiesced).toEqual([f.primary.projectId, second.projectId]);
        expect(f.completed).toEqual([second.projectId]);
        expect(f.db.localInstance.isDraining(second.projectId)).toBe(false);
        expect(f.db.localInstance.isDraining(f.primary.projectId)).toBe(true);
      } finally {
        await f.close();
      }
    }, 60000);
    it("同项目并发恢复只停止一次，实例迁移仍等待读写与目录恢复", async () => {
      const f = await flowFixture();
      try {
        const second = await f.createProject("concurrent-flow");
        const request = await f.input();
        const instance = f.db.localInstance;
        f.unknownQuiesce();
        const held = f.holdQuiesce();
        const first = f.service
          .relink(f.db.actor, f.primary.projectId, request)
          .then(
            () => null,
            (error: unknown) => error,
          );
        await held.entered;
        await expect(
          f.service.relink(f.db.actor, f.primary.projectId, request),
        ).rejects.toThrow();
        expect(f.quiesced).toEqual([f.primary.projectId]);
        expect(instance.isDraining(f.primary.projectId)).toBe(true);
        const release = instance.beginAdmission(second.projectId);
        expect(instance.activeAdmissionCount()).toBe(2);
        expect(instance.activeAdmissionCount(second.projectId)).toBe(1);
        release();
        await instance.beginMaintenance(async () => {
          expect(instance.activeAdmissionCount()).toBe(1);
        });
        expect(() => instance.beginAdmission(second.projectId)).toThrow(
          "数据目录迁移",
        );
        await expect(
          f.service.relink(f.db.actor, second.projectId, await f.input(second)),
        ).rejects.toThrow("数据目录迁移");
        held.release();
        expect(await first).toBeInstanceOf(Error);
        expect(instance.activeAdmissionCount()).toBe(0);
        instance.cancelMaintenance();
        expect(f.readReceipt(second.projectId).activeRunIds).toEqual([
          `local-${second.projectId}`,
        ]);
        expect(instance.isDraining(f.primary.projectId)).toBe(true);
        expect(instance.isDraining(second.projectId)).toBe(false);
      } finally {
        await f.close();
      }
    }, 60000);
  },
);
