/**
 * debug 产物清理的选择逻辑与参数解析。
 *
 * 调用链是 `build-debug.yml` → `scripts/cleanup-debug-artifacts.mjs` → `gh api`。
 * 这里用夹具验证纯选择逻辑（不联网，不替换任何实现），并核对工作流与脚本两处口径一致：
 * 触发分支、保留次数的显式传入、debug 产物的名字前缀。
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  DEBUG_ARTIFACT_NAME,
  parseCleanupArgs,
  selectStaleDebugArtifacts,
} from "../scripts/cleanup-debug-artifacts.mjs";

const BASE_TIME = Date.parse("2026-12-17T00:00:00Z");

/** 第 build 次构建的提交号：40 位十六进制，逐次递增。 */
function commitOf(build) {
  return build.toString(16).padStart(40, "0");
}

/**
 * 造第 build 次构建的产物：上传时间在 BASE_TIME 之后第 build 个 10 分钟，
 * 默认 macOS 与 Windows 各一个。`branch` 只是夹具标注，选择逻辑不读它。
 */
function makeBuild(
  build,
  { platforms = ["macos", "windows"], expired = false, branch = "main" } = {},
) {
  const createdAt = new Date(BASE_TIME + build * 10 * 60 * 1000).toISOString();
  return platforms.map((platform, index) => ({
    // 产物 id 全局递增：同一构建里 Windows 晚于 macOS 上传
    id: build * 10 + index + 1,
    name: `kenfutwork-debug-${platform}-${commitOf(build)}`,
    expired,
    created_at: createdAt,
    run: 1000 + build,
    branch,
  }));
}

/** 第 from 到第 to 次构建的全部产物，打乱顺序后返回（清单不保证有序）。 */
function makeBuilds(from, to, options) {
  const artifacts = [];
  for (let build = from; build <= to; build += 1) {
    artifacts.push(...makeBuild(build, options));
  }
  return artifacts.reverse();
}

const namesOf = (artifacts) => artifacts.map((artifact) => artifact.name);
const runsOf = (artifacts) => [
  ...new Set(artifacts.map((artifact) => artifact.run)),
];

test("不足或等于保留次数：一个都不删", () => {
  assert.deepEqual(selectStaleDebugArtifacts([], 10), []);
  assert.deepEqual(selectStaleDebugArtifacts(makeBuilds(1, 9), 10), []);
  assert.deepEqual(selectStaleDebugArtifacts(makeBuilds(1, 10), 10), []);
});

test("超出保留次数：最旧的几次构建连同全部平台产物一起删，按从新到旧返回", () => {
  const stale = selectStaleDebugArtifacts(makeBuilds(1, 13), 10);
  assert.deepEqual(runsOf(stale), [1003, 1002, 1001]);
  assert.deepEqual(namesOf(stale), [
    `kenfutwork-debug-windows-${commitOf(3)}`,
    `kenfutwork-debug-macos-${commitOf(3)}`,
    `kenfutwork-debug-windows-${commitOf(2)}`,
    `kenfutwork-debug-macos-${commitOf(2)}`,
    `kenfutwork-debug-windows-${commitOf(1)}`,
    `kenfutwork-debug-macos-${commitOf(1)}`,
  ]);
});

test("只出了一个平台的构建也算一次", () => {
  const artifacts = [
    ...makeBuilds(1, 9),
    ...makeBuild(10, { platforms: ["macos"] }),
    ...makeBuild(11),
  ];
  // 只剩 macOS 的第 10 次构建占了保留名额，最旧的第 1 次构建被挤出去
  assert.deepEqual(runsOf(selectStaleDebugArtifacts(artifacts, 10)), [1001]);
});

test("所有分支共用一个池子：只看新旧，不按分支各留一份", () => {
  const artifacts = [
    ...makeBuilds(1, 7, { branch: "啃啃在开发" }),
    ...makeBuilds(8, 13, { branch: "main" }),
  ];
  const stale = selectStaleDebugArtifacts(artifacts, 10);
  assert.deepEqual(runsOf(stale), [1003, 1002, 1001]);
  assert.ok(stale.every((artifact) => artifact.branch === "啃啃在开发"));
});

test("release 产物与冒烟日志不计数也不删除", () => {
  // 另造 15 次比 debug 构建更新的「构建」：一半是 rc 档的安装包，一半是冒烟日志
  const others = (offset, nameOf) =>
    makeBuilds(1, 15).map((artifact) => ({
      ...artifact,
      id: artifact.id + offset,
      run: artifact.run + offset,
      name: nameOf(artifact),
    }));
  const artifacts = [
    ...makeBuilds(1, 3),
    ...others(1000, (artifact) => artifact.name.replace("-debug", "")),
    ...others(2000, (artifact) => `smoke-server-log-macos-${artifact.run}-1`),
  ];
  // 这 30 条若被计数，三次 debug 构建会全部落到保留线以外
  const stale = selectStaleDebugArtifacts(artifacts, 2);
  assert.deepEqual(namesOf(stale), namesOf(makeBuild(1)).reverse());
});

test("过期产物不计数也不删除", () => {
  const artifacts = [
    ...makeBuilds(1, 3, { expired: true }),
    ...makeBuilds(4, 12),
  ];
  // 未过期的只有 9 次构建，够不上保留次数
  assert.deepEqual(selectStaleDebugArtifacts(artifacts, 10), []);
  const stale = selectStaleDebugArtifacts(artifacts, 5);
  assert.deepEqual(runsOf(stale), [1007, 1006, 1005, 1004]);
});

