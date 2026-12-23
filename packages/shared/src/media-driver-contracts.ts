import { z } from "zod";
import {
  imageGenerationCapsSchema,
  videoGenerationCapsSchema,
} from "./provider-contracts.js";

const fieldKey = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/)
  .refine(
    (value) => !["constructor", "prototype"].includes(value),
    "请使用普通字段名称",
  );
const parameterValue = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.array(z.string()),
]);
export const mediaDriverParameterValueSchema = parameterValue;
export type MediaDriverParameterValue = z.infer<
  typeof mediaDriverParameterValueSchema
>;

const parameterShape = z
  .object({
    key: fieldKey,
    label: z.string().min(1),
    type: z.enum(["string", "number", "boolean", "select", "string-list"]),
    required: z.boolean().optional(),
    default: parameterValue.optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    options: z
      .array(z.object({ label: z.string().min(1), value: z.string() }).strict())
      .min(1)
      .optional(),
  })
  .strict();

function validDefault(field: z.infer<typeof parameterShape>): boolean {
  if (field.default === undefined) return true;
  switch (field.type) {
    case "number":
      return (
        typeof field.default === "number" &&
        (field.min === undefined || field.default >= field.min) &&
        (field.max === undefined || field.default <= field.max)
      );
    case "boolean":
      return typeof field.default === "boolean";
    case "string-list":
      return Array.isArray(field.default);
    case "select":
      return (
        field.options?.some((item) => item.value === field.default) === true
      );
    case "string":
      return typeof field.default === "string";
  }
}

export const mediaDriverParameterSchema = parameterShape.superRefine(
  (field, context) => {
    if (field.type === "select" && !field.options)
      context.addIssue({
        code: "custom",
        path: ["options"],
        message: "请选择字段的可用选项",
      });
    if (
      field.min !== undefined &&
      field.max !== undefined &&
      field.min > field.max
    )
      context.addIssue({
        code: "custom",
        path: ["max"],
        message: "最大值不能小于最小值",
      });
    if (!validDefault(field))
      context.addIssue({
        code: "custom",
        path: ["default"],
        message: "默认值不符合字段定义",
      });
  },
);

export const mediaDriverConnectionFieldSchema = z
  .object({
    key: fieldKey,
    label: z.string().min(1),
    secret: z.boolean().default(false),
    required: z.boolean().default(false),
    default: z.string().optional(),
  })
  .strict()
  .refine((field) => !field.secret || field.default === undefined, {
    path: ["default"],
    message: "秘密字段请在连接设置中填写",
  });

export const mediaDriverModelSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    capability: z.enum(["image", "video"]),
    execution: z.enum(["sync", "async"]),
    imageGeneration: imageGenerationCapsSchema.optional(),
    videoGeneration: videoGenerationCapsSchema.optional(),
    parameters: z.array(mediaDriverParameterSchema).default([]),
  })
  .strict();

