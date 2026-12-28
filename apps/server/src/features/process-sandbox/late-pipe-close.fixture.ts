import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CodeExecutionScope } from "@kenfutwork/shared";
import type { ProcessSandbox } from "./types.js";

/** macOS 独立会话持有输出管道，原命令结束后 Node 仍需等待管道关闭。 */
export async function spawnWithHeldOutput(
  sandbox: ProcessSandbox,
  scope: CodeExecutionScope,
  timeoutMs: number,
) {
  const release = join(scope.rootDirectory, "release.txt");
  const holdOutput = `
    const fs = require("node:fs");
    setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) process.exit(0) }, 20);
    setTimeout(() => process.exit(1), ${timeoutMs});
    process.stdout.write("ready");
  `;
  const program = `
    require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(holdOutput)}],
      { detached: true, stdio: ["ignore", 1, "ignore"] }).unref();
    setInterval(() => {}, 1000);
  `;
  const child = await sandbox.spawn({
    scope,
    agentId: "main",
    invocationId: "late-pipe-close",
    argv: { executable: process.execPath, args: ["-e", program] },
    background: true,
    timeoutMs: null,
    limits: {
      maxOutputBytes: 65536,
      previewMaxChars: 8000,
      yieldMs: 20,
      killGraceMs: 2000,
    },
  });
  return { child, release: () => writeFile(release, "exit") };
}
