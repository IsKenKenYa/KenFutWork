import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import type { BackgroundJob } from "@kenfutwork/shared";
import type { CanvasService } from "../canvas/canvas-service.js";
import type { LocalActor } from "../local-instance/types.js";
import type { UploadService } from "../uploads/upload-service.js";

export type ReadCanvasNodeAsset = NonNullable<CanvasService["readNodeAsset"]>;

const CANVAS_NODE_ASSET_PATH_PATTERN =
  /^\/api\/canvases\/([A-Za-z0-9_-]{1,128})\/nodes\/([A-Za-z0-9_-]{1,128})\/assets\/([A-Za-z0-9][A-Za-z0-9._-]{0,159})$/;

export class JobInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobInputError";
  }
}

function parseCanvasNodeAssetReference(
  source: string,
  requestOrigin?: string,
):
  | {
      kind: "canvas_asset";
      canvasId: string;
      nodeId: string;
      assetName: string;
    }
  | { kind: "unsupported_api_path" }
  | null {
  let pathname: string | null = null;
  let hasSuffix = false;
  if (source.startsWith("/api/")) {
    const parsed = new URL(source, "http://127.0.0.1");
    pathname = parsed.pathname;
    hasSuffix = Boolean(parsed.search || parsed.hash);
  } else if (/^https?:\/\//i.test(source) && requestOrigin) {
    let parsed: URL;
    try {
      parsed = new URL(source);
    } catch {
      throw new JobInputError("参考素材链接格式无效，请检查后重试。");
    }
    let expectedOrigin: string | undefined;
    try {
      expectedOrigin = new URL(requestOrigin).origin;
    } catch {
      expectedOrigin = undefined;
    }
    if (
      expectedOrigin &&
      parsed.origin === expectedOrigin &&
      parsed.pathname.startsWith("/api/canvases/")
    ) {
      pathname = parsed.pathname;
      hasSuffix = Boolean(parsed.search || parsed.hash);
    }
  }
  if (!pathname) return null;
  if (hasSuffix) {
    return { kind: "unsupported_api_path" };
  }
  const match = CANVAS_NODE_ASSET_PATH_PATTERN.exec(pathname);
  if (!match) return { kind: "unsupported_api_path" };
  const [, canvasId, nodeId, assetName] = match;
  if (
    !canvasId ||
    !nodeId ||
    !assetName ||
    assetName.includes("..") ||
    assetName === "index.json"
  ) {
    return { kind: "unsupported_api_path" };
  }
  return { kind: "canvas_asset", canvasId, nodeId, assetName };
}

function extensionForMime(mimeType: string, kind: "image" | "video"): string {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase();
  if (normalized === "image/jpeg") return "jpg";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/gif") return "gif";
  return kind === "video" ? "mp4" : "png";
}

