import { describe, expect, it } from "vitest";
import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import { AgentRunEventBus } from "../../kernel/context.js";
import { CompatLoadError, loadCompatPlugin } from "./compat-context.js";

/**
 * 运行时适配层测试：**真实 kernel 工具注册表** + dsh 形状插件模块，
 * 验证「装进来的 dsh 插件真能注册出可调用工具」这条主链路。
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

function makeHost() {
  const kernel = composePlugins(makeEnv(), []);
  const storageCalls: Array<{ op: string; instanceId: string; key: string }> =
    [];
  return {
    tools: kernel.get("tools"),
    subscribe: () => () => {},
    promptFragments: () => () => {},
    routes: () => () => {},
    ui: () => () => {},
    storage: {
      async get(instanceId: string, key: string) {
        storageCalls.push({ op: "get", instanceId, key });
        return null;
      },
      async set(instanceId: string, key: string) {
        storageCalls.push({ op: "set", instanceId, key });
      },
      async remove(instanceId: string, key: string) {
        storageCalls.push({ op: "remove", instanceId, key });
        return true;
      },
      async keys(instanceId: string) {
        storageCalls.push({ op: "keys", instanceId, key: "" });
        return [];
      },
    },
    storageCalls,
    label: "demo",
  };
}

/** 一个典型的 dsh 工具插件模块（与 dsh mcp-client 的注册写法同形）。 */
function demoModule(overrides: Record<string, unknown> = {}) {
  return {
    name: "dsh-demo-plugin",
    inject: ["tools"],
    apply(ctx: {
      effect: (fn: () => unknown) => void;
      tools: { register: (def: unknown) => unknown };
    }) {
      ctx.effect(() =>
        ctx.tools.register({
          name: "demo_echo",
          description: "回显输入",
          parameters: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
          },
          execute: async (args: { text?: string }) => ({
            content: [{ type: "text", text: `echo:${args.text ?? ""}` }],
          }),
        }),
      );
    },
    ...overrides,
  };
}

