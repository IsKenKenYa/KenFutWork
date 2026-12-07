import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildCuaHelperApp } from "../../../../desktop/scripts/cua-helper-app.mjs";
import {
  resolveCuaDriverBinary,
  resolveCuaDriverEndpoint,
} from "./cua-driver-location.js";
import { CuaDriverManager } from "./cua-driver-manager.js";
import { createCuaDriverExecutor } from "./executor-cua-driver.js";

const resolved = resolveCuaDriverBinary();
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("cua-driver 真实进程执行集成验证", () => {
  it.skipIf(!resolved.available)(
    "启动嵌入式 cua-driver 并完成 listApps / listWindows / listDisplays / accessStatus",
    async () => {
      if (!resolved.available) return;
      const dataDir = mkdtempSync(join(tmpdir(), "kfw-cua-int-"));
      tempDirs.push(dataDir);
      const manager = new CuaDriverManager({
        binaryPath: resolved.binaryPath,
        endpoint: resolveCuaDriverEndpoint(dataDir),
        overlayStateFile: join(dataDir, "overlay.json"),
      });
      const executor = createCuaDriverExecutor({
        manager,
        ownsManager: true,
      });

      try {
        const controller = new AbortController();
        const op = {
          signal: controller.signal,
          sessionId: "integration-smoke",
        };
        const access = await executor.accessStatus(op);
        expect(["granted", "denied", "not_determined"]).toContain(
          access.accessibility,
        );
        expect(["granted", "denied", "not_determined"]).toContain(
          access.screen,
        );

        const apps = await executor.listApps(op);
        expect(Array.isArray(apps)).toBe(true);
        expect(apps.length).toBeGreaterThan(0);

        const displays = await executor.listDisplays?.(op);
        expect(displays?.length ?? 0).toBeGreaterThan(0);
        expect(displays?.[0]?.bounds[2]).toBeGreaterThan(0);

        const windows = await executor.listWindows({}, op);
        expect(Array.isArray(windows)).toBe(true);

        await Promise.all([
          manager.updateConfig({ overlayEnabled: false }),
          manager.updateConfig({ fastPath: "guard" }),
        ]);
        expect(manager.isOverlayEnabled).toBe(false);
        expect(manager.currentConfig.fastPath).toBe("guard");
        const liveAfterUpdate = await manager.getConfig({ live: true });
        expect(liveAfterUpdate.overlayEnabled).toBe(false);
        expect(liveAfterUpdate.fastPath).toBe("guard");

        const resetConfig = await manager.updateConfig({ resetDefaults: true });
        expect(resetConfig.overlayEnabled).toBe(true);
        expect(resetConfig.fastPath).toBe("off");
        const liveAfterReset = await manager.getConfig({ live: true });
        expect(liveAfterReset.overlayEnabled).toBe(true);
        expect(liveAfterReset.fastPath).toBe("off");
      } finally {
        await executor.stop();
      }
    },
  );

  it.skipIf(!resolved.available || process.platform !== "darwin")(
    "macOS 通过独立 Helper .app 启动时归属为 driver-daemon 并完成停机清理",
    async () => {
      if (!resolved.available || process.platform !== "darwin") return;
      const workDir = mkdtempSync(join(tmpdir(), "kfw-cua-app-int-"));
      tempDirs.push(workDir);
      const built = buildCuaHelperApp({
        binaryPath: resolved.binaryPath,
        outDir: workDir,
        dev: true,
      });
      const dataDir = join(workDir, "data");
      const manager = new CuaDriverManager({
        binaryPath: built.executablePath,
        helperAppPath: built.appPath,
        endpoint: resolveCuaDriverEndpoint(dataDir, "darwin"),
      });
      try {
        const meta = await manager.start();
        expect(meta.embedded).toBe(false);
        expect(meta.pid).toBeGreaterThan(1);
        expect(manager.isStandaloneHelperApp).toBe(true);
        expect(manager.isRunning).toBe(true);

        const raw = await manager.call("check_permissions", { prompt: false });
        const source = raw.structuredContent?.source as
          | Record<string, unknown>
          | undefined;
        expect(source?.attribution).toBe("driver-daemon");
        expect(source?.bundle_id).toBe("com.kenfutwork.cua-helper.dev");
        expect(String(source?.responsible_executable ?? "")).toContain(
          "KenFutWork Computer Use Dev.app/Contents/MacOS/cua-driver",
        );
      } finally {
        await manager.close();
      }
      expect(manager.isRunning).toBe(false);
    },
  );
});
