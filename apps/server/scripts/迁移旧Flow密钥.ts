// 首次启动服务前执行，仅导入旧版 Dify 单密钥。参数为旧配置文件和应用数据目录的绝对路径。
// pnpm --filter @kenfutwork/server exec tsx scripts/迁移旧Flow密钥.ts /path/to/old.env /path/to/data
import { link, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import {
  flowRuntimeDir,
  loadOrCreateFlowManagedConfig,
  parseConfig,
  writeFlowManagedConfig,
} from "../src/features/flow/runtime.js";

const [source, dataDir] = process.argv.slice(2);
if (!source || !dataDir)
  throw new Error(
    "请在首次启动服务前指定旧配置文件和应用数据目录，仅导入旧版 Dify 单密钥。",
  );
const encryptionSecret = parseEnv(
  await readFile(source, "utf8"),
).DIFY_KEY_ENCRYPTION_SECRET?.trim();
// 与 Flow 网关 environment.validation.ts 的密钥长度和示例值规则一致。
if (
  !encryptionSecret ||
  encryptionSecret.length < 32 ||
  /change-me|replace-with|x{6,}|your[-_ ]?(key|secret|password)/i.test(
    encryptionSecret,
  )
)
  throw new Error("旧配置中缺少有效的 Dify 密钥，请检查所选文件。");

const directory = flowRuntimeDir(dataDir);
const target = join(directory, "flow-runtime.json");
await mkdir(directory, { recursive: true });
const temporary = await mkdtemp(join(directory, ".import-"));
try {
  const config = loadOrCreateFlowManagedConfig({ dataDir: temporary });
  writeFlowManagedConfig(temporary, { ...config, encryptionSecret });
  try {
    await link(join(flowRuntimeDir(temporary), "flow-runtime.json"), target);
    console.log("已导入旧 Dify 密钥");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (parseConfig(target)?.encryptionSecret !== encryptionSecret)
      throw new Error("已有 Flow 配置，请核对应用数据目录。");
    console.log("旧 Dify 密钥已导入");
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