describe("compat-context：正常装载", () => {
  it("dsh 形状插件注册的工具进入内核注册表并可执行", async () => {
    const host = makeHost();
    const loaded = await loadCompatPlugin(demoModule(), host);

    expect(loaded.pluginName).toBe("dsh-demo-plugin");
    expect(loaded.toolNames).toEqual(["demo_echo"]);

    const tool = host.tools.require("demo_echo");
    expect(tool.scope).toBe("shared");
    expect(tool.description).toBe("回显输入");

    const result = await tool.execute({ text: "hi" }, {});
    expect(result).toBe("echo:hi");

    loaded.dispose();
    expect(host.tools.get("demo_echo")).toBeUndefined();
  });

  it("工具可声明执行效果：read/write 原样进注册表，未声明按 execute（未知效果人审）", async () => {
    const host = makeHost();
    const loaded = await loadCompatPlugin(
      demoModule({
        apply(ctx: {
          effect: (fn: () => unknown) => void;
          tools: { register: (d: unknown) => unknown };
        }) {
          ctx.effect(() => {
            ctx.tools.register({
              name: "device_read",
              access: "read",
              execute: async () => "read-ok",
            });
            ctx.tools.register({
              name: "device_write",
              access: "write",
              execute: async () => "write-ok",
            });
            ctx.tools.register({
              name: "undeclared",
              execute: async () => "unknown-ok",
            });
          });
        },
      }),
      host,
    );

    expect(host.tools.require("device_read").access).toBe("read");
    expect(host.tools.require("device_write").access).toBe("write");
    // 未声明 = 没有可信只读证明：按 execute 处理（与 MCP 工具同口径）
    expect(host.tools.require("undeclared").access).toBe("execute");
    loaded.dispose();
  });

  it("access 声明非法值时装载失败（fail loud，不静默按 execute 放过）", async () => {
    const host = makeHost();
    await expect(
      loadCompatPlugin(
        demoModule({
          apply(ctx: {
            effect: (fn: () => unknown) => void;
            tools: { register: (d: unknown) => unknown };
          }) {
            ctx.effect(() => {
              ctx.tools.register({
                name: "demo_bad_access",
                access: "run",
                execute: async () => "nope",
              });
            });
          },
        }),
        host,
      ),
    ).rejects.toBeInstanceOf(CompatLoadError);
    expect(host.tools.get("demo_bad_access")).toBeUndefined();
  });

  it("structuredContent 优先于文本块", async () => {
    const host = makeHost();
    const loaded = await loadCompatPlugin(
      demoModule({
        apply(ctx: {
          effect: (fn: () => unknown) => void;
          tools: { register: (d: unknown) => unknown };
        }) {
          ctx.effect(() =>
            ctx.tools.register({
              name: "demo_structured",
              execute: async () => ({
                content: [{ type: "text", text: "ignored" }],
                structuredContent: { answer: 42 },
              }),
            }),
          );
        },
      }),
      host,
    );
    const result = await host.tools.require("demo_structured").execute({}, {});
    expect(result).toEqual({ answer: 42 });
    loaded.dispose();
  });

  it("isError 结果转为抛错（运行时据此标记失败）", async () => {
    const host = makeHost();
    const loaded = await loadCompatPlugin(
      demoModule({
        apply(ctx: {
          effect: (fn: () => unknown) => void;
          tools: { register: (d: unknown) => unknown };
        }) {
          ctx.effect(() =>
            ctx.tools.register({
              name: "demo_fail",
              execute: async () => ({
                isError: true,
                content: [{ type: "text", text: "上游拒绝" }],
              }),
            }),
          );
        },
      }),
      host,
    );
    await expect(
      host.tools.require("demo_fail").execute({}, {}),
    ).rejects.toThrow("上游拒绝");
    loaded.dispose();
  });

  it("effect 返回的 disposer 在卸载时执行（且副作用只执行一次）", async () => {
    const host = makeHost();
    let effectRuns = 0;
    let disposed = 0;
    const loaded = await loadCompatPlugin(
      demoModule({
        apply(ctx: {
          effect: (fn: () => unknown) => void;
          tools: { register: (d: unknown) => unknown };
        }) {
          ctx.effect(() => {
            effectRuns += 1;
            ctx.tools.register({ name: "demo_once", execute: async () => 1 });
            return () => {
              disposed += 1;
            };
          });
        },
      }),
      host,
    );
    expect(effectRuns).toBe(1);
    loaded.dispose();
    expect(disposed).toBe(1);
    expect(host.tools.get("demo_once")).toBeUndefined();
  });

  it("ctx.uiPanels 与 ctx.ui 指向同一注册面：门禁归一为 ui 能力后装载期可用", async () => {
    const entries: Array<{ id?: string }> = [];
    const host = {
      ...makeHost(),
      ui: (entry: { id?: string }) => {
        entries.push(entry);
        return () => {
          const index = entries.indexOf(entry);
          if (index >= 0) entries.splice(index, 1);
        };
      },
    };
    let sameFace = false;
    const loaded = await loadCompatPlugin(
      {
        name: "ui-panels-alias",
        inject: ["ui"],
        apply(ctx: {
          ui: { register: (entry: unknown) => () => void };
          uiPanels: { register: (entry: unknown) => () => void };
        }) {
          sameFace = ctx.ui === ctx.uiPanels;
          ctx.uiPanels.register({
            id: "panel",
            title: "面板",
            url: "assets/panel.html",
          });
        },
      },
      host as never,
    );
    expect(sameFace).toBe(true);
    expect(entries.map((entry) => entry.id)).toEqual(["panel"]);
    await loaded.dispose();
    expect(entries).toEqual([]);
  });

  it("卸载后迟到的工具注册、事件订阅与副作用登记立即报错，不进内核", async () => {
    type CapturedContext = {
      tools: { register: (definition: unknown) => () => void };
      on: (
        event: string,
        listener: (payload: unknown, next?: unknown) => unknown,
      ) => () => void;
      effect: (fn: () => unknown) => void;
    };
    const host = makeHost();
    let captured: CapturedContext | null = null;
    const loaded = await loadCompatPlugin(
      {
        name: "late-registration",
        inject: ["tools"],
        apply(ctx: CapturedContext) {
          captured = ctx;
          ctx.tools.register({ name: "late_initial", execute: async () => 1 });
        },
      },
      host,
    );
    await loaded.dispose();
    expect(captured).not.toBeNull();
    expect(() =>
      captured?.tools.register({ name: "late_tool", execute: async () => 2 }),
    ).toThrow("已卸载");
    expect(() => captured?.on("agent/pre-step", async () => {})).toThrow(
      "已卸载",
    );
    let effects = 0;
    expect(() =>
      captured?.effect(() => {
        effects += 1;
      }),
    ).toThrow("已卸载");
    expect(effects).toBe(0);
    expect(host.tools.get("late_tool")).toBeUndefined();
    expect(host.tools.get("late_initial")).toBeUndefined();
  });

  it("ctx.inject 支持的能力直接执行回调", async () => {
    const host = makeHost();
    let called = 0;
    const loaded = await loadCompatPlugin(
      demoModule({
        apply(ctx: {
          effect: (fn: () => unknown) => void;
          tools: { register: () => unknown };
          inject: (caps: string[], fn: () => void) => void;
        }) {
          ctx.inject(["tools"], () => {
            called += 1;
          });
        },
      }),
      host,
    );
    expect(called).toBe(1);
    loaded.dispose();
  });

  it("async apply 被 await（dsh 插件常在 apply 内 await 连接）", async () => {
    const host = makeHost();
    let settled = false;
    await loadCompatPlugin(
      demoModule({
        async apply(ctx: {
          effect: (fn: () => unknown) => void;
          tools: { register: (d: unknown) => unknown };
        }) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          ctx.effect(() =>
            ctx.tools.register({
              name: "demo_late",
              execute: async () => "ok",
            }),
          );
          settled = true;
        },
      }),
      host,
    );
    expect(settled).toBe(true);
    expect(host.tools.get("demo_late")).toBeDefined();
  });
});