export const mediaDriverOriginSchema = z
  .url()
  .refine(
    (value) => /^https?:\/\/[^/?#@]+$/.test(value),
    "请填写完整的 HTTP 或 HTTPS 网站地址，不含路径和密钥",
  );

export const mediaDriverManifestSchema = z
  .object({
    apiVersion: z.literal(1),
    // v1 标识同时用于文件目录和数据库索引，格式长度须在两端一致。
    id: z.string().regex(/^[a-z][a-z0-9-]{0,127}$/),
    version: z.string().min(1),
    name: z.string().min(1),
    origins: z.array(mediaDriverOriginSchema).min(1),
    connectionFields: z.array(mediaDriverConnectionFieldSchema).default([]),
    models: z.array(mediaDriverModelSchema).min(1),
  })
  .strict()
  .superRefine((manifest, context) => {
    const checkKeys = (values: string[], path: (string | number)[]) => {
      if (new Set(values).size !== values.length)
        context.addIssue({ code: "custom", path, message: "字段名称不能重复" });
    };
    checkKeys(
      manifest.connectionFields.map((field) => field.key),
      ["connectionFields"],
    );
    checkKeys(
      manifest.models.map((model) => model.id),
      ["models"],
    );
    checkKeys(manifest.origins, ["origins"]);
    manifest.models.forEach((model, index) => {
      checkKeys(
        model.parameters.map((field) => field.key),
        ["models", index, "parameters"],
      );
      if (
        (model.capability === "image" && model.videoGeneration) ||
        (model.capability === "video" && model.imageGeneration)
      )
        context.addIssue({
          code: "custom",
          path: ["models", index],
          message: "模型能力与媒体类型不一致",
        });
    });
  });

export const mediaDriverMethodSchema = z.enum([
  "prepareInputs",
  "submit",
  "query",
  "cancel",
]);
export const mediaDriverPreviewRequestSchema = z
  .object({ source: z.string().min(1) })
  .strict();

export const mediaDriverInstallationSchema = z
  .object({
    id: mediaDriverManifestSchema.shape.id,
    installationId: z.uuid(),
    generation: z.number().int().nonnegative().safe(),
    revision: z.number().int().nonnegative().safe(),
    state: z.enum(["new", "installed", "removed"]),
    enabled: z.boolean(),
  })
  .strict();
export const mediaDriverPreviewResponseSchema = z
  .object({
    manifest: mediaDriverManifestSchema,
    methods: z.array(mediaDriverMethodSchema),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    compiledDigest: z.string().regex(/^[a-f0-9]{64}$/),
    sourceBytes: z.number().int().positive(),
    maxBytes: z.number().int().positive(),
    validation: z.literal("format_only"),
    installation: mediaDriverInstallationSchema.optional(),
    changes: z
      .object({
        addedModels: z.array(z.string()),
        removedModels: z.array(z.string()),
        changedModels: z.array(z.string()),
        addedOrigins: z.array(mediaDriverOriginSchema),
        removedOrigins: z.array(mediaDriverOriginSchema),
      })
      .strict()
      .optional(),
  })
  .strict();

export const mediaDriverVersionSchema = z
  .object({
    id: z.uuid(),
    installationId: z.uuid(),
    generation: z.number().int().positive().safe(),
    revision: z.number().int().positive().safe(),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    compiledDigest: z.string().regex(/^[a-f0-9]{64}$/),
    sourceBytes: z.number().int().positive().safe(),
    manifest: mediaDriverManifestSchema,
    methods: z.array(mediaDriverMethodSchema),
    approvedOrigins: z.array(mediaDriverOriginSchema).min(1),
    createdAt: z.iso.datetime(),
  })
  .strict();
export const installedMediaDriverSchema = z
  .object({
    id: mediaDriverManifestSchema.shape.id,
    installationId: z.uuid(),
    generation: z.number().int().positive().safe(),
    revision: z.number().int().positive().safe(),
    enabled: z.boolean(),
    currentVersion: mediaDriverVersionSchema,
    providers: z.array(z.object({ id: z.uuid(), name: z.string() })).optional(),
  })
  .strict();
export const mediaDriverListResponseSchema = z
  .object({
    drivers: z.array(installedMediaDriverSchema),
  })
  .strict();
export type MediaDriverListResponse = z.infer<
  typeof mediaDriverListResponseSchema
>;
export const mediaDriverInstallRequestSchema = z
  .object({
    installationId: z.uuid(),
    source: z.string().min(1),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    compiledDigest: z.string().regex(/^[a-f0-9]{64}$/),
    expectedGeneration: z.number().int().nonnegative().safe(),
    expectedRevision: z.literal(0),
    approvedOrigins: z.array(mediaDriverOriginSchema).min(1),
  })
  .strict();
export const mediaDriverInstallResponseSchema = z
  .object({
    driver: installedMediaDriverSchema,
    replayed: z.boolean(),
  })
  .strict();
export const mediaDriverUpdateRequestSchema =
  mediaDriverInstallRequestSchema.extend({
    expectedGeneration: z.number().int().positive().safe(),
    expectedRevision: z.number().int().positive().safe(),
  });
export const mediaDriverRevisionRequestSchema = z
  .object({
    installationId: z.uuid(),
    expectedGeneration: z.number().int().positive().safe(),
    expectedRevision: z.number().int().positive().safe(),
  })
  .strict();
export const mediaDriverEnabledRequestSchema =
  mediaDriverRevisionRequestSchema.extend({
    enabled: z.boolean(),
  });
export const mediaDriverRemoveResponseSchema = z
  .object({
    installationId: z.uuid(),
    generation: z.number().int().positive().safe(),
    removedAt: z.iso.datetime(),
    replayed: z.boolean(),
  })
  .strict();
export const mediaDriverVersionListResponseSchema = z
  .object({
    versions: z.array(mediaDriverVersionSchema),
  })
  .strict();
export const mediaDriverSourceResponseSchema = z
  .object({
    source: z.string(),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export const mediaDriverIdParamsSchema = z
  .object({
    driverId: mediaDriverManifestSchema.shape.id,
  })
  .strict();
export const mediaDriverVersionParamsSchema = mediaDriverIdParamsSchema.extend({
  versionId: z.uuid(),
});

export const mediaDriverConnectionParamsSchema =
  mediaDriverIdParamsSchema.extend({
    providerId: z.uuid(),
  });
export const mediaDriverConnectionSaveSchema =
  mediaDriverRevisionRequestSchema.extend({
    expectedConnectionRevision: z.number().int().nonnegative().safe(),
    values: z.record(fieldKey, z.string()).default({}),
    secrets: z.record(fieldKey, z.string().nullable()).default({}),
    useProviderKey: z.boolean().optional(),
    credentialOrigins: z.array(mediaDriverOriginSchema).min(1),
  });
export const mediaDriverConnectionSchema = z
  .object({
    id: z.uuid(),
    providerId: z.uuid(),
    installationId: z.uuid(),
    driverVersionId: z.uuid(),
    revision: z.number().int().positive().safe(),
    values: z.record(fieldKey, z.string()),
    secretKeys: z.array(fieldKey),
    useProviderKey: z.boolean().optional(),
    credentialOrigins: z.array(mediaDriverOriginSchema),
    createdAt: z.iso.datetime(),
  })
  .strict();
export const mediaDriverConnectionResponseSchema = z
  .object({
    connection: mediaDriverConnectionSchema.nullable(),
  })
  .strict();
export const mediaDriverConnectionSaveResponseSchema = z
  .object({
    connection: mediaDriverConnectionSchema,
    replayed: z.boolean(),
  })
  .strict();
export const mediaDriverCredentialsResponseSchema = z
  .object({
    secrets: z.record(fieldKey, z.string()),
  })
  .strict();
export type MediaDriverConnection = z.infer<typeof mediaDriverConnectionSchema>;
export type MediaDriverConnectionSave = z.infer<
  typeof mediaDriverConnectionSaveSchema
>;

const providerAddress = z.url({ protocol: /^https?$/, normalize: true });

export function resolveReusableProviderOrigin(input: {
  approvedOrigins: readonly string[];
  baseUrl?: string | null | undefined;
  connectionFields?: MediaDriverManifest["connectionFields"];
}): string | undefined {
  if (
    input.connectionFields &&
    !input.connectionFields.some(
      (field) => field.key === "apiKey" && field.secret,
    )
  ) {
    return undefined;
  }
  const url = providerAddress.safeParse(input.baseUrl);
  if (!url.success) return undefined;
  // 授权地址是完整 origin，末尾的斜线保证主机和端口都精确匹配。
  return input.approvedOrigins.find((origin) =>
    url.data.startsWith(`${origin}/`),
  );
}

/** 素材仅传宿主签发的引用，脚本不能把本机路径当作素材读取。 */
export const mediaDriverMaterialSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(["image", "video", "audio"]),
    role: z.enum(["reference", "first-frame", "last-frame", "mask"]),
  })
  .strict();

export const mediaDriverInputSchema = z
  .object({
    capability: z.enum(["image", "video"]),
    model: z.string().min(1),
    prompt: z.string(),
    count: z.number().int().positive(),
    parameters: z.record(z.string(), parameterValue),
    materials: z.array(mediaDriverMaterialSchema),
  })
  .strict();

export const mediaDriverHandleSchema = z.union([
  z.string().min(1),
  z
    .record(z.string(), z.json())
    .refine((value) => Object.keys(value).length > 0),
]);
export const mediaDriverOutputSchema = z
  .object({
    kind: z.enum(["image", "video"]),
    url: z.string().min(1),
    mimeType: z.string().min(1),
    width: z.number().positive().optional(),
    height: z.number().positive().optional(),
    durationSeconds: z.number().nonnegative().optional(),
  })
  .strict();
const succeeded = z
  .object({
    state: z.literal("succeeded"),
    outputs: z.array(mediaDriverOutputSchema).min(1),
  })
  .strict();
const failed = z
  .object({
    state: z.literal("failed"),
    error: z
      .object({
        code: z.string().min(1),
        message: z.string().min(1),
        status: z.number().int().min(100).max(599).optional(),
        retryAfter: z.string().optional(),
      })
      .strict(),
  })
  .strict();
export const mediaDriverSubmitResultSchema = z.discriminatedUnion("state", [
  z
    .object({ state: z.literal("pending"), handle: mediaDriverHandleSchema })
    .strict(),
  succeeded,
  failed,
]);
export const mediaDriverQueryResultSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("pending") }).strict(),
  succeeded,
  failed,
]);

