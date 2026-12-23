import { createHash, randomUUID } from "node:crypto";
import type {
  MediaDriverConnectionSave,
  MediaDriverManifest,
} from "@kenfutwork/shared";
import { createMediaDriverConnectionFiles } from "./connection-files.js";
import {
  connectionFromRow,
  createMediaDriverConnectionRepository,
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
  },
) {
  const declared = new Map(
    manifest.connectionFields.map((field) => [field.key, field]),
  );
  for (const key of Object.keys(input.values)) {
    const field = declared.get(key);
    if (!field || field.secret) failPermissions(`配置普通字段无效：${key}`);
  }
  for (const key of Object.keys(input.secrets)) {
    if (!declared.get(key)?.secret) failPermissions(`配置秘密字段无效：${key}`);
  }

  const values: { [key: string]: string } = {};
  const secrets: { [key: string]: string } = {};
  const missingLabels: string[] = [];
  for (const field of manifest.connectionFields) {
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
    failPermissions(`缺少必填配置项：${missingLabels.join("、")}`);
  }
  return { values, secrets };
}

const ordered = (value: { [key: string]: unknown }) =>
  Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]),
  );

export function createMediaDriverConnections(
  repository: MediaDriverRepository,
) {
  const stored = createMediaDriverConnectionRepository(repository);

  return {
    save(
      instanceId: string,
      dataDir: string,
      driverId: string,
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
            credentialOrigins: origins,
          }),
        )
        .digest("hex");
      return stored.save(
        instanceId,
        driverId,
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
          });
          const id = randomUUID();
          const credentialDigest = await files.write(
            { driverId, id },
            prepared.secrets,
            signal,
          );
          const secretKeys = Object.keys(prepared.secrets).sort();
          return {
            connection: {
              id,
              installationId: input.installationId,
              driverVersionId: versionId,
              revision: input.expectedConnectionRevision + 1,
              values: prepared.values,
              secretKeys,
              credentialOrigins: origins,
              createdAt: new Date().toISOString(),
            },
            credentialDigest,
          };
        },
      );
    },
    read(instanceId: string, driverId: string) {
      return stored.read(instanceId, driverId, async (row) => ({
        connection: row ? connectionFromRow(row) : null,
      }));
    },
    credentials(instanceId: string, dataDir: string, driverId: string) {
      return stored.read(instanceId, driverId, async (row) => ({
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
      options: { connectionId?: string } = {},
    ) {
      return stored.readForExecution(
        instanceId,
        driverId,
        options,
        async (row) => {
          if (!row) return null;
          const connection = connectionFromRow(row);
          const secrets = await createMediaDriverConnectionFiles(dataDir).read(
            row.id,
            row.credential_digest,
          );
          return { connection, secrets };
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
