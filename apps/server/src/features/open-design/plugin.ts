import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  isPackagedRuntime,
  resolveEntryRoot,
} from "../../desktop/entry-root.js";
import { resolveDesktopDataDir } from "../../desktop/paths.js";
import { registerOpenDesignHostRoutes } from "../../http/open-design-host.js";
import type { PluginDefinition } from "../../kernel/types.js";
import {
  type ComposeRun,
  createOpenDesignCompanionController,
  resolveOpenDesignCarrierMode,
} from "./companion.js";
import { ensureOpenDesignAutoSecret } from "./config-store.js";
import { resolveOpenDesignCredentialEntries } from "./credentials.js";
import {
  readOpenDesignLastProject,
  writeOpenDesignLastProject,
} from "./last-project.js";
import {
  createLocalOpenDesignEngine,
  OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN,
} from "./local-engine.js";
import { provisionOpenDesign } from "./provision.js";
import { createOpenDesignTools } from "./tools.js";

/**
 * 伴随容器 compose 资源（`docker/open-design/`）：与 dify 同一条规则——**源码态**上溯
 * 5 级到仓库根后进入 `docker/`；**打包态**与可执行体同级（`resolveEntryRoot`）。
 */
export function resolveOpenDesignComposeFile(): string {
  if (isPackagedRuntime(import.meta.url)) {
    return join(
      resolveEntryRoot({
        entryFileUrl: import.meta.url,
        execPath: process.execPath,
      }),
      "open-design",
      "docker-compose.open-design.yml",
    );
  }
  return fileURLToPath(
    new URL(
      "../../../../../docker/open-design/docker-compose.open-design.yml",
      import.meta.url,
    ),
  );
}

/**
 * OpenDesign 宿主适配层插件。
 *
 * 与 `plugins/open-design` 的分工（同 flow 的 FORM-11 口径）：
 * - **这里**是基础设施：把 `/api/open-design/host/*` 挂到宿主，回答「面板该不该出现」，
 *   并把本仓 BYOK 凭证下发给 OpenDesign daemon（O3 / `OD-4`）；
 * - **插件**是产品入口：安装态决定 Code 模式右侧栏是否出现 OpenDesign 面板。
 *
 * 路由**始终注册**：status 是能力探针，未配齐也要如实回答 disabled 与缺失原因
 * （不假装能用）；credentials 是网关门——未配共享密钥时 503（这条缝没开），
 * 前端据此不摆空壳、不放假开关。
 *
 * 承载（§9-3，2026-10-15 拍板）：前端地址指向伴随 origin 时，本插件持有伴随容器
 * 的生命周期——装配即 `up -d`、kernel dispose 即 `down`（保留数据卷）。
 */
