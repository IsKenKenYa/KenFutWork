import { describe, expect, it } from "vitest";
import type { CodeUiHostRpcContext } from "../code-ui/host-rpc-handler.js";
import {
  createCuaDriverOverlayRpc,
  createCuaDriverPermissionRequestRpc,
  createCuaDriverPermissionRpc,
  createCuaDriverRestartRpc,
} from "./cua-driver-permission-rpc.js";

const CONTEXT = {} as CodeUiHostRpcContext;
const ACTOR = {} as never;

describe("cua-driver 权限宿主 RPC", () => {
  it("插件门禁失败时状态、重启与权限请求均如实不可用", async () => {
    const gate = async () => ({
      ok: false as const,
      message: "Computer Use 插件未安装",
    });
    const driver = () => ({ available: false as const, reason: "未启用" });

    expect(
      await createCuaDriverPermissionRpc({ gate, driver }).call(
        ACTOR,
        [],
        CONTEXT,
      ),
    ).toEqual({
      available: false,
      reason: "Computer Use 插件未安装",
    });

    expect(
      await createCuaDriverRestartRpc({ gate, driver }).call(
        ACTOR,
        [],
        CONTEXT,
      ),
    ).toEqual({
      ok: false,
      reason: "Computer Use 插件未安装",
    });

    expect(
      await createCuaDriverPermissionRequestRpc({ gate, driver }).call(
        ACTOR,
        [{ kind: "accessibility" }],
        CONTEXT,
      ),
    ).toEqual({
      requested: false,
      reason: "Computer Use 插件未安装",
    });
  });

  it("cua-driver 二进制缺失时返回可读失败原因", async () => {
    const gate = async () => ({ ok: true as const });
    const driver = () => ({
      available: false as const,
      reason: "未找到 cua-driver 可执行文件",
    });

    expect(
      await createCuaDriverPermissionRpc({ gate, driver }).call(
        ACTOR,
        [],
        CONTEXT,
      ),
    ).toEqual({
      available: false,
      reason: "未找到 cua-driver 可执行文件",
    });

    expect(
      await createCuaDriverOverlayRpc({ gate, driver }).call(
        ACTOR,
        [{ enabled: true }],
        CONTEXT,
      ),
    ).toEqual({
      ok: false,
      reason: "未找到 cua-driver 可执行文件",
    });
  });

  it("未知权限类型在访问守护前即拒绝", async () => {
    let touched = false;
    const rpc = createCuaDriverPermissionRequestRpc({
      gate: async () => ({ ok: true }),
      driver: () => {
        touched = true;
        return { available: false, reason: "不可用" };
      },
    });
    await expect(
      rpc.call(ACTOR, [{ kind: "microphone" }], CONTEXT),
    ).rejects.toThrow();
    expect(touched).toBe(false);
  });
});
