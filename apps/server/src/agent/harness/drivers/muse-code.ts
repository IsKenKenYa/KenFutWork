/**
 * Muse Code（`muse serve`）本机驱动声明。
 *
 * 改编自 milind-soni/OpenMausBot（commit f5cd8f9b3db3ef629d971f8ee2913a20f02a25bf，
 * Apache License 2.0，排除 enterprise/）：保留 Muse Code 探测、认证说明与驱动注册形态。
 * 由于 `@muse-code/sdk` 非本仓默认依赖，未安装时明确返回不可用说明，避免阻断编译或静默假装成功。
 */
import type { AgentRuntimeProvider } from "../../provider-contract.js";
import { findLocalCli } from "../cli-detection.js";

export function createMuseCodeHarnessProvider(
  explicitCliPath?: string,
): AgentRuntimeProvider {
  return {
    id: "muse-code",
    capabilities: {
      context: "host",
      compaction: false,
      branch: true,
      subagents: false,
      nativeTools: true,
    },
    async open() {
      const cli = await findLocalCli({
        names: ["muse"],
        ...(explicitCliPath ? { explicitPath: explicitCliPath } : {}),
        probeVersion: true,
      });
      if (!cli) {
        throw new Error(
          "未检测到本机 Muse Code CLI（muse）。请先安装并执行 muse login。",
        );
      }
      throw new Error(
        "已检测到本机 Muse Code CLI，但运行 Muse Session Protocol 需要安装 @muse-code/sdk。",
      );
    },
  };
}
