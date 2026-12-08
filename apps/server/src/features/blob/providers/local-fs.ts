import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { createNamespacedBlobStore } from "../namespace.js";
import {
  type BlobBucket,
  type BlobOperation,
  type BlobStore,
  failBlob,
  HARNESS_CONTENT_BUCKET,
  LOCAL_PUBLIC_BUCKETS,
  SIGNED_URL_EXPIRY_SECONDS,
} from "../types.js";

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === "win32") return;
  const directory = await open(path, constants.O_RDONLY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function regularFileModifiedAt(
  path: string,
): Promise<number | undefined> {
  try {
    const info = await lstat(path);
    return info.isFile() ? info.mtimeMs : undefined;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

/** 同一个路径只发布一次。并发发布者必须验证完整字节一致。 */
export async function publishImmutableBlob(
  target: string,
  body: Uint8Array,
  root: string,
): Promise<void> {
  const parent = dirname(target);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const temporary = join(parent, `.${randomUUID()}.pending`);
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(body);
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await link(temporary, target);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      )
        throw error;
      const existing = await readBoundedBlob(target, body.byteLength, true);
      if (!Buffer.from(existing).equals(body))
        throw new Error("内容对象字节冲突。");
    }
  } finally {
    await rm(temporary, { force: true });
  }
  for (
    let directory = parent;
    directory !== dirname(root);
    directory = dirname(directory)
  ) {
    await syncDirectory(directory);
    if (directory === dirname(directory)) break;
  }
  await syncDirectory(dirname(root));
}

// 局部签名时间桶常量（非治理项）：对有效期大于等于 1 小时的签名链接向上取整到 30 分钟边界，
// 保证同一时间桶内重复加载画布生成完全一致的 URL，使浏览器磁盘缓存得以命中且不缩短有效时长。
const SIGNED_URL_CACHE_BUCKET_SECONDS = 1800;

export function quantizeSignedExpiry(
  nowSeconds: number,
  expiresInSeconds: number,
): number {
  const raw = nowSeconds + expiresInSeconds;
  if (expiresInSeconds < 3600) return raw;
  return (
    Math.ceil(raw / SIGNED_URL_CACHE_BUCKET_SECONDS) *
    SIGNED_URL_CACHE_BUCKET_SECONDS
  );
}

/**
 * blob 缝的**桌面 Provider**：本地文件系统（FORM-2 的「本地 blob」）。
 *
 * 目录布局 `<root>/<bucket>/<path>`；`getPublicUrl` 指向 server 自己的读取路由
 * （`<base>/<bucket>/<path>`），签名 URL 用 HMAC（`?exp=<ts>&sig=<hex>`），与 Supabase
 * 的时效语义一致，故消费方不必分形态写两套。
 *
 * 路径一律**规范化 + 前缀校验**：拒绝 `..` 逃逸出 root——对象路径虽由服务端拼装，但
 * 其中的 `fileName` 含客户端输入，越界写会把本地文件系统暴露给上传者。
 */
export function createLocalFsBlobStore(options: {
  rootDir: string;
  publicBaseUrl: string;
  signingSecret: string;
}): BlobStore {
  const root = resolve(options.rootDir);

  const store = createNamespacedBlobStore({
    bucket(name) {
      return createBucket({
        bucket: name,
        publicBaseUrl: options.publicBaseUrl.replace(/\/+$/, ""),
        root,
        signingSecret: options.signingSecret,
      });
    },
  });
  const internal = createBucket({
    bucket: HARNESS_CONTENT_BUCKET,
    publicBaseUrl: options.publicBaseUrl,
    root,
    signingSecret: options.signingSecret,
  });
  store.registerNamespace({
    bucket: HARNESS_CONTENT_BUCKET,
    namespace: HARNESS_CONTENT_BUCKET,
    publicRead: false,
    internalOnly: true,
    provider: {
      ...internal,
      async copy() {
        throw new Error("内部内容对象必须按摘要发布。");
      },
      async upload(path, body) {
        await publishImmutableBlob(
          resolveBlobPath(root, HARNESS_CONTENT_BUCKET, path),
          body,
          root,
        );
      },
      async remove(paths) {
        for (const path of paths) {
          const target = resolveBlobPath(root, HARNESS_CONTENT_BUCKET, path);
          await rm(target, { force: true });
          try {
            await syncDirectory(dirname(target));
          } catch (error) {
            if (
              !(
                error instanceof Error &&
                "code" in error &&
                error.code === "ENOENT"
              )
            )
              throw error;
          }
        }
      },
      async *listFiles(instanceId) {
        const directory = dirname(
          resolveBlobPath(
            root,
            HARNESS_CONTENT_BUCKET,
            `${instanceId}/${HARNESS_CONTENT_BUCKET}/file`,
          ),
        );
        let entries: Awaited<ReturnType<typeof opendir>>;
        try {
          entries = await opendir(directory);
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
            return;
          throw error;
        }
        for await (const entry of entries) {
          if (!entry.isFile()) continue;
          const modifiedAt = await regularFileModifiedAt(
            join(directory, entry.name),
          );
          if (modifiedAt === undefined) continue;
          yield {
            name: entry.name,
            modifiedAt,
          };
        }
      },
      fileModifiedAt(path) {
        return regularFileModifiedAt(
          resolveBlobPath(root, HARNESS_CONTENT_BUCKET, path),
        );
      },
    },
  });
  return store;
}