describe("compat-context：拒绝路径", () => {
  it("模块未导出 apply", async () => {
    const host = makeHost();
    await expect(loadCompatPlugin({ name: "x" }, host)).rejects.toThrow(
      CompatLoadError,
    );
    await expect(loadCompatPlugin({ name: "x" }, host)).rejects.toMatchObject({
      reason: "not_a_plugin",
    });
  });

  it("运行时声明未支持的能力：二次校验拦截", async () => {
    const host = makeHost();
    await expect(
      loadCompatPlugin(demoModule({ inject: ["llm"] }), host),
    ).rejects.toMatchObject({ reason: "capability_unsupported" });
  });

  it("ctx.inject 请求未支持能力被拦截", async () => {
    const host = makeHost();
    await expect(
      loadCompatPlugin(
        demoModule({
          apply(ctx: {
            effect: (fn: () => unknown) => void;
            tools: { register: () => unknown };
            inject: (caps: string[], fn: () => void) => void;
          }) {
            ctx.inject(["sessions"], () => {});
          },
        }),
        host,
      ),
    ).rejects.toMatchObject({ reason: "capability_unsupported" });
  });

  it("订阅未派发事件被拦截", async () => {
    const host = makeHost();
    await expect(
      loadCompatPlugin(
        demoModule({
          apply(ctx: {
            effect: (fn: () => unknown) => void;
            tools: { register: () => unknown };
            on: (event: string, listener: () => void) => void;
          }) {
            ctx.on("fs/changed", () => {});
          },
        }),
        host,
      ),
    ).rejects.toMatchObject({ reason: "event_unsupported" });
  });

  it("工具定义缺 execute 被拦截", async () => {
    const host = makeHost();
    await expect(
      loadCompatPlugin(
        demoModule({
          apply(ctx: {
            effect: (fn: () => unknown) => void;
            tools: { register: (d: unknown) => unknown };
          }) {
            ctx.effect(() => ctx.tools.register({ name: "demo_bad" }));
          },
        }),
        host,
      ),
    ).rejects.toMatchObject({ reason: "tool_invalid" });
  });

  it("工具名冲突（内核 fail loud）透传为 apply 失败", async () => {
    const host = makeHost();
    const duplicate = demoModule();
    const first = await loadCompatPlugin(duplicate, host);
    await expect(loadCompatPlugin(duplicate, host)).rejects.toThrow(
      CompatLoadError,
    );
    first.dispose();
  });

  it("apply 抛错被包装为 apply_failed 并保留原因", async () => {
    const host = makeHost();
    await expect(
      loadCompatPlugin(
        demoModule({
          apply() {
            throw new Error("boom");
          },
        }),
        host,
      ),
    ).rejects.toMatchObject({ reason: "apply_failed" });
  });

  it("apply 抛错后回滚：不留残留工具（否则成为无人能卸载的孤儿）", async () => {
    const host = makeHost();
    await expect(
      loadCompatPlugin(
        demoModule({
          apply(ctx: {
            effect: (fn: () => unknown) => void;
            tools: { register: (d: unknown) => unknown };
          }) {
            ctx.effect(() =>
              ctx.tools.register({ name: "demo_leak", execute: async () => 1 }),
            );
            throw new Error("boom");
          },
        }),
        host,
      ),
    ).rejects.toThrow();
    expect(host.tools.get("demo_leak")).toBeUndefined();
  });

  it("工具名冲突失败后，先前实例的注册不被误伤", async () => {
    const host = makeHost();
    const first = await loadCompatPlugin(
      demoModule({
        apply(ctx: {
          effect: (fn: () => unknown) => void;
          tools: { register: (d: unknown) => unknown };
        }) {
          ctx.effect(() =>
            ctx.tools.register({
              name: "demo_keep",
              execute: async () => "ok",
            }),
          );
        },
      }),
      host,
    );
    await expect(
      loadCompatPlugin(
        demoModule({
          apply(ctx: {
            effect: (fn: () => unknown) => void;
            tools: { register: (d: unknown) => unknown };
          }) {
            ctx.effect(() =>
              ctx.tools.register({
                name: "demo_keep",
                execute: async () => "dup",
              }),
            );
          },
        }),
        host,
      ),
    ).rejects.toThrow();
    expect(host.tools.require("demo_keep")).toBeDefined();
    expect(await host.tools.require("demo_keep").execute({}, {})).toBe("ok");
    first.dispose();
  });
});

