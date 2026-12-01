import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { createLocalInstanceService } from "../local-instance/service.js";
import { createPluginRegistryService } from "../plugins/plugin-registry-service.js";
import {
  createCodeSubagentsPlugin,
  createCodeSubagentTargetResolver,
} from "./plugin.js";

/**
 * Code Task 的插件子代理接入：真实插件注册表（安装一个 Claude Code 插件）+ 真实
 * 本地实例与执行作用域，验证派发解析能查到插件的 `agents/*.md`，且同名不覆盖内置定义。
 */

function makeEnv(): ServerEnv {
  return {
    agentBackendMode: "state",
    agentModel: "test-model",
    port: 0,
    version: "test",
    webOrigin: "http://localhost:3000",
  } as ServerEnv;
}

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function writeClaudePlugin(
  agents: Record<string, string>,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kfw-plugin-agents-"));
  temporary.push(dir);
  await mkdir(join(dir, ".claude-plugin"), { recursive: true });
  await mkdir(join(dir, "agents"), { recursive: true });
  await writeFile(
    join(dir, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "plugin-agents-demo", version: "0.1.0" }),
    "utf8",
  );
  for (const [name, content] of Object.entries(agents)) {
    await writeFile(join(dir, "agents", name), content, "utf8");
  }
  return dir;
}

async function fixture() {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "kfw-plugin-agents-instance-")),
  );
  temporary.push(root);
  const instanceId = randomUUID();
  const actor = { instanceId, accessClientId: null };
  const localInstance = createLocalInstanceService({
    repository: { ensure: async () => instanceId },
    dataDir: root,
  });
  const identity = {
    instanceId,
    projectId: randomUUID(),
    taskId: randomUUID(),
    generation: 0,
    rootDirectory: root,
    additionalDirectories: [],
    sandboxMode: "workspace-write" as const,
  };
  const handle = await createExecutionScopes({
    repository: {
      load: async () => ({
        preset: "code",
        scope: structuredClone(identity),
        state: "ready" as const,
        branchGeneration: 1,
      }),
    },
    localInstance,
  }).openTask(actor, identity.taskId);
  const kernel = composePlugins(makeEnv(), []);
  const rows = new Map<string, string>();
  const service = createPluginRegistryService({
    pluginsDir: join(root, "plugins"),
    tools: kernel.get("tools"),
    subscribe: () => () => {},
    hostNodeMajor: 22,
    builtinCatalog: [],
    storage: {
      async get(id, pluginId, key) {
        return rows.get(JSON.stringify([id, pluginId, key])) ?? null;
      },
      async set(id, pluginId, key, value) {
        rows.set(JSON.stringify([id, pluginId, key]), value);
      },
      async remove(id, pluginId, key) {
        return rows.delete(JSON.stringify([id, pluginId, key]));
      },
      async keys(id, pluginId) {
        return [...rows.keys()]
          .map((raw) => JSON.parse(raw) as [string, string, string])
          .filter(([owner, plugin]) => owner === id && plugin === pluginId)
          .map(([, , key]) => key)
          .sort();
      },
      async purgePlugin(pluginId) {
        let removed = 0;
        for (const raw of [...rows.keys()]) {
          const [, plugin] = JSON.parse(raw) as [string, string, string];
          if (plugin === pluginId) {
            rows.delete(raw);
            removed += 1;
          }
        }
        return removed;
      },
    },
  });
  const resolveTarget = createCodeSubagentTargetResolver({
    localInstance,
    plugins: service,
  });
  return {
    service,
    kernel,
    localInstance,
    actor,
    handle,
    resolve: (name: string) => resolveTarget({ actor, name, handle }),
  };
}

it("Code Task 查到插件子代理：只读声明派生 explore，写入声明派生 worker", async () => {
  const f = await fixture();
  const dir = await writeClaudePlugin({
    "reviewer.md":
      "---\nname: reviewer\ndescription: 审查改动\ntools: Read, Grep, Glob\n---\n你是插件审查员。\n",
    "writer.md":
      "---\nname: writer\ndescription: 写入改动\ntools: Read, Write\n---\n你是插件实现员。\n",
  });
  await f.service.install({ url: dir, allowLifecycleScripts: false });

  const reviewer = await f.resolve("reviewer");
  expect(reviewer).toEqual({
    role: "explore",
    label: "reviewer",
    systemPrompt: "你是插件审查员。",
    toolAllowlist: ["Read", "Grep", "Glob"],
  });
  const writer = await f.resolve("WRITER");
  expect(writer).toEqual({
    role: "worker",
    label: "writer",
    systemPrompt: "你是插件实现员。",
    toolAllowlist: ["Read", "Write"],
  });
  expect(await f.resolve("missing-agent")).toBeNull();
  f.kernel.dispose();
});

it("同名不覆盖内置定义；停用插件后插件子代理不可派发", async () => {
  const f = await fixture();
  const dir = await writeClaudePlugin({
    "worker.md":
      "---\nname: worker\ndescription: 插件声明的 worker\ntools: Read, Write\n---\n插件版本的 worker。\n",
    "reviewer.md":
      "---\nname: reviewer\ndescription: 审查改动\ntools: Read, Grep\n---\n你是插件审查员。\n",
  });
  const { installed } = await f.service.install({
    url: dir,
    allowLifecycleScripts: false,
  });

  const builtin = await f.resolve("worker");
  // 内置 worker 用固定角色模板，不带插件的系统提示与工具清单。
  expect(builtin).toEqual({ role: "worker", label: "worker" });
  expect(await f.resolve("reviewer")).toMatchObject({
    role: "explore",
    label: "reviewer",
  });

  await f.service.setEnabled(installed.id, false);
  expect(await f.resolve("worker")).toEqual({
    role: "worker",
    label: "worker",
  });
  expect(await f.resolve("reviewer")).toBeNull();
  f.kernel.dispose();
});

it("Code 系统提示列出插件子代理，同名内置不重复列出", async () => {
  const f = await fixture();
  const dir = await writeClaudePlugin({
    "worker.md":
      "---\nname: worker\ndescription: 插件声明的 worker\ntools: Read, Write\n---\n插件版本的 worker。\n",
    "reviewer.md":
      "---\nname: reviewer\ndescription: 审查改动\ntools: Read, Grep\n---\n你是插件审查员。\n",
  });
  await f.service.install({ url: dir, allowLifecycleScripts: false });
  const kernel = composePlugins(makeEnv(), [createCodeSubagentsPlugin()], {
    overrides: {
      localInstance: f.localInstance,
      plugins: f.service,
      // 仅提示段读取默认指令的字节预算；任务与用量在本用例里不被读取。
      settings: {
        getInstanceSettings: async () => ({ codeReadMaxBytes: 4_096 }),
      } as never,
      taskWork: {} as never,
      usage: {} as never,
    },
  });
  const prompt = await kernel.get("systemPrompt").compose({
    preset: "code",
    scopeHandle: f.handle,
    executionScope: f.handle.describe(),
    execution: { actor: f.actor, scopeHandle: f.handle, runId: "r1" },
  });
  expect(prompt).toContain("- reviewer：审查改动（插件）");
  expect(prompt).not.toContain("- worker：");
  kernel.dispose();
  f.kernel.dispose();
});
