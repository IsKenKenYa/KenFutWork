import { describe, expect, it } from "vitest";
import { parseSlashCommand, resolveRunCommandPrompt } from "./command-input.js";

const instanceCommands = [
  {
    name: "inspect",
    description: "检查项目",
    prompt: "检查 $ARGUMENTS 的实现",
  },
  { name: "open", description: "实例命令", prompt: "instance:$ARGUMENTS" },
];
const pluginCommands = [
  { name: "Open", description: "插件同名", prompt: "plugin:$ARGUMENTS" },
  { name: "tripo", description: "Tripo 工作流", prompt: "tripo:$ARGUMENTS" },
];

/** 派发期命令解析的公共默认：没有插件处理器时只做提示词展开。 */
async function resolve(input: string) {
  return resolveRunCommandPrompt({
    input,
    instanceCommands,
    pluginCommands,
  });
}

describe("命令输入解析", () => {
  it("内置命令优先于同名自定义命令", async () => {
    const resolved = await resolve("/init 测试");
    expect(resolved).toContain("AGENTS.md");
    expect(resolved).not.toContain("自定义初始化");
  });

  it("实例命令按参数展开", async () => {
    expect(await resolve("/inspect 画布")).toContain("检查 画布 的实现");
  });

  it("实例同名命令优先于插件命令", async () => {
    expect(await resolve("/open demo")).toContain("instance:demo");
  });

  it("插件命令可被 /name 触发并展开参数", async () => {
    expect(await resolve("/tripo 一只猫")).toContain("tripo:一只猫");
  });

  it("未知命令与非命令文本原样返回", async () => {
    expect(await resolve("/missing")).toBe("/missing");
    expect(await resolve("普通消息")).toBe("普通消息");
  });

  it("内置命令不依赖实例命令配置", async () => {
    const resolved = await resolveRunCommandPrompt({
      input: "/review",
      instanceCommands: [],
      pluginCommands: [],
    });
    expect(resolved).toContain("未提交改动");
  });

  it("解析器把名字收窄到命令名规则，参数保留原文", () => {
    expect(parseSlashCommand("/cmd  ")).toEqual({ name: "cmd", args: "" });
    expect(parseSlashCommand("/ cmd")).toBeNull();
  });
});

describe("插件命令的代码处理器派发", () => {
  it("插件命令先执行真实处理器，返回文本即本轮模型输入", async () => {
    const dispatched: Array<{ name: string; args: string }> = [];
    const prompt = await resolveRunCommandPrompt({
      input: "/tripo 一只猫",
      instanceCommands,
      pluginCommands,
      executePluginCommand: async (request) => {
        dispatched.push(request);
        return "已启动 Tripo 任务：一只猫";
      },
    });
    expect(dispatched).toEqual([{ name: "tripo", args: "一只猫" }]);
    expect(prompt).toBe("已启动 Tripo 任务：一只猫");
  });

  it("处理器无输出时改用声明提示词；非命令文本不调用插件", async () => {
    const prompt = await resolveRunCommandPrompt({
      input: "/tripo 一只狗",
      instanceCommands,
      pluginCommands,
      executePluginCommand: async () => null,
    });
    expect(prompt).toContain("tripo:一只狗");
    let called = 0;
    const plain = await resolveRunCommandPrompt({
      input: "普通消息",
      instanceCommands,
      pluginCommands,
      executePluginCommand: async () => {
        called += 1;
        return "不应被调用";
      },
    });
    expect(plain).toBe("普通消息");
    expect(called).toBe(0);
  });

  it("实例同名命令与内置命令都不触发插件处理器", async () => {
    let called = 0;
    const executed = await resolveRunCommandPrompt({
      input: "/open demo",
      instanceCommands,
      // 合并口径下同名插件命令会被剔除；即便传进来也不得执行。
      pluginCommands: [{ name: "open", description: "插件同名", prompt: "p" }],
      executePluginCommand: async () => {
        called += 1;
        return "插件输出";
      },
    });
    expect(called).toBe(0);
    expect(executed).toContain("instance:demo");
    const builtinRun = await resolveRunCommandPrompt({
      input: "/review",
      instanceCommands,
      pluginCommands: [{ name: "review", description: "插件", prompt: "p" }],
      executePluginCommand: async () => "插件输出",
    });
    expect(builtinRun).toContain("未提交改动");
  });
});
