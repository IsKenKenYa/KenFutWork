import { createHash, randomUUID } from "node:crypto";
import {
  type InstalledMediaDriver,
  type MediaDriverConnection,
  type MediaDriverConnectionSave,
  type MediaDriverEnabledRequest,
  type MediaDriverInstallRequest,
  type MediaDriverInstallResponse,
  type MediaDriverJobFrozen,
  type MediaDriverParameterValue,
  type MediaDriverRemoveResponse,
  type MediaDriverRevisionRequest,
  type MediaDriverTestRequest,
  type MediaDriverTestResponse,
  type MediaDriverUpdateRequest,
  type MediaDriverVersion,
  mediaDriverQueryResultSchema,
  mediaDriverSubmitResultSchema,
  mediaDriverVersionSchema,
} from "@kenfutwork/shared";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import type { ModelProviderService } from "../model-providers/model-provider-service.js";
import type { SettingsService } from "../settings/settings-service.js";
import {
  createMediaDriverArtifacts,
  type MediaDriverArtifact,
} from "./artifacts.js";
import { describeMediaDriverChanges } from "./changes.js";
import { createMediaDriverConnections } from "./connections.js";
import type { MediaDriverExecutionContext } from "./driver-adapter.js";
import { MediaDriverRegistryError } from "./errors.js";
import { MediaDriverFileError, previewMediaDriverSource } from "./preview.js";
import type { MediaDriverRepository } from "./repository.js";
import { executeMediaDriverMethod } from "./runner.js";

export type MediaDriverFile = Awaited<
  ReturnType<typeof previewMediaDriverSource>
>;

export interface MediaDriverService {
  connection(
    actor: LocalActor,
    driverId: string,
    providerId: string,
  ): Promise<{ connection: MediaDriverConnection | null }>;
  saveConnection(
    actor: LocalActor,
    driverId: string,
    providerId: string,
    input: MediaDriverConnectionSave,
  ): Promise<{ connection: MediaDriverConnection; replayed: boolean }>;
  connectionCredentials(
    actor: LocalActor,
    driverId: string,
    providerId: string,
  ): Promise<{ secrets: { [key: string]: string } }>;
  preview(actor: LocalActor, source: string): Promise<MediaDriverFile>;
  maxSourceBytes(actor: LocalActor): Promise<number>;
  testRun(
    actor: LocalActor,
    driverId: string,
    input: MediaDriverTestRequest,
  ): Promise<MediaDriverTestResponse>;
  install(
    actor: LocalActor,
    input: MediaDriverInstallRequest,
  ): Promise<MediaDriverInstallResponse>;
  update(
    actor: LocalActor,
    driverId: string,
    input: MediaDriverUpdateRequest,
  ): Promise<MediaDriverInstallResponse>;
  setEnabled(
    actor: LocalActor,
    driverId: string,
    input: MediaDriverEnabledRequest,
  ): Promise<MediaDriverInstallResponse>;
  remove(
    actor: LocalActor,
    driverId: string,
    input: MediaDriverRevisionRequest,
  ): Promise<MediaDriverRemoveResponse>;
  versions(
    actor: LocalActor,
    driverId: string,
  ): Promise<{ versions: MediaDriverVersion[] }>;
  source(
    actor: LocalActor,
    driverId: string,
    versionId: string,
  ): Promise<{ source: string; sourceDigest: string }>;
  listEnabled(actor: LocalActor): Promise<InstalledMediaDriver[]>;
  listInstalled(actor: LocalActor): Promise<InstalledMediaDriver[]>;
  prepareJobSubmission(
    actor: LocalActor,
    input: {
      driverId: string;
      modelId: string;
      capability: "image" | "video";
      providerInstanceId?: string;
      parameters?: Record<string, MediaDriverParameterValue>;
    },
  ): Promise<{
    frozen: MediaDriverJobFrozen;
    driver: InstalledMediaDriver;
    model: MediaDriverVersion["manifest"]["models"][number];
  }>;
  resolveFrozenExecution(input: {
    instanceId?: string;
    frozen: MediaDriverJobFrozen;
    modelId: string;
  }): Promise<MediaDriverExecutionContext>;
  recover(): Promise<void>;
}