/** 接纳时保存输入字节；Job只持有素材引用，执行时读取字节交给适配器。 */
export async function persistJobInputs(
  actor: LocalActor,
  payload: Record<string, unknown>,
  uploads?: UploadService,
  projectId?: string,
  readCanvasNodeAsset?: ReadCanvasNodeAsset,
  requestOrigin?: string,
) {
  const created: string[] = [];
  const discard = async () => {
    if (uploads)
      await Promise.allSettled(
        created.map((id) => uploads.deleteAsset(actor, id)),
      );
  };
  async function save(
    source: string,
    kind: "image" | "video",
  ): Promise<string> {
    if (!uploads)
      throw new JobInputError("参考素材存储未接通，请检查实例配置。");
    if (source.startsWith("asset://")) {
      await uploads.getAssetUrl(actor, source.slice("asset://".length));
      return source;
    }
    const canvasRef = parseCanvasNodeAssetReference(source, requestOrigin);
    if (canvasRef?.kind === "unsupported_api_path") {
      throw new JobInputError(
        "不支持的相对接口参考素材路径，请使用画布节点资产或已上传素材。",
      );
    }
    let fileName: string;
    let fileBuffer: Buffer;
    let mimeType: string;
    if (canvasRef?.kind === "canvas_asset") {
      if (!readCanvasNodeAsset) {
        throw new JobInputError(
          "画布节点资产读取服务未接通，无法读取节点参考素材。",
        );
      }
      const asset = await readCanvasNodeAsset(
        actor,
        canvasRef.canvasId,
        canvasRef.nodeId,
        canvasRef.assetName,
      );
      if (!asset) {
        throw new JobInputError("画布节点资产不存在或已被删除。");
      }
      mimeType =
        asset.mimeType || (kind === "image" ? "image/png" : "video/mp4");
      fileName = `reference-${randomUUID()}${extname(asset.assetName) || ".bin"}`;
      fileBuffer = Buffer.from(asset.bytes);
    } else {
      const url = /^(https?:|data:)/i.test(source)
        ? source
        : `data:${kind === "image" ? "image/png" : "video/mp4"};base64,${source}`;
      const response = await fetch(url).catch(() => {
        throw new JobInputError("参考素材暂时无法读取，请检查链接后重试。");
      });
      if (!response.ok)
        throw new JobInputError("参考素材读取失败，请检查链接或重新添加。");
      mimeType =
        response.headers.get("content-type")?.split(";")[0] ??
        (kind === "image" ? "image/png" : "video/mp4");
      fileName = `reference-${randomUUID()}.${extensionForMime(mimeType, kind)}`;
      fileBuffer = Buffer.from(await response.arrayBuffer());
    }
    const stored = await uploads.uploadFile(actor, {
      bucket: "project-assets",
      fileName,
      fileBuffer,
      mimeType,
      ...(projectId ? { projectId } : {}),
    });
    created.push(stored.asset.id);
    return `asset://${stored.asset.id}`;
  }
  try {
    const result = { ...payload };
    if (Array.isArray(payload.input_images)) {
      const saved = await Promise.allSettled(
        payload.input_images.map(async (source) => {
          if (typeof source !== "string")
            throw new JobInputError("参考图格式无效，请重新添加。");
          return save(source, "image");
        }),
      );
      result.input_images = saved.map((entry) => {
        if (entry.status === "rejected") throw entry.reason;
        return entry.value;
      });
    }
    if (typeof payload.input_video === "string")
      result.input_video = await save(payload.input_video, "video");
    if (typeof payload.mask_url === "string")
      result.mask_url = await save(payload.mask_url, "image");
    return { payload: result, discard };
  } catch (error) {
    await discard();
    throw error;
  }
}

export async function resolveJobMediaInputs(
  job: BackgroundJob,
  uploads?: Pick<UploadService, "readAsset">,
): Promise<{ inputImages?: string[]; inputVideo?: string; maskUrl?: string }> {
  async function resolve(source: string) {
    if (!source.startsWith("asset://")) return source;
    try {
      if (!uploads)
        throw new Error("参考素材读取服务未接通，请检查工作节点配置。");
      const asset = await uploads.readAsset(
        {
          instanceId: job.instance_id,
          accessClientId: job.created_by_client_id,
        },
        source.slice("asset://".length),
      );
      return `data:${asset.mimeType};base64,${Buffer.from(asset.bytes).toString("base64")}`;
    } catch (cause) {
      throw Object.assign(
        new Error("参考素材读取失败，请检查素材后重试。", { cause }),
        { code: "input_fetch_error" },
      );
    }
  }
  const images = job.payload.input_images;
  const video = job.payload.input_video;
  const mask = job.payload.mask_url;
  return {
    ...(Array.isArray(images)
      ? {
          inputImages: await Promise.all(
            images.map((source: unknown) => {
              if (typeof source !== "string")
                throw new Error("参考图引用无效。");
              return resolve(source);
            }),
          ),
        }
      : {}),
    ...(typeof video === "string" ? { inputVideo: await resolve(video) } : {}),
    ...(typeof mask === "string" ? { maskUrl: await resolve(mask) } : {}),
  };
}
