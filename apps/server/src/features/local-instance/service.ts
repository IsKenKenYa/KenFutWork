import { resolve } from "node:path";

import type { InstanceContext } from "@kenfutwork/shared";
import type {
  LocalActor,
  LocalInstanceRepository,
  LocalInstanceService,
} from "./types.js";

export class LocalInstanceError extends Error {
  readonly code = "instance_forbidden";
  readonly statusCode = 403;
  readonly exposeToClient = true;

  constructor() {
    super("调用上下文不属于当前本地实例。");
  }
}

export class LocalInstanceMaintenanceError extends Error {
  readonly code = "instance_draining";
  readonly statusCode = 503;
  readonly exposeToClient = true;
  constructor(projectId?: string) {
    super(
      projectId
        ? "项目目录正在恢复，请完成恢复后再打开文件。"
        : "本地实例正在准备数据目录迁移，暂不接收新任务。",
    );
  }
}

export function createLocalInstanceService(options: {
  repository: LocalInstanceRepository;
  dataDir: string;
  /** 启动时把已复制的应用路径绑定到可信native数据根，完成前不暴露上下文。 */
  bindRoot?: (instanceId: string, dataDir: string) => Promise<string>;
}): LocalInstanceService {
  let pending: Promise<InstanceContext> | undefined;
  const admissions = new Map<string | undefined, number>();
  const maintenance = new Map<string | undefined, Promise<void>>();
  const dataDir = resolve(options.dataDir);

  function getContext(): Promise<InstanceContext> {
    pending ??= options.repository
      .ensure()
      .then(async (instanceId) =>
        Object.freeze({
          instanceId,
          dataDir: options.bindRoot
            ? await options.bindRoot(instanceId, dataDir)
            : dataDir,
        }),
      )
      .catch((error: unknown) => {
        pending = undefined;
        throw error;
      });
    return pending;
  }

  return {
    getContext,
    isDraining: (projectId) =>
      maintenance.has(undefined) || maintenance.has(projectId),
    activeAdmissionCount(projectId) {
      if (projectId !== undefined) return admissions.get(projectId) ?? 0;
      let total = 0;
      for (const count of admissions.values()) total += count;
      return total;
    },
    beginAdmission(projectId) {
      this.assertReady(projectId);
      admissions.set(projectId, (admissions.get(projectId) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const count = admissions.get(projectId);
        if (count && count > 1) admissions.set(projectId, count - 1);
        else admissions.delete(projectId);
      };
    },
    assertReady(projectId) {
      if (maintenance.has(undefined)) throw new LocalInstanceMaintenanceError();
      if (maintenance.has(projectId))
        throw new LocalInstanceMaintenanceError(projectId);
    },
    beginMaintenance(waitUntilIdle, projectId) {
      const current = maintenance.get(projectId);
      if (current) return current;
      if (projectId !== undefined) this.assertReady();
      const operation = Promise.resolve()
        .then(waitUntilIdle)
        .catch((error: unknown) => {
          if (maintenance.get(projectId) === operation)
            maintenance.delete(projectId);
          throw error;
        });
      maintenance.set(projectId, operation);
      return operation;
    },
    cancelMaintenance(projectId) {
      maintenance.delete(projectId);
    },
    async resolve(actor) {
      const context = await getContext();
      if (actor.instanceId !== context.instanceId) {
        throw new LocalInstanceError();
      }
      return context;
    },
    async serviceActor(): Promise<LocalActor> {
      const { instanceId } = await getContext();
      return Object.freeze({ instanceId, accessClientId: null });
    },
  };
}
