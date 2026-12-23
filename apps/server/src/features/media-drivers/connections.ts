import { createHash, randomUUID } from "node:crypto";
import {
  type MediaDriverConnectionSave,
  type MediaDriverManifest,
  type MediaDriverVersion,
  resolveReusableProviderOrigin,
} from "@kenfutwork/shared";
import {
  type ModelProviderService,
  ModelProviderServiceError,
} from "../model-providers/model-provider-service.js";
import { createMediaDriverConnectionFiles } from "./connection-files.js";
import {
  connectionFromRow,
  createMediaDriverConnectionRepository,
  PROVIDER_API_KEY_FIELD,
} from "./connection-repository.js";
import { MediaDriverRegistryError } from "./errors.js";
import type { MediaDriverRepository } from "./repository.js";

function failPermissions(message: string, statusCode = 400): never {
  throw new MediaDriverRegistryError(
    "media_driver_permissions",
    message,
    statusCode,
  );
}

function own<T>(values: { [key: string]: T }, key: string): T | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

function fields(
  manifest: MediaDriverManifest,
  input: MediaDriverConnectionSave,
  previous: {
    values: { [key: string]: string };
    secrets: { [key: string]: string };
    useProviderKey: boolean;
  },
) {
  const declared = new Map(
    manifest.connectionFields.map((field) => [field.key, field]),
  );
  for (const key of Object.keys(input.values)) {
    const field = declared.get(key);
    if (!field || field.secret) failPermissions(`连接普通字段无效：${key}`);
  }
  for (const key of Object.keys(input.secrets)) {
    if (!declared.get(key)?.secret) failPermissions(`连接秘密字段无效：${key}`);
  }
  const hasApiKeySecret = declared.get(PROVIDER_API_KEY_FIELD)?.secret === true;
  const submittedApiKey = own(input.secrets, PROVIDER_API_KEY_FIELD);
  let useProviderKey: boolean;
  if (input.useProviderKey === true) {
    if (!hasApiKeySecret) {
      failPermissions("当前驱动未声明 apiKey 秘密字段，不能使用供应商 Key");
    }
    if (submittedApiKey !== undefined && submittedApiKey !== null) {
      failPermissions("使用供应商 Key 时不能同时提交独立 API Key");
    }
    useProviderKey = true;
  } else if (input.useProviderKey === false || submittedApiKey !== undefined) {
    useProviderKey = false;
  } else {
    useProviderKey = hasApiKeySecret && previous.useProviderKey;
  }

  const values: { [key: string]: string } = {};
  const secrets: { [key: string]: string } = {};
  const missingLabels: string[] = [];
  for (const field of manifest.connectionFields) {
    if (
      field.secret &&
      field.key === PROVIDER_API_KEY_FIELD &&
      useProviderKey
    ) {
      continue;
    }
    const submitted = own(input.secrets, field.key);
    const value = field.secret
      ? submitted === undefined
        ? own(previous.secrets, field.key)
        : submitted
      : (own(input.values, field.key) ??
        own(previous.values, field.key) ??
        field.default);
    if (field.required && !value?.trim()) {
      missingLabels.push(field.label);
      continue;
    }
    if (value !== undefined && value !== null) {
      (field.secret ? secrets : values)[field.key] = value;
    }
  }
  if (missingLabels.length > 0) {
    failPermissions(`缺少必填连接字段：${missingLabels.join("、")}`);
  }
  return { values, secrets, useProviderKey };
}

const ordered = (value: { [key: string]: unknown }) =>
  Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]),
  );

