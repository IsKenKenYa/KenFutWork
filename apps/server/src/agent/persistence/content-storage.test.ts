import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { expect, it } from "vitest";
import {
  createLocalFsBlobStore,
  signBlobUrl,
} from "../../features/blob/providers/local-fs.js";
import { HARNESS_CONTENT_BUCKET } from "../../features/blob/types.js";
import { registerBlobRoutes } from "../../http/blobs.js";
import { contentHash } from "./content-storage.js";

it("并发原子发布同一正文，拒绝冲突和内部 URL", async () => {
  const scratch = fileURLToPath(
    new URL("../../../../../.scratch/", import.meta.url),
  );
  await mkdir(scratch, { recursive: true });
  const rootDir = await mkdtemp(join(scratch, "content-storage-"));
  const signingSecret = "integration-signing-key";
  const blob = createLocalFsBlobStore({
    rootDir,
    signingSecret,
    publicBaseUrl: "http://localhost/api/blobs",
  });
  const app = Fastify();
  try {
    const body = Buffer.from("同一份正文");
    const path = `instance/harness-content/${contentHash(body)}`;
    const bucket = blob.bucket(HARNESS_CONTENT_BUCKET);
    await Promise.all(
      Array.from({ length: 12 }, () => bucket.upload(path, body)),
    );
    expect(Buffer.from(await bucket.download(path))).toEqual(body);
    expect(
      await readdir(
        join(rootDir, HARNESS_CONTENT_BUCKET, "instance/harness-content"),
      ),
    ).toEqual([contentHash(body)]);
    await expect(
      bucket.upload(path, Buffer.from("冲突正文")),
    ).rejects.toThrow();
    expect(Buffer.from(await bucket.download(path))).toEqual(body);
    await expect(bucket.createSignedUrl(path, 60)).rejects.toThrow();
    await expect(bucket.resolveUrl(path)).rejects.toThrow();
    expect(() => bucket.getPublicUrl(path)).toThrow();
    await registerBlobRoutes(app, { rootDir, signingSecret, blob });
    const expiresAt = Math.floor(Date.now() / 1000) + 60;
    const signature = signBlobUrl({
      bucket: HARNESS_CONTENT_BUCKET,
      path,
      expiresAt,
      signingSecret,
    });
    expect(
      (
        await app.inject({
          url: `/api/blobs/${HARNESS_CONTENT_BUCKET}/${path}?exp=${expiresAt}&sig=${signature}`,
        })
      ).statusCode,
    ).toBe(404);
    await expect(
      bucket.download(`other/harness-content/${contentHash(body)}`),
    ).rejects.toThrow();
  } finally {
    await app.close();
    await rm(rootDir, { force: true, recursive: true });
  }
});