test("新旧按产物上传时间判定，不看运行编号", () => {
  // 运行编号 900 是早先发起、后来重跑的一次构建，产物比运行编号 1200 的还新
  const rerun = makeBuild(1).map((artifact) => ({
    ...artifact,
    run: 900,
    created_at: new Date(BASE_TIME + 20 * 60 * 1000).toISOString(),
  }));
  const older = makeBuild(2).map((artifact) => ({
    ...artifact,
    run: 1200,
    created_at: new Date(BASE_TIME + 10 * 60 * 1000).toISOString(),
  }));
  const stale = selectStaleDebugArtifacts([...older, ...rerun], 1);
  assert.deepEqual(runsOf(stale), [1200]);
});

test("同一时刻上传：产物 id 大的一次算更新", () => {
  const sameTime = "2026-12-17T01:00:00Z";
  const artifacts = [
    ...makeBuild(1).map((artifact) => ({ ...artifact, created_at: sameTime })),
    ...makeBuild(2).map((artifact) => ({ ...artifact, created_at: sameTime })),
  ];
  assert.deepEqual(runsOf(selectStaleDebugArtifacts(artifacts, 1)), [1001]);
});

test("顺序重放：删完再选一次为空", () => {
  const artifacts = makeBuilds(1, 13);
  const staleIds = new Set(
    selectStaleDebugArtifacts(artifacts, 10).map((artifact) => artifact.id),
  );
  const remaining = artifacts.filter((artifact) => !staleIds.has(artifact.id));
  assert.equal(remaining.length, 20);
  assert.deepEqual(selectStaleDebugArtifacts(remaining, 10), []);
});

test("keep 非法值直接报错", () => {
  for (const keep of [0, -1, 1.5, Number.NaN, "10", undefined]) {
    assert.throws(
      () => selectStaleDebugArtifacts(makeBuilds(1, 12), keep),
      /keep 必须是 1 以上的整数/,
      `keep=${String(keep)} 应当报错`,
    );
  }
});

test("参数解析：两种写法、试运行开关、缺值与非法值都报错", () => {
  assert.deepEqual(parseCleanupArgs(["--repo", "o/r", "--keep", "10"]), {
    keep: 10,
    repo: "o/r",
    dryRun: false,
  });
  assert.deepEqual(
    parseCleanupArgs(["--keep=3", "--repo=IsKenKenYa/KenFutWork", "--dry-run"]),
    { keep: 3, repo: "IsKenKenYa/KenFutWork", dryRun: true },
  );

  const rejects = (argv, message) =>
    assert.throws(() => parseCleanupArgs(argv), message);
  rejects([], /--keep 必须是 1 以上的整数/);
  rejects(["--repo", "o/r"], /--keep 必须是 1 以上的整数/);
  rejects(["--keep", "0", "--repo", "o/r"], /--keep 必须是 1 以上的整数/);
  rejects(["--keep", "1.5", "--repo", "o/r"], /--keep 必须是 1 以上的整数/);
  rejects(["--keep", "--repo", "o/r"], /--keep 后面要跟一个值/);
  rejects(["--keep", "10"], /--repo 要写成 owner\/repo/);
  rejects(["--keep", "10", "--repo", "o"], /--repo 要写成 owner\/repo/);
  rejects(["--keep", "10", "--repo", "o/r?x=1"], /--repo 要写成 owner\/repo/);
  rejects(
    ["--keep", "10", "--repo", "o/r", "--force"],
    /不认识的参数：--force/,
  );
});

test("出包工作流：两个分支的非 tag 推送都触发，清理步骤显式给出保留次数", async () => {
  const cd = await readFile(".github/workflows/build-debug.yml", "utf8");
  // 只取 `push:` 段：段内各行至少比 `push:` 行多缩进一级，同级的手动触发段不在内
  const pushBlock =
    /^([ \t]*)push:\n((?:\1[ \t]+[^\n]*\n?)*)/m.exec(cd)?.[2] ?? "";
  assert.match(pushBlock, /^[ \t]+- main$/m, "main 的推送要触发");
  assert.match(pushBlock, /^[ \t]+- 啃啃在开发$/m, "啃啃在开发 的推送要触发");
  // tag 推送归 release.yml：这里一旦出现 tags 过滤，release 构建也会被当成 debug 构建
  assert.doesNotMatch(pushBlock, /tags:/);
  assert.match(
    cd,
    /node scripts\/cleanup-debug-artifacts\.mjs[^\n]*--keep \d+/,
    "清理步骤要调用脚本并显式传入保留次数",
  );
});

test("debug 产物的名字前缀：出包实现与清理脚本同一口径", async () => {
  const reusable = await readFile(
    ".github/workflows/_package-platform.yml",
    "utf8",
  );
  // 用正则逐段核对产物名表达式：写成含 ${{ 的字面量会被 Biome 当成模板字符串的占位符
  const nameExpression =
    /^ +name: \$\{\{ inputs\.channel == 'debug' && 'kenfutwork-debug' \|\| 'kenfutwork' \}\}-\$\{\{ inputs\.platform \}\}-\$\{\{ github\.sha \}\}$/m;
  assert.match(
    reusable,
    nameExpression,
    "出包实现的产物名改了写法时，要同步改 cleanup-debug-artifacts.mjs 的匹配规则",
  );

  const sha = commitOf(7);
  assert.ok(DEBUG_ARTIFACT_NAME.test(`kenfutwork-debug-macos-${sha}`));
  assert.ok(DEBUG_ARTIFACT_NAME.test(`kenfutwork-debug-windows-${sha}`));
  // rc 档（release.yml 与手动 rc）的产物名不带 debug 段，不参与清理
  assert.ok(!DEBUG_ARTIFACT_NAME.test(`kenfutwork-macos-${sha}`));
  assert.ok(!DEBUG_ARTIFACT_NAME.test(`kenfutwork-windows-${sha}`));
  assert.ok(!DEBUG_ARTIFACT_NAME.test("smoke-server-log-macos-1-1"));
});
