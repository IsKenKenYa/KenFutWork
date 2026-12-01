import type { PluginDefinition } from "../../kernel/types.js";
import {
  createLspAutoDiagnosticsExtension,
  type LspAutoDiagnosticsLimits,
} from "./diagnostics-extension.js";
import { createLspDiagnosticsInbox } from "./diagnostics-inbox.js";
import { LSP_PROMPT_SECTION } from "./prompt.js";
import { BUILTIN_LSP_SERVER_PROVIDERS } from "./providers.js";
import { createStdioLspService, type StdioLspTimings } from "./service.js";
import { createLspTool } from "./tool.js";
import {
  LSP_LANGUAGE_PROVIDER_CAPABILITY,
  LSP_SERVICE_CAPABILITY,
  LSP_STDIO_SERVICE_ID,
} from "./types.js";

export interface CreateLspPluginOptions {
  /** 宿主环境变量；测试可传受限 PATH，生产默认继承 `process.env`。 */
  ambientEnv?: NodeJS.ProcessEnv;
  timings?: StdioLspTimings;
  /** 自动诊断的注入预算覆盖（测试与将来设置项用；缺省取模块内预算）。 */
  autoDiagnostics?: Partial<LspAutoDiagnosticsLimits>;
}

/**
 * LSP 代码智能插件（能力缝三元组）：
 * - Definition：`types.ts` 的 `LspService` 与 `LspServerProvider`；
 * - Provider：`service.ts` 的 stdio 会话管理与 `providers.ts` 的内置探测；
 * - Consumer：只读工具 `Lsp`、Code 模式提示段，以及写文件后的自动诊断回注。
 *
 * 不新增 ctx key：服务、语言服务器与自动诊断扩展都经 `ctx.capabilities` 贡献，
 * 外部插件可追加语言服务器；卸载时 `close()` 关闭全部进程。
 */
export function createLspPlugin(
  options: CreateLspPluginOptions = {},
): PluginDefinition {
  return {
    name: "lsp",
    inject: [],
    apply(ctx) {
      const capabilities = ctx.get("capabilities");
      for (const provider of BUILTIN_LSP_SERVER_PROVIDERS)
        capabilities.register(LSP_LANGUAGE_PROVIDER_CAPABILITY, {
          id: provider.id,
          value: provider,
        });
      const service = createStdioLspService({
        capabilities,
        ...(options.ambientEnv ? { ambientEnv: options.ambientEnv } : {}),
        ...(options.timings ? { timings: options.timings } : {}),
      });
      capabilities.register(LSP_SERVICE_CAPABILITY, {
        id: LSP_STDIO_SERVICE_ID,
        value: service,
      });
      // 写文件 → 下次模型请求前自动查询诊断：按 runId 隔离，run 结束即清空。
      const inbox = createLspDiagnosticsInbox();
      ctx.effect(() =>
        capabilities.register("agent-run-extension", {
          id: "lsp:auto-diagnostics",
          value: createLspAutoDiagnosticsExtension({
            service,
            inbox,
            ...(options.autoDiagnostics
              ? { limits: options.autoDiagnostics }
              : {}),
          }),
        }),
      );
      ctx.effect(() =>
        ctx.on("turn-stopping", async (payload, next) => {
          inbox.clear(payload.runId);
          await next();
        }),
      );
      ctx.effect(() => () => service.close());
      ctx.get("tools").register(createLspTool(service));
      ctx.get("systemPrompt").register(LSP_PROMPT_SECTION);
    },
  };
}
