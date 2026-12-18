import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { runtimeLayout } from "../../desktop/runtimes.js";
import { MediaDriverRegistryError } from "./errors.js";
import { resolveMediaDriverSandbox } from "./runner.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const SOURCE_WORKER = fileURLToPath(
  new URL("./sandbox-worker.mjs", import.meta.url),
);

function tempRoot(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(root);
  return root;
}

/** 造发布包里的随包 Node：<root>/runtime/node/…（probe 文件必须有，否则视为未捆绑）。 */
function writeBundledNode(root: string) {
  const node = runtimeLayout("node", process.platform);
  const bin = join(root, "runtime", node.dir, node.bin);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, node.probe), "");
  return join(bin, node.probe);
}

/** 造发布包里的 worker 副本：<root>/process-helper/sandbox-worker.mjs。 */
function writePackagedWorker(root: string) {
  const helper = join(root, "process-helper");
  mkdirSync(helper);
  const worker = join(helper, "sandbox-worker.mjs");
  writeFileSync(worker, "");
  return worker;
}

/** 断言「缺少沙箱脚本」的拒绝形态，并返回错误原文。 */
function captureStorageError(
  input: Parameters<typeof resolveMediaDriverSandbox>[0],
) {
  try {
    resolveMediaDriverSandbox(input);
  } catch (error) {
    expect(error).toBeInstanceOf(MediaDriverRegistryError);
    const failure = error as MediaDriverRegistryError;
    expect(failure.code).toBe("media_driver_storage_error");
    expect(failure.statusCode).toBe(503);
    return failure.message;
  }
  throw new Error("缺少沙箱脚本时没有报错。");
}

it("发布包布局：worker 取 process-helper 下的副本，Node 取随包 runtime/node", () => {
  const root = tempRoot("kfw-media-driver-bundle-");
  const worker = writePackagedWorker(root);
  const nodePath = writeBundledNode(root);
  const resolved = resolveMediaDriverSandbox({
    resourceRoot: root,
    env: {},
    // 源码位置的脚本在开发机上确实存在：打包态必须优先随包副本。
    sourceWorkerPath: SOURCE_WORKER,
  });
  expect(resolved).toEqual({ nodePath, workerPath: worker });
});

it("发布包没有 worker 副本时取源码位置的脚本", () => {
  const root = tempRoot("kfw-media-driver-no-worker-");
  const nodePath = writeBundledNode(root);
  const resolved = resolveMediaDriverSandbox({
    resourceRoot: root,
    env: {},
    sourceWorkerPath: SOURCE_WORKER,
  });
  expect(resolved).toEqual({ nodePath, workerPath: SOURCE_WORKER });
});

it("源码环境（未捆绑 Node）用当前 Node 与源码位置的脚本", () => {
  const resolved = resolveMediaDriverSandbox({
    resourceRoot: tempRoot("kfw-media-driver-source-"),
    env: {},
    sourceWorkerPath: SOURCE_WORKER,
  });
  expect(resolved).toEqual({
    nodePath: process.execPath,
    workerPath: SOURCE_WORKER,
  });
});

it("随包副本与源码位置都没有脚本时拒绝执行并说明处理方法", () => {
  const root = tempRoot("kfw-media-driver-missing-");
  const message = captureStorageError({ resourceRoot: root, env: {} });
  expect(message).toContain("重新安装");
});

it("源码位置指向不存在的文件时同样拒绝执行", () => {
  const root = tempRoot("kfw-media-driver-stale-");
  captureStorageError({
    resourceRoot: root,
    env: {},
    sourceWorkerPath: join(root, "missing", "sandbox-worker.mjs"),
  });
});
