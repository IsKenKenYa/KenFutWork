import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import { createTemporaryPostgres } from "../task-work/test-postgres.js";
import { freePort } from "./runtime.fixture.js";
import {
  createFlowStackSupervisor,
  flowGatewayUrl,
  flowRuntimeDir,
  loadOrCreateFlowManagedConfig,
} from "./runtime.js";

// Flow 会创建固定名称的数据库，只在独立的临时集群运行。
it.skipIf(
  process.env.KENFUTWORK_LOCAL_ROOT_PG_TEST !== "1" ||
    process.env.KENFUTWORK_PERSISTENCE_TEST_PG === "1",
)("网关缺少依赖时，旧日志不会改变当前密钥", async () => {
  const database = await createTemporaryPostgres();
  onTestFinished(() => database.close());
  const dataDir = join(database.directory, "data");
  const flowDir = join(database.directory, "bundle");
  const runtime = flowRuntimeDir(dataDir);
  const config = loadOrCreateFlowManagedConfig({
    dataDir,
    preferredGatewayPort: await freePort(),
    preferredFrontendPort: await freePort(),
  });
  const frontend = join(flowDir, "frontend", "dist");
  await mkdir(frontend, { recursive: true });
  await writeFile(join(frontend, "index.html"), "<html></html>");
  await writeFile(
    join(runtime, "frontend-build.json"),
    JSON.stringify({ gatewayUrl: flowGatewayUrl(config.gatewayPort) }),
  );
  await writeFile(
    join(flowDir, ".env"),
    `DIFY_KEY_ENCRYPTION_SECRET=${randomUUID()}`,
  );
  await writeFile(join(runtime, "gateway.log"), "无法解密已保存的 Dify 凭据\n");
  const supervisor = createFlowStackSupervisor({
    dataDir,
    flowDir,
    databaseUrl: database.connectionString,
    serverPort: 3001,
    webOrigin: "http://localhost:3000",
  });
  onTestFinished(() => supervisor.stop());
  await supervisor.ensure();
  expect(supervisor.snapshot()).toMatchObject({
    state: "error",
    detail: expect.stringContaining("网关依赖未安装"),
  });
  const current = loadOrCreateFlowManagedConfig({ dataDir });
  expect(current.encryptionSecret === config.encryptionSecret).toBe(true);
  for (const file of supervisor.gatewayEnvFiles()) {
    const env = parseEnv(await readFile(file, "utf8"));
    expect(env.DIFY_KEY_ENCRYPTION_SECRET === config.encryptionSecret).toBe(
      true,
    );
    expect(
      env.MEDIA_CREDENTIAL_ENCRYPTION_SECRET === config.encryptionSecret,
    ).toBe(true);
  }
});
