// 备份后指定开发库 KENFUTWORK_DATABASE_URL 和对应的 KENFUTWORK_DATA_DIR，在仓库根目录执行：
// pnpm --filter @kenfutwork/server exec tsx scripts/迁移旧画布.ts
import { realpath } from "node:fs/promises";
import { loadServerEnv } from "../src/config/env.js";
import { resolveLocalRuntimeEnv } from "../src/desktop/runtime.js";
import { createLocalFsBlobStore } from "../src/features/blob/providers/local-fs.js";
import { ensureBlobSigningKey } from "../src/features/blob/signing-key.js";
import { createCanvasRepository } from "../src/features/canvas/repository.js";
import { createScopeRepository } from "../src/features/execution/scope-repository.js";
import { createExecutionScopes } from "../src/features/execution/scope-service.js";
import { createLocalInstanceRepository } from "../src/features/local-instance/repository.js";
import { createLocalInstanceService } from "../src/features/local-instance/service.js";
import { createPostgresPersistence } from "../src/features/persistence/providers/postgres.js";
import { createProjectFileRepository } from "../src/features/project-files/repository.js";
import { createProjectFileService } from "../src/features/project-files/service.js";
import { createProjectService } from "../src/features/projects/project-service.js";
import { createProjectRepository } from "../src/features/projects/repository.js";
import { migrateCanvas } from "./旧画布转换.js";

const databaseUrl = process.env.KENFUTWORK_DATABASE_URL?.trim();
if (!databaseUrl) throw new Error("请用 KENFUTWORK_DATABASE_URL 指定开发库。");
const env = resolveLocalRuntimeEnv(loadServerEnv());
if (!env.blobDir) throw new Error("未找到本地素材目录。");
const database = createPostgresPersistence({ databaseUrl });
try {
  const instance = await database.queryOne<{
    id: string;
    last_data_dir: string | null;
  }>("select id, last_data_dir from public.local_instances where singleton");
  if (!instance) throw new Error("开发库尚未初始化本地实例。");
  const dataDir = await realpath(env.desktopDataDir);
  if (
    instance.last_data_dir === null
      ? !process.env.KENFUTWORK_DATA_DIR?.trim()
      : instance.last_data_dir !== dataDir
  ) {
    throw new Error("请用 KENFUTWORK_DATA_DIR 指定开发库对应的数据目录。");
  }
  const localInstance = createLocalInstanceService({
    repository: createLocalInstanceRepository(database),
    dataDir,
  });
  const actor = await localInstance.serviceActor();
  if (actor.instanceId !== instance.id) throw new Error("开发库实例已变更。");
  const blob = createLocalFsBlobStore({
    rootDir: env.blobDir,
    publicBaseUrl:
      env.blobPublicBaseUrl ?? `http://127.0.0.1:${env.port}/api/blobs`,
    signingSecret: ensureBlobSigningKey(dataDir),
  });
  const repository = createCanvasRepository(database);
  const projectFiles = createProjectFileService({
    repository: createProjectFileRepository(database),
    localInstance,
    canvases: repository,
    projects: createProjectService({
      blob,
      repository: createProjectRepository(database),
      localInstance,
      sandboxRoot: env.sandboxRoot,
    }),
    executionScopes: createExecutionScopes({
      repository: createScopeRepository(database),
      localInstance,
    }),
  });
  blob.registerNamespace({
    bucket: "project-assets",
    namespace: "project-files",
    provider: projectFiles.namespaceProvider,
    publicRead: false,
  });
  const canvases = await database.forInstance(actor.instanceId).query<{
    id: string;
  }>(
    `select c.id from public.canvases c join public.projects p on p.id = c.project_id
      where p.instance_id = :instance and p.archived_at is null and c.deleted_at is null
        and ('design' = any(p.enabled_modes) or 'flow' = any(p.enabled_modes))
      order by c.id`,
  );
  const services = { repository, localInstance, projectFiles, blob };
  let count = 0;
  for (const canvas of canvases) {
    if (await migrateCanvas(services, actor, canvas.id)) count += 1;
  }
  console.log(`已迁移 ${count} 张画布`);
} finally {
  await database.close();
}
