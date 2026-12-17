#!/usr/bin/env node
/**
 * 清理 debug 档的安装包产物：所有分支合计只留最近 N 次构建，其余删除。
 *
 * 调用方是 `build-debug.yml` 的「清理旧产物」job：push 到 main 与 啃啃在开发 的非 tag 提交
 * 都会出 debug 包，而 Actions 产物只有按天计的保留期，没有「只留最近 N 次」的设置，
 * 所以每次出包后按次清一次。
 *
 * 口径：
 *   - 只认 debug 档的安装包产物，名字形如 `kenfutwork-debug-<平台>-<提交号>`（由
 *     `_package-platform.yml` 的「上传安装包与清单」在 `channel=debug` 时生成）。
 *     release 档的 `kenfutwork-<平台>-<提交号>` 与冒烟日志不在清理范围内。
 *   - 「一次构建」是一个 workflow run（`workflow_run.id`），macOS 与 Windows 的产物同属一次。
 *   - 新旧按产物的 `created_at` 判定，所有分支放进同一个池子排序。
 *   - 已过期的产物（`expired=true`）不计数，也不必再删。
 *
 * 用法：
 *   GH_TOKEN=<令牌> node scripts/cleanup-debug-artifacts.mjs --repo <owner>/<repo> --keep 10 [--dry-run]
 *
 * `--keep` 没有默认值：保留次数由调用方显式给出，漏写直接报错。
 * 选择逻辑 `selectStaleDebugArtifacts` 是纯函数，由 `tests/cleanup-debug-artifacts.test.mjs`
 * 用夹具验证；列出与删除经 `gh api` 走 GitHub REST，令牌需要 `actions: write`。
 */
import { spawnSync } from "node:child_process";
import process from "node:process";
import { pathToFileURL } from "node:url";

/** debug 档安装包产物的名字：与 `_package-platform.yml` 上传步骤的命名同一口径。 */
export const DEBUG_ARTIFACT_NAME =
  /^kenfutwork-debug-(?:macos|windows)-[0-9a-f]{40}$/;

// REST 的 per_page 上限是 100，翻页由 gh 的 --paginate 完成。
const LIST_PAGE_SIZE = 100;
// gh 的输出上限：产物多时清单很长，默认的 1MB 可能把输出截断成半行 JSON。
const GH_OUTPUT_LIMIT = 64 * 1024 * 1024;

/**
 * 解析命令行参数。`--keep` 与 `--repo` 支持空格与等号两种写法。
 * @returns {{ keep: number, repo: string, dryRun: boolean }}
 */
export function parseCleanupArgs(argv) {
  const values = { keep: null, repo: null };
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const inline = /^--(keep|repo)=(.*)$/.exec(arg);
    if (inline) {
      values[inline[1]] = inline[2];
      continue;
    }
    if (arg === "--keep" || arg === "--repo") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${arg} 后面要跟一个值`);
      }
      values[arg.slice(2)] = value;
      index += 1;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    throw new Error(`不认识的参数：${arg}`);
  }
  if (!/^[1-9]\d*$/.test(values.keep ?? "")) {
    throw new Error("--keep 必须是 1 以上的整数");
  }
  // 仓库路径会拼进请求地址，只放行 owner/repo 形态，排除斜杠与查询符。
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(values.repo ?? "")) {
    throw new Error("--repo 要写成 owner/repo");
  }
  return { keep: Number(values.keep), repo: values.repo, dryRun };
}

/** 未过期的 debug 安装包产物，按从新到旧排列（同一时刻按产物 id 从大到小）。 */
function sortDebugArtifactsNewestFirst(artifacts) {
  return artifacts
    .filter(
      (artifact) =>
        DEBUG_ARTIFACT_NAME.test(artifact.name) && !artifact.expired,
    )
    .sort(
      (a, b) =>
        Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id,
    );
}

/**
 * 从仓库的全部产物里挑出该删除的 debug 安装包产物。
 *
 * @param {Array<{ id: number, name: string, expired: boolean, created_at: string, run: number }>} artifacts
 *   `gh api` 清单逐条投影后的产物。
 * @param {number} keep 要保留的最近构建次数。
 * @returns 同形状的数组，按从新到旧排列。
 */
export function selectStaleDebugArtifacts(artifacts, keep) {
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error(`keep 必须是 1 以上的整数，收到 ${keep}`);
  }
  const newestFirst = sortDebugArtifactsNewestFirst(artifacts);
  const keptRuns = new Set();
  for (const artifact of newestFirst) {
    if (keptRuns.size < keep) keptRuns.add(artifact.run);
  }
  return newestFirst.filter((artifact) => !keptRuns.has(artifact.run));
}

/** 跑一次 gh；非 0 退出时带着 gh 的原始报错抛出，不吞。 */
function runGh(args, failure) {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    maxBuffer: GH_OUTPUT_LIMIT,
  });
  if (result.error) {
    throw new Error(
      result.error.code === "ENOENT"
        ? "没有找到 gh 命令：本脚本经 GitHub CLI 访问 REST 接口"
        : result.error.message,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `${failure}（gh 退出码 ${result.status}）：${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

/** 列出仓库的全部产物，每条只留选择逻辑要用的五个字段。 */
function listArtifacts(repo) {
  const stdout = runGh(
    [
      "api",
      "--paginate",
      `repos/${repo}/actions/artifacts?per_page=${LIST_PAGE_SIZE}`,
      "--jq",
      ".artifacts[] | { id: .id, name: .name, expired: .expired, created_at: .created_at, run: .workflow_run.id } | @json",
    ],
    "列出产物失败",
  );
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

function deleteArtifact(repo, artifactId) {
  runGh(
    [
      "api",
      "--method",
      "DELETE",
      `repos/${repo}/actions/artifacts/${artifactId}`,
    ],
    `删除产物 ${artifactId} 失败`,
  );
}

function main() {
  const { keep, repo, dryRun } = parseCleanupArgs(process.argv.slice(2));
  const artifacts = listArtifacts(repo);
  const newestFirst = sortDebugArtifactsNewestFirst(artifacts);
  const stale = selectStaleDebugArtifacts(artifacts, keep);
  const buildCount = new Set(newestFirst.map((artifact) => artifact.run)).size;
  console.log(
    `debug 安装包产物 ${newestFirst.length} 个，分属 ${buildCount} 次构建；保留最近 ${keep} 次。`,
  );
  if (stale.length === 0) {
    console.log("没有需要清理的产物。");
    return;
  }
  for (const artifact of stale) {
    console.log(`· 待删除 ${artifact.name}（${artifact.created_at}）`);
  }
  if (dryRun) {
    console.log("试运行：没有删除任何产物。");
    return;
  }
  for (const artifact of stale) {
    deleteArtifact(repo, artifact.id);
  }
  console.log(`已删除 ${stale.length} 个产物。`);
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main();
}
