import type { InstanceContext } from "@kenfutwork/shared";

export type { InstanceContext } from "@kenfutwork/shared";

/** 稳定实例归属与接入客户端分开；后台服务没有接入客户端。 */
export type LocalActor = Readonly<{
  instanceId: string;
  accessClientId: string | null;
}>;

export interface LocalInstanceRepository {
  ensure(): Promise<string>;
}

export interface LocalInstanceService {
  getContext(): Promise<InstanceContext>;
  resolve(actor: LocalActor): Promise<InstanceContext>;
  serviceActor(): Promise<LocalActor>;
  isDraining(projectId?: string): boolean;
  assertReady(projectId?: string): void;
  /** 同步认领新工作准入；必须在它持久化或交给运行表后释放。 */
  beginAdmission(projectId?: string): () => void;
  activeAdmissionCount(projectId?: string): number;
  /** 目录恢复只影响指定项目。数据目录迁移覆盖整个实例。 */
  beginMaintenance(
    waitUntilIdle: () => Promise<void>,
    projectId?: string,
  ): Promise<void>;
  cancelMaintenance(projectId?: string): void;
}
