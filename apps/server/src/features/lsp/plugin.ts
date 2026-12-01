import type { PluginDefinition } from "../../kernel/types.js";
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
}

/**
 * LSP 代码智能插件（能力缝三元组）：
 * - Definition：`types.ts` 的 `LspService` 与 `LspServerProvider`；
 * - Provider：`service.ts` 的 stdio 会话管理与 `providers.ts` 的内置探测；
 * - Consumer：只读工具 `Lsp` 与 Code 模式提示段。
 *
 * 不新增 ctx key：服务与语言服务器都经 `ctx.capabilities` 贡献，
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
      ctx.effect(() => () => service.close());
      ctx.get("tools").register(createLspTool(service));
      ctx.get("systemPrompt").register(LSP_PROMPT_SECTION);
    },
  };
}