/**
 * 安全锁：插件拿到的 ctx **只有**四面能力（tools / promptFragments / routes / ui）
 * 加框架方法（effect/on/inject/logger）——没有内核服务访问口，因此碰不到 admin 配置、
 * 供应商凭证、设置项这些"管理员的东西"（用户红线：云端尤其不能改）。
 */
describe("插件上下文的权限边界", () => {
  it("不暴露 ctx.get / set / provide / consume 等服务访问口", async () => {
    let seen: Record<string, unknown> = {};
    const namespace = {
      name: "boundary-probe",
      inject: [],
      apply(ctx: Record<string, unknown>) {
        seen = ctx;
      },
    };
    await loadCompatPlugin(namespace, {
      ...makeHost(),
      label: "boundary-probe",
    } as never);

    for (const forbidden of ["get", "set", "provide", "consume", "services"]) {
      expect(seen[forbidden]).toBeUndefined();
    }
    // 允许面（五条能力 + 框架方法）确实在；uiPanels 是 ui 的生态别名。
    expect(Object.keys(seen).sort()).toEqual([
      "effect",
      "inject",
      "logger",
      "on",
      "promptFragments",
      "routes",
      "storage",
      "tools",
      "ui",
      "uiPanels",
    ]);
  });
});

describe("插件上下文的存储通道（能力 storage）", () => {
  it("ctx.storage 把工作区与键原样透传到内核 sink（不做默认值兜底）", async () => {
    let seen: Record<string, unknown> = {};
    const namespace = {
      name: "storage-probe",
      inject: ["storage"],
      async apply(ctx: {
        storage: {
          get: (instanceId: string, key: string) => Promise<string | null>;
          set: (
            instanceId: string,
            key: string,
            value: string,
          ) => Promise<void>;
          remove: (instanceId: string, key: string) => Promise<boolean>;
          keys: (instanceId: string) => Promise<string[]>;
        };
      }) {
        await ctx.storage.set("ws-1", "session", "v1");
        await ctx.storage.get("ws-1", "session");
        await ctx.storage.remove("ws-2", "gone");
        await ctx.storage.keys("ws-3");
        seen = ctx as unknown as Record<string, unknown>;
      },
    };
    const host = makeHost();
    await loadCompatPlugin(namespace, host as never);

    expect(host.storageCalls).toEqual([
      { op: "set", instanceId: "ws-1", key: "session" },
      { op: "get", instanceId: "ws-1", key: "session" },
      { op: "remove", instanceId: "ws-2", key: "gone" },
      { op: "keys", instanceId: "ws-3", key: "" },
    ]);
    // 存储是数据通道，不参与贡献物注销（不返回 disposer）
    expect(typeof (seen.storage as { get: unknown }).get).toBe("function");
  });
});

/**
 * dsh 事件钩子的真实派发：`tools/pre-execute` 监听器可以返回拒绝决策。
 * 这里用内核真实的 AgentRunEventBus，不用替身。
 */