export function createMediaDriverConnections(
  repository: MediaDriverRepository,
  modelProviders?: Pick<ModelProviderService, "resolveCredentialsById">,
) {
  const stored = createMediaDriverConnectionRepository(repository);

  async function resolveProviderApiKey(
    providerId: string,
    credentialOrigins: readonly string[],
    approvedOrigins: readonly string[],
  ): Promise<string> {
    if (!modelProviders) {
      failPermissions("当前服务未启用供应商 Key 解析，请自行填写 API Key");
    }
    let resolved: Awaited<
      ReturnType<ModelProviderService["resolveCredentialsById"]>
    >;
    try {
      resolved = await modelProviders.resolveCredentialsById(providerId);
    } catch (error) {
      if (error instanceof ModelProviderServiceError) {
        if (error.code === "instance_not_found") {
          throw new MediaDriverRegistryError(
            "media_driver_not_found",
            error.message,
            404,
          );
        }
        failPermissions(error.message, error.statusCode);
      }
      throw error;
    }
    const providerOrigin = resolveReusableProviderOrigin({
      approvedOrigins,
      baseUrl: resolved.baseUrl,
    });
    if (!providerOrigin) {
      failPermissions(
        "供应商地址未配置或不在驱动已批准域名内，拒绝跨来源使用 Key",
      );
    }
    if (
      credentialOrigins.length !== 1 ||
      credentialOrigins[0] !== providerOrigin
    ) {
      failPermissions(
        `使用供应商 Key 仅限授权域名 ${providerOrigin}，请仅勾选该域名`,
      );
    }
    return resolved.apiKey;
  }

  return {
    save(
      instanceId: string,
      dataDir: string,
      driverId: string,
      providerId: string,
      input: MediaDriverConnectionSave,
    ) {
      const files = createMediaDriverConnectionFiles(dataDir);
      const origins = [
        ...new Set(
          input.credentialOrigins.map((value) => new URL(value).origin),
        ),
      ].sort();
      const fingerprint = createHash("sha256")
        .update(
          JSON.stringify({
            expectedGeneration: input.expectedGeneration,
            expectedRevision: input.expectedRevision,
            values: ordered(input.values),
            secrets: ordered(input.secrets),
            ...(input.useProviderKey !== undefined
              ? { useProviderKey: input.useProviderKey }
              : {}),
            credentialOrigins: origins,
          }),
        )
        .digest("hex");
      return stored.save(
        instanceId,
        driverId,
        providerId,
        input,
        fingerprint,
        async (previous, manifest, approvedOrigins, versionId, signal) => {
          const unapproved = origins.filter(
            (origin) => !approvedOrigins.includes(origin),
          );
          if (unapproved.length > 0) {
            failPermissions(
              `凭据授权域名 ${unapproved.join("、")} 不在驱动已批准域名内`,
            );
          }
          const previousConnection = previous
            ? connectionFromRow(previous)
            : null;
          const prepared = fields(manifest, input, {
            values: previousConnection?.values ?? {},
            secrets: previous
              ? await files.read(previous.id, previous.credential_digest)
              : {},
            useProviderKey: Boolean(previousConnection?.useProviderKey),
          });
          if (prepared.useProviderKey) {
            await resolveProviderApiKey(providerId, origins, approvedOrigins);
          }
          const id = randomUUID();
          const credentialDigest = await files.write(
            { driverId, id },
            prepared.secrets,
            signal,
          );
          const secretKeys = [
            ...new Set([
              ...Object.keys(prepared.secrets),
              ...(prepared.useProviderKey ? [PROVIDER_API_KEY_FIELD] : []),
            ]),
          ].sort();
          return {
            connection: {
              id,
              providerId,
              installationId: input.installationId,
              driverVersionId: versionId,
              revision: input.expectedConnectionRevision + 1,
              values: prepared.values,
              secretKeys,
              useProviderKey: prepared.useProviderKey,
              credentialOrigins: origins,
              createdAt: new Date().toISOString(),
            },
            credentialDigest,
          };
        },
      );
    },
    read(instanceId: string, driverId: string, providerId: string) {
      return stored.read(instanceId, driverId, providerId, async (row) => ({
        connection: row ? connectionFromRow(row) : null,
      }));
    },
    credentials(
      instanceId: string,
      dataDir: string,
      driverId: string,
      providerId: string,
    ) {
      return stored.read(instanceId, driverId, providerId, async (row) => ({
        secrets: row
          ? await createMediaDriverConnectionFiles(dataDir).read(
              row.id,
              row.credential_digest,
            )
          : {},
      }));
    },
    readForExecution(
      instanceId: string,
      dataDir: string,
      driverId: string,
      options: {
        providerId?: string;
        connectionId?: string;
        version: MediaDriverVersion;
      },
    ) {
      return stored.readForExecution(
        instanceId,
        driverId,
        options,
        async (row) => {
          if (!row) return null;
          const connection = connectionFromRow(row);
          if (
            connection.useProviderKey &&
            !options.providerId &&
            !options.connectionId
          ) {
            failPermissions("请在媒体模型列表中选择已绑定的供应商。");
          }
          const secrets = await createMediaDriverConnectionFiles(dataDir).read(
            row.id,
            row.credential_digest,
          );
          const declaresApiKey = options.version.manifest.connectionFields.some(
            (field) => field.secret && field.key === PROVIDER_API_KEY_FIELD,
          );
          if (!connection.useProviderKey || !declaresApiKey)
            return { connection, secrets };
          const providerApiKey = await resolveProviderApiKey(
            connection.providerId,
            connection.credentialOrigins,
            options.version.approvedOrigins,
          );
          return {
            connection,
            secrets: { ...secrets, [PROVIDER_API_KEY_FIELD]: providerApiKey },
          };
        },
      );
    },
    async recover(instanceId: string, dataDir: string) {
      const files = createMediaDriverConnectionFiles(dataDir);
      for (const record of await files.records())
        await stored.recover(instanceId, record.driverId, record.id, () =>
          files.discard(record),
        );
    },
  };
}