export function createMediaDriverService(deps: {
  localInstance: LocalInstanceService;
  settings: SettingsService;
  repository: MediaDriverRepository;
  modelProviders?: Pick<ModelProviderService, "resolveCredentialsById">;
}): MediaDriverService {
  const connections = createMediaDriverConnections(
    deps.repository,
    deps.modelProviders,
  );
  const maxSourceBytes = async (actor: LocalActor) => {
    const { instanceId } = await deps.localInstance.resolve(actor);
    const settings = await deps.settings.getInstanceSettings(actor, instanceId);
    return settings.mediaDriverMaxSourceBytes;
  };
  const preview = async (actor: LocalActor, source: string) => {
    const { instanceId } = await deps.localInstance.resolve(actor);
    const maxBytes = await maxSourceBytes(actor);
    const file = await previewMediaDriverSource(source, {
      maxBytes,
    });
    const installation = await deps.repository.installation(
      instanceId,
      file.manifest.id,
    );
    const previous =
      installation.state === "installed"
        ? (await deps.repository.versions(instanceId, file.manifest.id))[0]
        : undefined;
    return {
      ...file,
      installation,
      ...(previous
        ? {
            changes: describeMediaDriverChanges(
              previous.manifest,
              file.manifest,
            ),
          }
        : {}),
    };
  };

  const requireInstalled = async (actor: LocalActor, driverId: string) => {
    const context = await deps.localInstance.resolve(actor);
    const current = await deps.repository.installation(
      context.instanceId,
      driverId,
    );
    if (current.state !== "installed")
      throw new MediaDriverRegistryError(
        current.state === "removed"
          ? "media_driver_removed"
          : "media_driver_not_found",
        "供应商文件未安装，请重新打开模型设置",
        current.state === "removed" ? 410 : 404,
      );
    return context;
  };

  async function saveVersion(
    actor: LocalActor,
    input: MediaDriverInstallRequest | MediaDriverUpdateRequest,
    driverId?: string,
  ) {
    const release = deps.localInstance.beginAdmission();
    try {
      const context = await deps.localInstance.resolve(actor);
      const file = await preview(actor, input.source);
      if (driverId !== undefined && file.manifest.id !== driverId)
        throw new MediaDriverRegistryError(
          "media_driver_preview_stale",
          "供应商标识不一致，请选择对应文件",
          409,
        );
      const origins = confirmPreview(file, input);
      const version = mediaDriverVersionSchema.parse({
        id: randomUUID(),
        installationId: input.installationId,
        generation:
          input.expectedRevision === 0
            ? input.expectedGeneration + 1
            : input.expectedGeneration,
        revision: input.expectedRevision + 1,
        sourceDigest: file.sourceDigest,
        compiledDigest: file.compiledDigest,
        sourceBytes: file.sourceBytes,
        manifest: file.manifest,
        methods: file.methods,
        approvedOrigins: origins,
        createdAt: new Date().toISOString(),
      });
      const artifacts = createMediaDriverArtifacts(context.dataDir);
      const artifact = {
        format: 1 as const,
        driverId: file.manifest.id,
        versionId: version.id,
      };
      const fingerprint = createHash("sha256")
        .update(
          JSON.stringify({
            sourceDigest: file.sourceDigest,
            compiledDigest: file.compiledDigest,
            origins,
          }),
        )
        .digest("hex");
      let prepared = false;
      // 提交回包丢失时仍可能已保存版本；恢复在同一驱动锁内核对后清理文件。
      const persist =
        input.expectedRevision === 0
          ? deps.repository.install
          : deps.repository.update;
      const result = await persist(
        {
          instanceId: context.instanceId,
          installationId: input.installationId,
          driverId: file.manifest.id,
          expectedGeneration: input.expectedGeneration,
          expectedRevision: input.expectedRevision,
          fingerprint,
          version,
        },
        async (signal) => {
          prepared = true;
          await artifacts.prepare(
            artifact,
            { source: input.source, compiledCode: file.compiledCode },
            signal,
          );
        },
      );
      if (prepared)
        await reconcileArtifact(context.instanceId, artifacts, artifact);
      return result;
    } finally {
      release();
    }
  }

  async function reconcileArtifact(
    instanceId: string,
    artifacts: ReturnType<typeof createMediaDriverArtifacts>,
    artifact: MediaDriverArtifact,
  ) {
    await deps.repository.recoverArtifact(
      instanceId,
      artifact.driverId,
      artifact.versionId,
      async (referenced) => {
        if (referenced) await artifacts.finish(artifact);
        else await artifacts.discard(artifact);
      },
    );
  }

  async function recover() {
    const context = await deps.localInstance.getContext();
    await connections.recover(context.instanceId, context.dataDir);
    const artifacts = createMediaDriverArtifacts(context.dataDir);
    for (const artifact of await artifacts.pending()) {
      await reconcileArtifact(context.instanceId, artifacts, artifact);
    }
  }

  return {
    async connection(actor, driverId, providerId) {
      const context = await deps.localInstance.resolve(actor);
      return connections.read(context.instanceId, driverId, providerId);
    },
    async saveConnection(actor, driverId, providerId, input) {
      const release = deps.localInstance.beginAdmission();
      try {
        const context = await deps.localInstance.resolve(actor);
        return await connections.save(
          context.instanceId,
          context.dataDir,
          driverId,
          providerId,
          input,
        );
      } finally {
        release();
      }
    },
    async connectionCredentials(actor, driverId, providerId) {
      const context = await deps.localInstance.resolve(actor);
      return connections.credentials(
        context.instanceId,
        context.dataDir,
        driverId,
        providerId,
      );
    },
    maxSourceBytes,
    preview,
    install: (actor, input) => saveVersion(actor, input),
    update: (actor, driverId, input) => saveVersion(actor, input, driverId),
    async setEnabled(actor, driverId, input) {
      const release = deps.localInstance.beginAdmission();
      try {
        const context = await deps.localInstance.resolve(actor);
        return await deps.repository.setEnabled({
          ...input,
          instanceId: context.instanceId,
          driverId,
          fingerprint: createHash("sha256")
            .update(JSON.stringify({ enabled: input.enabled }))
            .digest("hex"),
        });
      } finally {
        release();
      }
    },
    async remove(actor, driverId, input) {
      const release = deps.localInstance.beginAdmission();
      try {
        const context = await deps.localInstance.resolve(actor);
        const artifacts = createMediaDriverArtifacts(context.dataDir);
        const result = await deps.repository.remove(
          { ...input, instanceId: context.instanceId, driverId },
          async (versions, signal) => {
            for (const version of versions) {
              await artifacts.plan(
                { format: 1, driverId, versionId: version.id },
                signal,
              );
            }
          },
        );
        await recover();
        return result;
      } finally {
        release();
      }
    },
    async versions(actor, driverId) {
      const context = await requireInstalled(actor, driverId);
      return {
        versions: await deps.repository.versions(context.instanceId, driverId),
      };
    },
    async source(actor, driverId, versionId) {
      const context = await requireInstalled(actor, driverId);
      const version = await deps.repository.version(
        context.instanceId,
        driverId,
        versionId,
      );
      if (!version)
        throw new MediaDriverRegistryError(
          "media_driver_not_found",
          "供应商版本不存在，请刷新列表",
          404,
        );
      return {
        source: await createMediaDriverArtifacts(context.dataDir).readSource(
          driverId,
          version,
        ),
        sourceDigest: version.sourceDigest,
      };
    },
    async listEnabled(actor) {
      const context = await deps.localInstance.resolve(actor);
      return deps.repository.listInstalled(context.instanceId, {
        enabledOnly: true,
      });
    },
    async listInstalled(actor) {
      const context = await deps.localInstance.resolve(actor);
      return deps.repository.listInstalled(context.instanceId);
    },
    async prepareJobSubmission(actor, input) {
      const context = await deps.localInstance.resolve(actor);
      const installed = await deps.repository.findInstalled(
        context.instanceId,
        input.driverId,
      );
      if (!installed) {
        throw new MediaDriverRegistryError(
          "media_driver_not_found",
          `媒体驱动 ${input.driverId} 未安装或已卸载。`,
          404,
        );
      }
      if (!installed.enabled) {
        throw new MediaDriverRegistryError(
          "media_driver_conflict",
          `媒体驱动 ${input.driverId} 已停用，请先启用后再发起生成。`,
          409,
        );
      }
      const model = installed.currentVersion.manifest.models.find(
        (m) => m.id === input.modelId && m.capability === input.capability,
      );
      if (!model) {
        throw new MediaDriverFileError(
          `媒体驱动 ${input.driverId} 未声明兼容模型 ${input.modelId}。`,
        );
      }
      const parameters = normalizeDriverParameters(
        model.parameters,
        input.parameters ?? {},
      );
      const resolvedConnection = installed.currentVersion.manifest
        .connectionFields.length
        ? await connections.readForExecution(
            context.instanceId,
            context.dataDir,
            input.driverId,
            {
              ...(input.providerInstanceId
                ? { providerId: input.providerInstanceId }
                : {}),
              version: installed.currentVersion,
            },
          )
        : null;
      if (
        installed.currentVersion.manifest.connectionFields.some(
          (f) => f.required,
        ) &&
        !resolvedConnection
      ) {
        throw new MediaDriverRegistryError(
          "media_driver_permissions",
          `媒体驱动 ${input.driverId} 尚未配置必需的连接凭据，请在模型设置中完成连接配置。`,
          400,
        );
      }
      const frozen: MediaDriverJobFrozen = {
        installationId: installed.installationId,
        driverId: installed.id,
        driverVersionId: installed.currentVersion.id,
        compiledDigest: installed.currentVersion.compiledDigest,
        ...(resolvedConnection
          ? {
              providerId: resolvedConnection.connection.providerId,
              connectionId: resolvedConnection.connection.id,
              connectionRevision: resolvedConnection.connection.revision,
            }
          : input.providerInstanceId
            ? { providerId: input.providerInstanceId }
            : {}),
        parameters,
      };
      return { frozen, driver: installed, model };
    },
    async resolveFrozenExecution(input) {
      const context = await deps.localInstance.getContext();
      const instanceId = input.instanceId ?? context.instanceId;
      const version = await deps.repository.version(
        instanceId,
        input.frozen.driverId,
        input.frozen.driverVersionId,
      );
      if (!version) {
        throw new MediaDriverRegistryError(
          "media_driver_not_found",
          `媒体驱动 ${input.frozen.driverId} 冻结版本 ${input.frozen.driverVersionId} 已不可用。`,
          404,
        );
      }
      if (version.compiledDigest !== input.frozen.compiledDigest) {
        throw new MediaDriverRegistryError(
          "media_driver_storage_error",
          "媒体驱动编译摘要与任务冻结记录不匹配，拒绝执行。",
          503,
        );
      }
      const compiledCode = await createMediaDriverArtifacts(
        context.dataDir,
      ).readCompiled(input.frozen.driverId, version);
      const resolvedConnection = input.frozen.connectionId
        ? await connections.readForExecution(
            instanceId,
            context.dataDir,
            input.frozen.driverId,
            {
              connectionId: input.frozen.connectionId,
              version,
            },
          )
        : null;
      if (input.frozen.connectionId && !resolvedConnection) {
        throw new MediaDriverRegistryError(
          "media_driver_not_found",
          "任务绑定的媒体驱动连接记录缺失，无法执行。",
          404,
        );
      }
      const actor = await deps.localInstance.serviceActor();
      const governanceSettings =
        actor.instanceId === instanceId
          ? await deps.settings.getInstanceSettings(actor, instanceId)
          : undefined;
      const values = resolvedConnection?.connection.values ?? {};
      const secrets = resolvedConnection?.secrets ?? {};
      const credentialOrigins =
        resolvedConnection?.connection.credentialOrigins ?? [];
      return {
        driverId: input.frozen.driverId,
        installationId: input.frozen.installationId,
        version,
        compiledCode,
        connectionValues: values,
        connectionSecrets: secrets,
        credentialOrigins,
        frozenParameters: input.frozen.parameters ?? {},
        modelId: input.modelId,
        ...(governanceSettings
          ? {
              governance: {
                timeoutMs: governanceSettings.mediaDriverExecutionTimeoutMs,
                requestTimeoutMs:
                  governanceSettings.mediaDriverRequestTimeoutMs,
                maxRequests: governanceSettings.mediaDriverMaxRequests,
                maxResponseBytes:
                  governanceSettings.mediaDriverMaxResponseBytes,
              },
            }
          : {}),
      };
    },
    async testRun(actor, driverId, input) {
      const started = Date.now();
      const context = await deps.localInstance.resolve(actor);
      const installed = await deps.repository.findInstalled(
        context.instanceId,
        driverId,
      );
      if (!installed) {
        throw new MediaDriverRegistryError(
          "media_driver_not_found",
          `媒体驱动 ${driverId} 未安装或已卸载。`,
          404,
        );
      }
      if (!installed.enabled) {
        throw new MediaDriverRegistryError(
          "media_driver_conflict",
          `媒体驱动 ${driverId} 已停用，请先启用后再试跑。`,
          409,
        );
      }
      const model = installed.currentVersion.manifest.models.find(
        (m) => m.id === input.modelId,
      );
      if (!model) {
        throw new MediaDriverFileError(
          `媒体驱动 ${driverId} 未声明模型 ${input.modelId}。`,
        );
      }
      const parameters = normalizeDriverParameters(
        model.parameters,
        input.parameters ?? {},
      );
      const { connectionFields } = installed.currentVersion.manifest;
      // 试跑只使用明确选定的连接，驱动升级后可能已经不需要旧凭据。
      const resolvedConnection =
        input.providerId && connectionFields.length > 0
          ? await connections.readForExecution(
              context.instanceId,
              context.dataDir,
              driverId,
              {
                providerId: input.providerId,
                version: installed.currentVersion,
              },
            )
          : null;
      if (
        connectionFields.some((field) => field.required) &&
        !resolvedConnection
      ) {
        throw new MediaDriverRegistryError(
          "media_driver_permissions",
          `媒体驱动 ${driverId} 尚未配置必需的连接凭据，请先点击「连接绑定」填写。`,
          400,
        );
      }
      const compiledCode = await createMediaDriverArtifacts(
        context.dataDir,
      ).readCompiled(driverId, installed.currentVersion);
      const settings = await deps.settings.getInstanceSettings(
        actor,
        context.instanceId,
      );
      const sharedExec = {
        compiledCode,
        compiledDigest: installed.currentVersion.compiledDigest,
        approvedOrigins: installed.currentVersion.approvedOrigins,
        connectionValues: resolvedConnection?.connection.values ?? {},
        connectionSecrets: resolvedConnection?.secrets ?? {},
        credentialOrigins:
          resolvedConnection?.connection.credentialOrigins ?? [],
        timeoutMs: settings.mediaDriverExecutionTimeoutMs,
        requestTimeoutMs: settings.mediaDriverRequestTimeoutMs,
        maxRequests: settings.mediaDriverMaxRequests,
        maxResponseBytes: settings.mediaDriverMaxResponseBytes,
      };
      if (input.handle !== undefined) {
        if (!installed.currentVersion.methods.includes("query")) {
          throw new MediaDriverFileError(
            `媒体驱动 ${driverId} 未导出 query 方法，无法轮询异步任务。`,
          );
        }
        const raw = await executeMediaDriverMethod({
          ...sharedExec,
          method: "query",
          arg: input.handle,
        });
        const parsed = mediaDriverQueryResultSchema.parse(raw);
        const elapsedMs = Math.max(0, Date.now() - started);
        if (parsed.state === "pending") {
          return { state: "pending", handle: input.handle, elapsedMs };
        }
        if (parsed.state === "failed") {
          return { state: "failed", error: parsed.error, elapsedMs };
        }
        return { state: "succeeded", outputs: parsed.outputs, elapsedMs };
      }
      const raw = await executeMediaDriverMethod({
        ...sharedExec,
        method: "submit",
        arg: {
          capability: model.capability,
          model: model.id,
          prompt: input.prompt ?? "",
          count: 1,
          parameters,
          materials: [],
        },
      });
      const parsed = mediaDriverSubmitResultSchema.parse(raw);
      const elapsedMs = Math.max(0, Date.now() - started);
      if (parsed.state === "pending") {
        return { state: "pending", handle: parsed.handle, elapsedMs };
      }
      if (parsed.state === "failed") {
        return { state: "failed", error: parsed.error, elapsedMs };
      }
      return { state: "succeeded", outputs: parsed.outputs, elapsedMs };
    },
    recover,
  };
}