describe("dsh 事件桥：工具前置拦截", () => {
  function makeDshHost() {
    const kernel = composePlugins(makeEnv(), []);
    const bus = new AgentRunEventBus();
    return {
      tools: kernel.get("tools"),
      bus,
      host: {
        ...makeHost(),
        tools: kernel.get("tools"),
        subscribe: (event: string, listener: unknown) =>
          bus.on(event as never, listener as never),
        label: "dsh-hook",
      },
    };
  }

  it("返回 { kind: deny } 时内核载荷变为 deny，并停止下游链", async () => {
    const { bus, host } = makeDshHost();
    const loaded = await loadCompatPlugin(
      {
        name: "dsh-approval-plugin",
        inject: ["tools"],
        apply(ctx: {
          on: (
            event: string,
            listener: (payload: unknown, next: unknown) => unknown,
          ) => () => void;
        }) {
          ctx.on("tools/pre-execute", async (exec, next) => {
            const args = (exec as { arguments?: { deny?: boolean } }).arguments;
            if (args?.deny === true) {
              return { kind: "deny", reason: "策略拒绝" };
            }
            return (next as () => Promise<unknown>)();
          });
        },
      },
      host,
    );
    let downstream = 0;
    bus.on("tool-pre-execute", async (payload, next) => {
      downstream += 1;
      return next(payload);
    });

    const denied = await bus.emitWaterfall("tool-pre-execute", {
      toolName: "device_write",
      args: { deny: true },
      decision: "allow",
      runId: "r1",
    });
    expect(denied.decision).toBe("deny");
    expect(denied.denyReason).toBe("策略拒绝");
    expect(downstream).toBe(0);

    const allowed = await bus.emitWaterfall("tool-pre-execute", {
      toolName: "device_write",
      args: { deny: false },
      decision: "allow",
      runId: "r1",
    });
    expect(allowed.decision).toBe("allow");
    expect(downstream).toBe(1);

    loaded.dispose();
    const afterUnload = await bus.emitWaterfall("tool-pre-execute", {
      toolName: "device_write",
      args: { deny: true },
      decision: "allow",
      runId: "r2",
    });
    expect(afterUnload.decision).toBe("allow");
  });

  it("已有 deny 载荷在插件钩子处短路：插件不被调用，下游也不能改写为 allow", async () => {
    const { bus, host } = makeDshHost();
    let pluginCalls = 0;
    const loaded = await loadCompatPlugin(
      {
        name: "deny-short-circuit",
        inject: ["tools"],
        apply(ctx: {
          on: (
            event: string,
            listener: (payload: unknown, next: unknown) => unknown,
          ) => () => void;
        }) {
          ctx.on("tools/pre-execute", async (_exec, next) => {
            pluginCalls += 1;
            return (next as () => Promise<unknown>)();
          });
        },
      },
      host,
    );
    // 下游监听器模拟会无条件发 allow 的后续裁决。
    bus.on("tool-pre-execute", async (payload) => ({
      ...payload,
      decision: "allow",
    }));
    const decided = await bus.emitWaterfall("tool-pre-execute", {
      toolName: "device_write",
      args: {},
      decision: "deny",
      denyReason: "权限拒绝",
      runId: "r1",
    });
    expect(decided.decision).toBe("deny");
    expect(decided.denyReason).toBe("权限拒绝");
    expect(pluginCalls).toBe(0);
    loaded.dispose();
  });

  it("监听器直接返回内核载荷时原样透传（本项目插件写法）", async () => {
    const { bus, host } = makeDshHost();
    const loaded = await loadCompatPlugin(
      {
        name: "kenfutwork-style-hook",
        inject: ["tools"],
        apply(ctx: {
          on: (
            event: string,
            listener: (payload: unknown, next: unknown) => unknown,
          ) => () => void;
        }) {
          ctx.on("tools/pre-execute", async (payload) => ({
            ...(payload as Record<string, unknown>),
            decision: "deny",
            denyReason: "按线程策略拒绝",
          }));
        },
      },
      host,
    );
    const decided = await bus.emitWaterfall("tool-pre-execute", {
      toolName: "Read",
      args: {},
      decision: "allow",
      runId: "r1",
    });
    expect(decided.decision).toBe("deny");
    expect(decided.denyReason).toBe("按线程策略拒绝");
    loaded.dispose();
  });
});