export const mediaDriverJobFrozenSchema = z
  .object({
    installationId: z.uuid(),
    driverId: mediaDriverManifestSchema.shape.id,
    driverVersionId: z.uuid(),
    compiledDigest: z.string().regex(/^[a-f0-9]{64}$/),
    providerId: z.uuid().optional(),
    connectionId: z.uuid().optional(),
    connectionRevision: z.number().int().positive().safe().optional(),
    parameters: z.record(z.string(), parameterValue).default({}),
  })
  .strict();

export type MediaDriverJobFrozen = z.infer<typeof mediaDriverJobFrozenSchema>;
export type MediaDriverManifest = z.infer<typeof mediaDriverManifestSchema>;
export type MediaDriverVersion = z.infer<typeof mediaDriverVersionSchema>;
export type InstalledMediaDriver = z.infer<typeof installedMediaDriverSchema>;

/** 驱动模型名本身可含冒号，供应商身份仅放在驱动标识一侧。 */
export function mediaDriverTargets(
  driver: InstalledMediaDriver,
  modelId: string,
) {
  const { manifest } = driver.currentVersion;
  if (!driver.providers || !manifest.connectionFields.length) {
    return [{ id: `driver:${driver.id}:${modelId}`, provider: manifest.name }];
  }
  return driver.providers.map((provider) => ({
    id: `driver:${driver.id}@${provider.id}:${modelId}`,
    provider: provider.name,
    providerInstanceId: provider.id,
  }));
}
export type MediaDriverInstallation = z.infer<
  typeof mediaDriverInstallationSchema