export function createOpenDesignHostPlugin(deps: {
  /** `KENFUTWORK_OPEN_DESIGN_FRONTEND_URL`；缺省 = 启用本地原生画布引擎（零 Docker）。 */
  frontendUrl?: string | undefined;
  /** 探活用 fetch（测试注入，避免真发网络请求；仅在外置/伴随容器模式生效）。 */
  fetchImpl?: typeof fetch | undefined;
  /**
   * `KENFUTWORK_OPEN_DESIGN_EMBED_SECRET`；缺省 = 在数据目录自动生成并复用一把
   * （本地模式签发预览 HMAC 令牌，容器模式作为 `OD_API_TOKEN`），不需要用户配置。
   */
  secret?: string | undefined;
  /** 伴随容器 compose 文件（缺省按源码态/打包态解析；测试注入）。 */
  composeFile?: string | undefined;
  /** `docker compose` 执行器（测试注入，避免真起容器）。 */
  composeRun?: ComposeRun | undefined;
}): PluginDefinition {
  return {
    name: "open-design-host",
    inject: [
      "localAccess",
      "localInstance",
      "modelProviders",
      "tools",
      "systemPrompt",
      "designReview",
    ],
    apply() {
      // 承载地址与密钥都可缺省（自动配置），判定在 mounted 里做——那里才有数据目录。
    },
    mounted(ctx) {
      const dataDir = resolveDesktopDataDir({
        env: { KENFUTWORK_DATA_DIR: ctx.env.desktopDataDir },
      });
      const explicitFrontendUrl = deps.frontendUrl?.trim() || "";
      const secret =
        deps.secret?.trim() || ensureOpenDesignAutoSecret({ dataDir });
      // 默认使用本地原生画布引擎：直接读写磁盘上的 HTML/Markdown/版本历史，零 Docker 容器开销；
      // 若用户显式填写了 KENFUTWORK_OPEN_DESIGN_FRONTEND_URL（含 http://127.0.0.1:7456 伴随容器），
      // 则保留完整的外置/伴随容器承载模式。
      const localEngine = explicitFrontendUrl
        ? undefined
        : createLocalOpenDesignEngine({
            dataDir,
            previewTokenSecret: secret,
          });
      const frontendUrl =
        explicitFrontendUrl || OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN;
      const effectiveFetch = localEngine ? localEngine.fetch : deps.fetchImpl;
      if (localEngine) {
        console.log(
          `[open-design] 使用本地原生画布引擎（数据目录 ${localEngine.rootDir}；如需外置或 Docker 伴随容器，可在设置中填写前端地址）。`,
        );
      }
      // 对话能力：读写画布文件与项目。地址与本地引擎实例在宿主配置阶段确定，由 feature 统一注册。
      for (const tool of createOpenDesignTools({
        frontendUrl,
        fetchImpl: effectiveFetch,
        // 建成的项目记到单槽位，右侧面板据此打开对应画布，而不是停在上游首页。
        onProjectCreated: (project) =>
          writeOpenDesignLastProject({ dataDir, project }),
      })) {
        ctx.get("tools").register(tool);
      }
      /**
       * 反向联动：右侧画布打开（存在当前 OpenDesign 项目）时，让对话知道这块
       * 画布是什么、能用哪些工具——这就是「打开画布 → 会话自动启用 OpenDesign
       * 能力」。没有项目或未配置地址时不出现该段（不摆空能力）。
       */
      ctx.get("systemPrompt").register({
        name: "open-design-canvas",
        order: 300,
        scope: "code",
        resolve: () => {
          if (!frontendUrl.trim()) return null;
          const project = readOpenDesignLastProject({ dataDir });
          if (!project) return null;
          return [
            "## OpenDesign 画布",
            `右侧面板当前打开的是 OpenDesign 项目「${project.name}」（${project.projectId}）。`,
            "改这块画布前先用 open_design_project_files / open_design_read_file 查看现有文件，直接用 open_design_write_file 写入或更新设计稿；要另起项目用 open_design_create_project。",
          ].join("\n");
        },
      });
      const companion = localEngine
        ? undefined
        : createOpenDesignCompanionController({
            composeFile: deps.composeFile ?? resolveOpenDesignComposeFile(),
            apiToken: secret,
            ...(deps.composeRun ? { run: deps.composeRun } : {}),
          });
      void registerOpenDesignHostRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        frontendUrl,
        fetchImpl: effectiveFetch,
        secret,
        providers: ctx.get("modelProviders"),
        localInstance: ctx.get("localInstance"),
        ...(companion ? { companion: () => companion.snapshot() } : {}),
        ...(localEngine ? { localEngine } : {}),
        configFrontendUrl: explicitFrontendUrl,
        // 桌面承载配置读写（运维覆盖入口，§205）：数据目录口径同 flow 引擎记录
        dataDir,
        // 「同步到引擎」聚合 document.md 评审段（PR-1）
        designReview: ctx.get("designReview"),
      });
      if (localEngine) return;
      const mode = resolveOpenDesignCarrierMode(explicitFrontendUrl);
      if (mode === "managed" && companion) {
        // 伴随容器（可选高级模式）：仅在用户显式配置 http://127.0.0.1:7456 时随主程序起停。
        ctx.effect(() => {
          void companion
            .start()
            .then(async () => {
              const snapshot = companion.snapshot();
              if (snapshot.state === "error") {
                console.warn(
                  `[open-design] 伴随容器未起或启动失败：${snapshot.error ?? "原因未知"}（GET /api/open-design/host/status 可查）`,
                );
                return;
              }
              // 起好了就替用户把上游引导做完：不弹登录·注册，能配的 BYOK 一并写进去。
              const credentials = await resolveOpenDesignCredentialEntries({
                providers: ctx.get("modelProviders"),
                serviceActor: () => ctx.get("localInstance").serviceActor(),
              });
              const result = await provisionOpenDesign({
                baseUrl: explicitFrontendUrl,
                fetchImpl: deps.fetchImpl ?? fetch,
                entries: credentials.ok ? credentials.entries : [],
                log: (message) => console.log(message),
              });
              if (!result.done && result.reason) {
                console.warn(`[open-design] ${result.reason}`);
              }
            })
            .catch((error: unknown) => {
              // start 内部全捕获，这里只兜住接线本身的意外，不起副作用重试
              console.warn(
                "[open-design] 伴随容器启动接线异常：",
                error instanceof Error ? error.message : String(error),
              );
            });
          return () => companion.stop();
        });
      } else if (mode === "external") {
        console.log(
          "[open-design] 前端地址不是伴随 origin：按用户自管实例承载，不起伴随容器。",
        );
      }
    },
  };
}