/** 把对象路径解析为绝对路径；越界即抛（段级拒绝 `..`/`.` + 前缀校验）。 */
export function resolveBlobPath(
  root: string,
  bucket: string,
  path: string,
): string {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === ".." || segment === ".")) {
    throw new Error(`对象路径含非法段：${path}`);
  }
  const absolute = normalize(join(resolve(root), bucket, ...segments));
  const prefix = `${resolve(root)}${sep}`;
  if (!absolute.startsWith(prefix)) {
    throw new Error(`对象路径越界：${path}`);
  }
  return absolute;
}

/** 签名体的构造与校验共用一处（路由侧复用 `verifyBlobUrlSignature`）。 */
export function signBlobUrl(input: {
  bucket: string;
  expiresAt: number;
  path: string;
  signingSecret: string;
}): string {
  return createHmac("sha256", input.signingSecret)
    .update(`${input.bucket}\n${input.path}\n${input.expiresAt}`)
    .digest("hex");
}

/** 校验签名 URL：签名匹配且未过期。 */
export function verifyBlobUrlSignature(input: {
  bucket: string;
  expiresAt: number;
  path: string;
  signature: string;
  signingSecret: string;
}): boolean {
  if (
    !Number.isFinite(input.expiresAt) ||
    input.expiresAt * 1000 < Date.now()
  ) {
    return false;
  }
  const expected = Buffer.from(signBlobUrl(input), "utf8");
  const given = Buffer.from(input.signature, "utf8");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Bounded consumers verify object size before allocation and reject a file changed during the read. */
export async function readBoundedBlob(
  path: string,
  maximum: number,
  immutableLink = false,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maximum) || maximum < 0)
    throw new Error("对象读取预算无效。");
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > maximum)
      throw new Error("对象不是常规文件或超过读取预算。");
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await file.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (result.bytesRead === 0) throw new Error("对象在读取期间被截断。");
      offset += result.bytesRead;
    }
    const after = await file.stat();
    if (
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      // 发布期间删除临时硬链接只会改变 ctime；内容寻址调用方还会校验全部字节。
      (!immutableLink && before.ctimeMs !== after.ctimeMs)
    )
      throw new Error("对象在读取期间改变。");
    return bytes;
  } finally {
    await file.close();
  }
}

function createBucket(options: {
  bucket: string;
  publicBaseUrl: string;
  root: string;
  signingSecret: string;
}): BlobBucket {
  const { bucket, publicBaseUrl, root, signingSecret } = options;

  const absoluteOf = (operation: BlobOperation, path: string): string => {
    try {
      return resolveBlobPath(root, bucket, path);
    } catch (error) {
      failBlob(operation, bucket, path, error);
    }
  };

  const urlOf = (path: string): string =>
    `${publicBaseUrl}/${bucket}/${path.replace(/^\/+/, "")}`;

  return {
    async isPublic() {
      // 桌面单用户形态没有存储侧策略可查，公开性由这份本地约定决定
      return LOCAL_PUBLIC_BUCKETS.has(bucket);
    },

    async resolveUrl(path, expiresInSeconds) {
      if (LOCAL_PUBLIC_BUCKETS.has(bucket)) {
        return urlOf(path);
      }
      return this.createSignedUrl(
        path,
        expiresInSeconds ?? SIGNED_URL_EXPIRY_SECONDS,
      );
    },

    async upload(path, body, uploadOptions) {
      const target = absoluteOf("upload", path);
      try {
        await mkdir(dirname(target), { recursive: true });
        if (!uploadOptions?.upsert) {
          // 与 Supabase `upsert: false` 同义：已存在即失败，不静默覆盖
          const exists = await readFile(target).then(
            () => true,
            () => false,
          );
          if (exists) {
            throw new Error("对象已存在且 upsert=false");
          }
        }
        await writeFile(target, body);
      } catch (error) {
        failBlob("upload", bucket, path, error);
      }
    },

    getPublicUrl(path) {
      return urlOf(path);
    },

    async createSignedUrl(path, expiresInSeconds) {
      const expiresAt = quantizeSignedExpiry(
        Math.floor(Date.now() / 1000),
        expiresInSeconds,
      );
      const signature = signBlobUrl({
        bucket,
        expiresAt,
        path,
        signingSecret,
      });
      return `${urlOf(path)}?exp=${expiresAt}&sig=${signature}`;
    },

    async createSignedUrls(paths, expiresInSeconds) {
      const expiresAt = quantizeSignedExpiry(
        Math.floor(Date.now() / 1000),
        expiresInSeconds,
      );
      // 逐条独立成败（与 Supabase 同形）
      return Promise.all(
        paths.map(async (path) => {
          try {
            const signature = signBlobUrl({
              bucket,
              expiresAt,
              path,
              signingSecret,
            });
            return {
              path,
              signedUrl: `${urlOf(path)}?exp=${expiresAt}&sig=${signature}`,
            };
          } catch {
            return { path, signedUrl: null };
          }
        }),
      );
    },

    async download(path, readOptions) {
      const target = absoluteOf("download", path);
      try {
        return readOptions
          ? await readBoundedBlob(
              target,
              readOptions.maxBytes,
              bucket === HARNESS_CONTENT_BUCKET,
            )
          : new Uint8Array(await readFile(target));
      } catch (error) {
        failBlob("download", bucket, path, error);
      }
    },

    async copy(fromPath, toPath) {
      const target = absoluteOf("copy", toPath);
      try {
        await mkdir(dirname(target), { recursive: true });
        await copyFile(absoluteOf("copy", fromPath), target);
      } catch (error) {
        failBlob("copy", bucket, fromPath, error);
      }
    },

    async remove(paths) {
      // 幂等：不存在的路径不报错
      await Promise.all(
        paths.map((path) => rm(absoluteOf("remove", path), { force: true })),
      );
    },
  };
}