>;
export type MediaDriverInstallRequest = z.infer<
  typeof mediaDriverInstallRequestSchema
>;
export type MediaDriverInstallResponse = z.infer<
  typeof mediaDriverInstallResponseSchema
>;
export type MediaDriverUpdateRequest = z.infer<
  typeof mediaDriverUpdateRequestSchema
>;
export type MediaDriverRevisionRequest = z.infer<
  typeof mediaDriverRevisionRequestSchema
>;
export type MediaDriverEnabledRequest = z.infer<
  typeof mediaDriverEnabledRequestSchema
>;
export type MediaDriverRemoveResponse = z.infer<
  typeof mediaDriverRemoveResponseSchema
>;
export type MediaDriverParameter = z.infer<typeof mediaDriverParameterSchema>;
export type MediaDriverMethod = z.infer<typeof mediaDriverMethodSchema>;
export type MediaDriverPreview = z.infer<
  typeof mediaDriverPreviewResponseSchema
>;
export type MediaDriverInput = z.infer<typeof mediaDriverInputSchema>;
export type MediaDriverMaterial = z.infer<typeof mediaDriverMaterialSchema>;
export type MediaDriverHandle = z.infer<typeof mediaDriverHandleSchema>;
export type MediaDriverOutput = z.infer<typeof mediaDriverOutputSchema>;
export type MediaDriverSubmitResult = z.infer<
  typeof mediaDriverSubmitResultSchema
