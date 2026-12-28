import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  acquireLauncherLock,
  buildCuaDriver,
  buildSourceArtifacts,
  freePort,
  isSourceDevelopmentLaunch,
  stageWebAssets,
} from "./dev-macos.mjs";

const exec = promisify(execFile);

test("桌面生产打包等待 Web 与原 Code UI 产物完成", async () => {
  const { stdout } = await exec(
    "pnpm",
    [
      "--reporter=silent",
      "exec",
      "turbo",
      "run",
      "build",
      "--filter=@kenfutwork/desktop",
      "--dry=json",
    ],
    { cwd: new URL("../../../", import.meta.url) },
  );
  const graph = JSON.parse(stdout);
  const tasks = new Map(graph.tasks.map((task) => [task.taskId, task]));
  const prerequisites = new Set();
  const pending = ["@kenfutwork/desktop#build"];
  while (pending.length > 0) {
    const taskId = pending.pop();
    if (prerequisites.has(taskId)) continue;
    prerequisites.add(taskId);
    const task = tasks.get(taskId);
    assert.ok(task, `构建图缺少 ${taskId}`);
    pending.push(...task.dependencies);
  }
  assert.ok(prerequisites.has("@kenfutwork/web#build"));
  assert.ok(prerequisites.has("@zcode/ui#build"));
});

test("桌面源码启动按依赖图重建宿主与服务端协议，先于界面构建", async () => {
  const commands = [];
  buildSourceArtifacts((program, args) => commands.push({ program, args }));
  const workspaceBuild = commands.find(({ args }) => args.includes("turbo"));
  assert.ok(workspaceBuild, "桌面启动必须使用workspace依赖图，而非只编译叶包");
  const { stdout } = await exec(workspaceBuild.program, [
    "--reporter=silent",
    ...workspaceBuild.args,
    "--dry=json",
  ]);
  const graph = JSON.parse(stdout);
  const tasks = new Map(graph.tasks.map((task) => [task.taskId, task]));
  const host = tasks.get("@zcode/ui#build");
  const controller = tasks.get("@zcode/window-controller#build");
  assert.ok(host && controller, "启动需同时构建界面与服务端宿主协议");
  assert.ok(
    tasks.has("@kenfutwork/shared#build"),
    "启动需同步构建跨端共享协议包 @kenfutwork/shared",
  );
  for (const dependency of [
    "@kenfut/canvas",
    "@kenfut/canvas-previs3d",
    "@kenfutwork/ui",
  ]) {
    assert.ok(
      tasks.has(`${dependency}#build`),
      `启动缺少界面依赖 ${dependency}`,
    );
  }
  assert.ok(!tasks.has("@kenfutwork/web#build"), "开发服务按需编译页面");
  for (const dependency of ["@zcode/shared#build", "@zcode/services#build"]) {
    assert.ok(tasks.has(dependency), `缺少协议依赖 ${dependency}`);
    assert.ok(host.dependencies.includes(dependency));
    assert.ok(controller.dependencies.includes(dependency));
  }
});

test("macOS 源码启动准备 Web 图标与 PDF CMap 资源", () => {
  const commands = [];
  stageWebAssets((program, args) => commands.push({ program, args }));
  assert.equal(commands.length, 1);
  assert.equal(commands[0].program, "node");
  assert.ok(commands[0].args[0].endsWith("scripts/stage-web-assets.mjs"));
});