function normalizeDriverParameters(
  declared: MediaDriverVersion["manifest"]["models"][number]["parameters"],
  provided: Record<string, MediaDriverParameterValue>,
): Record<string, MediaDriverParameterValue> {
  const byKey = new Map(declared.map((field) => [field.key, field]));
  for (const key of Object.keys(provided)) {
    if (!byKey.has(key)) {
      throw new MediaDriverFileError(`不支持的媒体驱动参数：${key}`);
    }
  }
  const result: Record<string, MediaDriverParameterValue> = {};
  for (const field of declared) {
    const raw = Object.hasOwn(provided, field.key)
      ? provided[field.key]
      : field.default;
    if (raw === undefined) {
      if (field.required) {
        throw new MediaDriverFileError(`缺少必需的媒体驱动参数：${field.key}`);
      }
      continue;
    }
    if (
      (field.type === "string" && typeof raw !== "string") ||
      (field.type === "boolean" && typeof raw !== "boolean") ||
      (field.type === "number" &&
        (typeof raw !== "number" ||
          (field.min !== undefined && raw < field.min) ||
          (field.max !== undefined && raw > field.max))) ||
      (field.type === "string-list" && !Array.isArray(raw)) ||
      (field.type === "select" &&
        (typeof raw !== "string" ||
          !field.options?.some((opt) => opt.value === raw)))
    ) {
      throw new MediaDriverFileError(
        `媒体驱动参数 ${field.key} 不符合模型声明。`,
      );
    }
    result[field.key] = raw;
  }
  return result;
}
function confirmPreview(
  file: MediaDriverFile,
  input: MediaDriverInstallRequest | MediaDriverUpdateRequest,
) {
  if (
    file.sourceDigest !== input.sourceDigest ||
    file.compiledDigest !== input.compiledDigest
  )
    throw new MediaDriverRegistryError(
      "media_driver_preview_stale",
      "文件已改变，请重新预览后添加",
      409,
    );
  const origins = [
    ...new Set(input.approvedOrigins.map((origin) => new URL(origin).origin)),
  ].sort();
  const declared = [
    ...new Set(file.manifest.origins.map((origin) => new URL(origin).origin)),
  ].sort();
  if (JSON.stringify(origins) !== JSON.stringify(declared))
    throw new MediaDriverRegistryError(
      "media_driver_permissions",
      "请确认文件声明的全部访问地址",
      400,
    );
  return origins;
}