>;
export type MediaDriverQueryResult = z.infer<
  typeof mediaDriverQueryResultSchema
>;

export const mediaDriverFetchUrlRequestSchema = z
  .object({
    url: z.url(),
  })
  .strict();
export type MediaDriverFetchUrlRequest = z.infer<
  typeof mediaDriverFetchUrlRequestSchema
>;

export const mediaDriverFetchUrlResponseSchema = z
  .object({
    source: z.string().min(1),
    fileName: z.string().min(1),
  })
  .strict();
export type MediaDriverFetchUrlResponse = z.infer<
  typeof mediaDriverFetchUrlResponseSchema
>;

export const mediaDriverAgentMessageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    content: z.string().min(1).max(100_000),
  })
  .strict();
export type MediaDriverAgentMessage = z.infer<
  typeof mediaDriverAgentMessageSchema
>;

export const mediaDriverAgentToolEventSchema = z
  .object({
    name: z.enum([
      "fetchDocUrl",
      "browser_navigate",
      "browser_click",
      "browser_scroll",
      "web_search",
      "readDriverSource",
      "submitDriver",
    ]),
    status: z.enum(["running", "success", "error"]),
    summary: z.string().min(1),
  })
  .strict();
export type MediaDriverAgentToolEvent = z.infer<
  typeof mediaDriverAgentToolEventSchema
>;

export const mediaDriverAgentChatRequestSchema = z
  .object({
    providerId: z.uuid(),
    modelId: z.string().min(1),
    messages: z.array(mediaDriverAgentMessageSchema).min(1).max(40),
    currentSource: z.string().optional(),
    editingDriverId: mediaDriverManifestSchema.shape.id.optional(),
    docContext: z.string().max(40_000).optional(),
  })
  .strict();
export type MediaDriverAgentChatRequest = z.infer<
  typeof mediaDriverAgentChatRequestSchema
>;

export const mediaDriverAgentChatResponseSchema = z
  .object({
    reply: z.string(),
    toolEvents: z.array(mediaDriverAgentToolEventSchema),
    generatedSource: z.string().optional(),
    preview: mediaDriverPreviewResponseSchema.optional(),
    docContext: z.string().max(40_000).optional(),
  })
  .strict();
export type MediaDriverAgentChatResponse = z.infer<
  typeof mediaDriverAgentChatResponseSchema
>;

export const mediaDriverTestRequestSchema = z
  .object({
    modelId: z.string().min(1),
    providerId: z.uuid().optional(),
    prompt: z.string().min(1).max(4000).optional(),
    parameters: z.record(z.string(), parameterValue).optional(),
    handle: mediaDriverHandleSchema.optional(),
  })
  .strict()
  .refine(
    (input) => input.handle !== undefined || Boolean(input.prompt?.trim()),
    "试跑时请提供提示词或待查询的异步任务句柄",
  );
export type MediaDriverTestRequest = z.infer<
  typeof mediaDriverTestRequestSchema
>;

export const mediaDriverTestResponseSchema = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("succeeded"),
      outputs: z.array(mediaDriverOutputSchema).min(1),
      elapsedMs: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      state: z.literal("pending"),
      handle: mediaDriverHandleSchema,
      elapsedMs: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      state: z.literal("failed"),
      error: failed.shape.error,
      elapsedMs: z.number().int().nonnegative(),
    })
    .strict(),
]);
export type MediaDriverTestResponse = z.infer<
  typeof mediaDriverTestResponseSchema
>;