test("开发入口锁只允许一个持有者，空锁不抢占，退出遗留锁可恢复", async () => {
  const root = await mkdtemp(join(tmpdir(), "kfw-launcher-lock-"));
  const path = join(root, "launcher.json");
  try {
    const acquired = await Promise.all([
      acquireLauncherLock(path),
      acquireLauncherLock(path),
    ]);
    assert.equal(acquired.filter(Boolean).length, 1);
    assert.equal(await acquireLauncherLock(path), false);
    assert.equal(JSON.parse(await readFile(path, "utf8")).pid, process.pid);
    await writeFile(path, "");
    assert.equal(await acquireLauncherLock(path), false);
    const { stdout } = await exec(process.execPath, [
      "-e",
      "process.stdout.write(String(process.pid))",
    ]);
    await writeFile(path, JSON.stringify({ pid: Number(stdout) }));
    assert.equal(await acquireLauncherLock(path), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("系统重开丢失源码启动参数时不能当成现有开发实例复用", () => {
  assert.equal(
    isSourceDevelopmentLaunch(
      "/repo/KenFutWork.app/Contents/MacOS/kenfutwork-desktop",
    ),
    false,
  );
  assert.equal(
    isSourceDevelopmentLaunch(
      "app KENFUTWORK_DESKTOP_WEB_URL=http://127.0.0.1:3400 KENFUTWORK_SERVER_PORT=3301",
    ),
    true,
  );
  assert.equal(
    isSourceDevelopmentLaunch(
      "app KENFUTWORK_DESKTOP_WEB_URL=http://127.0.0.1:3400",
    ),
    false,
  );
});

test("macOS开发入口跳过占用端口并保留原服务", async () => {
  const occupied = createServer((_request, response) => response.end("原服务"));
  occupied.listen(0);
  await once(occupied, "listening");
  try {
    const port = occupied.address().port;
    const selected = await freePort(port, port);
    assert.notEqual(selected, port);
    assert.equal(
      await (await fetch(`http://127.0.0.1:${port}`)).text(),
      "原服务",
    );
  } finally {
    occupied.close();
    await once(occupied, "close");
  }
});

test("桌面回环探活直接到达本机服务，不向环境代理发送请求", {
  skip: process.platform === "win32",
}, async () => {
  const script = await readFile(new URL("../dev.sh", import.meta.url), "utf8");
  const declaration = script.match(/^port_up\(\) \{[^\n]+\}$/m)?.[0];
  assert.ok(declaration, "真实开发入口需要回环探活函数");
  let targetRequests = 0;
  let proxyRequests = 0;
  const target = createServer((_request, response) => {
    targetRequests += 1;
    response.end("本机服务已就绪");
  });
  const proxy = createServer((_request, response) => {
    proxyRequests += 1;
    response.writeHead(502).end("不能代理桌面回环服务");
  });
  try {
    target.listen(0, "127.0.0.1");
    proxy.listen(0, "127.0.0.1");
    await Promise.all([once(target, "listening"), once(proxy, "listening")]);
    const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
    await exec(
      "bash",
      ["-c", `${declaration}\nport_up ${target.address().port}`],
      {
        timeout: 5_000,
        env: {
          ...process.env,
          http_proxy: proxyUrl,
          HTTP_PROXY: proxyUrl,
          no_proxy: "",
          NO_PROXY: "",
          all_proxy: "",
          ALL_PROXY: "",
        },
      },
    );
    assert.equal(targetRequests, 1);
    assert.equal(proxyRequests, 0);
  } finally {
    await Promise.all(
      [target, proxy].map(
        (server) =>
          new Promise((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
          }),
      ),
    );
  }
});

test("buildCuaDriver 缓存命中时跳过 cargo 与进程终止，状态损坏或源码改动时停进程后重建", async () => {
  const root = await mkdtemp(join(tmpdir(), "kfw-build-cua-driver-"));
  const repoRoot = join(root, "repo");
  const stateRoot = join(root, "state");
  const write = async (relPath, content) => {
    const abs = join(repoRoot, relPath);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content);
  };
  try {
    await write("apps/cua-driver/Cargo.toml", "[workspace]\n");
    await write(
      "apps/cua-driver/crates/cua-driver/src/main.rs",
      "fn main() {}\n",
    );
    await write("apps/desktop/scripts/cua-helper-app.mjs", "// script\n");
    await write("apps/desktop/src-tauri/icons/icon.icns", "icns");
    const stampPath = join(stateRoot, "cua-helper.json");
    await write("apps/cua-driver/target/debug/cua-driver", "bin");
    let cargoRuns = 0;
    let helperBuilds = 0;
    let verifyPass = true;
    let signIdentity = "-";
    let runningPids = ["51001"];
    const events = [];

    const opts = {
      repoRoot,
      stateRoot,
      resolveSignIdentity: () => signIdentity,
      verifyBundle: () => verifyPass,
      findProcessIds: () => runningPids,
      killProcess: (pid, signal) => {
        events.push(`kill:${pid}:${signal}`);
        runningPids = [];
      },
      runCommand: (program, args) => {
        cargoRuns += 1;
        events.push(`cargo:${program}:${args.at(-1)}`);
      },
      buildHelper: ({ outDir }) => {
        helperBuilds += 1;
        events.push(`helper:${helperBuilds}`);
        const appPath = join(outDir, "KenFutWork Computer Use Dev.app");
        const executablePath = join(appPath, "Contents", "MacOS", "cua-driver");
        mkdirSync(dirname(executablePath), { recursive: true });
        writeFileSync(executablePath, `bin-${helperBuilds}`);
        chmodSync(executablePath, 0o755);
        return {
          bundleName: "KenFutWork Computer Use Dev.app",
          displayName: "KenFutWork Computer Use Dev",
          bundleId: "com.kenfutwork.cua-helper.dev",
          executableName: "cua-driver",
          appPath,
          executablePath,
        };
      },
    };

    // 1. 首次运行（无 cua-helper.json）：触发 cargo + 先停旧进程 + 重建 helper。
    const firstExe = await buildCuaDriver(opts);
    assert.equal(cargoRuns, 1);
    assert.equal(helperBuilds, 1);
    assert.deepEqual(events, [
      "cargo:cargo:cua-driver",
      "kill:51001:SIGTERM",
      "helper:1",
    ]);
    const stamp = JSON.parse(await readFile(stampPath, "utf8"));
    assert.equal(stamp.executablePath, firstExe);

    // 2. 二次运行（无改动，有在跑进程）：缓存命中，绝不触发 cargo、kill 或 buildHelper。
    runningPids = ["51002"];
    await write(".git/HEAD", "999999\n");
    const secondExe = await buildCuaDriver(opts);
    assert.equal(secondExe, firstExe);
    assert.equal(cargoRuns, 1);
    assert.equal(helperBuilds, 1);
    assert.equal(events.length, 3);

    // 3. 签名校验失败或邮戳损坏：停掉旧进程后重编译并更新邮戳。
    verifyPass = false;
    await assert.rejects(() => buildCuaDriver(opts), /签名验证失败/u);
    assert.equal(cargoRuns, 2);
    assert.equal(helperBuilds, 2);
    assert.equal(events.includes("kill:51002:SIGTERM"), true);

    // 4. 切换签名身份后恢复校验通过：更新到新签名身份。
    verifyPass = true;
    signIdentity = "AABBCCDDEEFF00112233445566778899AABBCCDD";
    await buildCuaDriver(opts);
    assert.equal(cargoRuns, 3);
    assert.equal(helperBuilds, 3);
    const updatedStamp = JSON.parse(await readFile(stampPath, "utf8"));
    assert.equal(updatedStamp.signIdentity, signIdentity);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
