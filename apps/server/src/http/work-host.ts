import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import {
  applicationErrorResponseSchema,
  unauthenticatedErrorResponseSchema,
  type WorkEditor,
  type WorkHostEditorsResponse,
  type WorkHostStatusResponse,
  type WorkOfficePinnedPackage,
  type WorkOfficeToolsResponse,
  workEditorSchema,
  workHostEditorsResponseSchema,
  workHostStatusResponseSchema,
  workOfficePreferencesUpdateSchema,
  workOfficeToolInstallStatusSchema,
  workOfficeToolsResponseSchema,
  workSaveFieldsSchema,
  workSaveResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import {
  ProjectFileError,
  type ProjectFileService,
} from "../features/project-files/types.js";
import {
  addFont,
  bundledFontPath,
  fontFormatOf,
  listFonts,
  MAX_FONT_BYTES,
  manifestFor,
  removeFont,
  WorkFontInputError,
  workFontsDir,
} from "../features/work/fonts.js";
import {
  getWorkEditorInstallSnapshot,
  getWorkEditorInstallSnapshots,
  startWorkEditorInstall,
} from "../features/work/install.js";
import {
  getOfficeToolInstallSnapshot,
  getOfficeToolInstallSnapshots,
  OfficeToolBusyError,
  removeOfficeTool,
  startOfficeToolInstall,
} from "../features/work/office-tool-install.js";
import {
  currentOfficePlatform,
  findOfficeToolRegistration,
  listOfficeTools,
  readOfficePreferences,
  updateOfficePreferences,
} from "../features/work/office-tools.js";
import { listWorkEditorRegistrations } from "../features/work/registry.js";
import { isZodError } from "./zod-error.js";

/**
 * work 宿主适配层路由（`/api/work/host/*`）。
 *
 * 能力缝三元组（W2）：
 * - Service Definition：`packages/shared/src/work-host.ts`（探针 + 注册表 + 安装状态机形状）；
 * - Service Provider：本路由（注册表事实 + 安装状态机 + 编辑器静态托管）；
 * - Consumer：工作台 Work 模式入口门控、「Work 引擎」信息页与编辑器 iframe。
 *
 * 路由始终注册：status 是能力探针，如实回答启用状态与原因；编辑器 `installed`
 * 按数据目录落位事实计算；未锚定发布的编辑器不给下载（400，不摆假开关）。
 * 静态托管按上游 HOSTING.md 要求回 `.wasm` 的 `application/wasm` 与 nosniff。
 */
/** Work 文档单次保存的本地护栏（与 flow 项目文件上传同口径）：一次性局部常量，
 *  不是 agent 治理数值，不进 `packages/shared/src/governance.ts`。 */
const WORK_SAVE_MAX_BYTES = 250 * 1024 * 1024;

export async function registerWorkHostRoutes(
  app: FastifyInstance,
  options: {
    localAccess: LocalAccessVerifier;
    editors: {
      /** 返回带落位事实的注册表（`installed` 按数据目录计算）。 */
      list(): WorkEditor[];
    };
    /** 扩展包数据目录（信息页如实展示；下载落位在这里）。 */
    dataDir: string;
    /** 扩展包落位根（= dataDir/work/editors；安装与托管共用）。 */
    editorsDir: string;
    /** 办公命令行工具托管副本的目录（= dataDir/work/office-tools）。 */
    officeToolsDir: string;
    /**
     * 替换某工具在当前平台的锚定安装包（测试把下载指向本机假上游）；生产不传。
     */
    officeToolPinned?: (
      toolId: string,
      pinned: WorkOfficePinnedPackage | null,
    ) => WorkOfficePinnedPackage | null;
    /** 项目文件缝：Work 文档按 projectId 落到项目主目录。 */
    projectFiles: ProjectFileService;
  },
): Promise<void> {
  const unauthorized = (reply: FastifyReply, message: string) =>
    reply.code(401).send(
      unauthenticatedErrorResponseSchema.parse({
        error: { code: "unauthorized", message },
      }),
    );
  const applicationError = (
    reply: FastifyReply,
    status: number,
    message: string,
  ) =>
    reply.code(status).send(
      applicationErrorResponseSchema.parse({
        error: { code: "application_error", message },
      }),
    );
  const requireLocalAccess = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<boolean> => {
    if (await options.localAccess.authenticate(request)) return true;
    unauthorized(reply, "本机接入凭据缺失或无效。");
    return false;
  };
  const findEditor = (editorId: string): WorkEditor | undefined =>
    options.editors.list().find((editor) => editor.id === editorId);

  app.get("/api/work/host/status", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const body: WorkHostStatusResponse = workHostStatusResponseSchema.parse({
      enabled: true,
      registeredEditors: options.editors.list().length,
      reasons: [],
    });
    return reply.send(body);
  });

  app.get("/api/work/host/editors", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const body: WorkHostEditorsResponse = workHostEditorsResponseSchema.parse({
      editors: options.editors.list(),
      dataDir: options.dataDir,
      install: getWorkEditorInstallSnapshots(),
    });
    return reply.send(body);
  });

  app.post(
    "/api/work/host/editors/:editorId/install",
    async (request, reply) => {
      if (!(await requireLocalAccess(request, reply))) return;
      const editor = findEditor(
        String((request.params as { editorId: string }).editorId),
      );
      if (!editor) return applicationError(reply, 404, "没有这个编辑器。");
      if (!editor.pinned)
        return applicationError(
          reply,
          400,
          `${editor.title}尚未锚定发布，暂不提供下载。`,
        );
      const { started, snapshot } = startWorkEditorInstall({
        editorsDir: options.editorsDir,
        editorId: editor.id,
        pinned: editor.pinned,
      });
      if (!started)
        return applicationError(reply, 409, "安装已在进行中，请轮询状态。");
      return reply.send(snapshot);
    },
  );

  app.get(
    "/api/work/host/editors/:editorId/install/status",
    async (request, reply) => {
      if (!(await requireLocalAccess(request, reply))) return;
      const editorId = String(
        (request.params as { editorId: string }).editorId,
      );
      if (!findEditor(editorId))
        return applicationError(reply, 404, "没有这个编辑器。");
      return reply.send(getWorkEditorInstallSnapshot(editorId));
    },
  );

  // ---- 办公命令行工具（qpdf / Pandoc / Poppler / LibreOffice 的托管副本）----

  const officeToolsSnapshot = async () => {
    const body: WorkOfficeToolsResponse = workOfficeToolsResponseSchema.parse({
      tools: await listOfficeTools({ toolsDir: options.officeToolsDir }),
      preferences: await readOfficePreferences(options.officeToolsDir),
      dataDir: options.officeToolsDir,
      install: getOfficeToolInstallSnapshots(),
    });
    return body;
  };
  const officeToolId = (request: FastifyRequest): string =>
    String((request.params as { toolId: string }).toolId);

  app.get("/api/work/host/office-tools", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    return reply.send(await officeToolsSnapshot());
  });

  app.patch(
    "/api/work/host/office-tools/preferences",
    async (request, reply) => {
      if (!(await requireLocalAccess(request, reply))) return;
      const parsed = workOfficePreferencesUpdateSchema.safeParse(
        request.body ?? {},
      );
      if (!parsed.success)
        return applicationError(reply, 400, "偏好参数无效。");
      return reply.send(
        await updateOfficePreferences(options.officeToolsDir, parsed.data),
      );
    },
  );

  app.post(
    "/api/work/host/office-tools/:toolId/install",
    async (request, reply) => {
      if (!(await requireLocalAccess(request, reply))) return;
      const registration = findOfficeToolRegistration(officeToolId(request));
      if (!registration) return applicationError(reply, 404, "没有这个工具。");
      const platform = currentOfficePlatform();
      const registered = platform ? registration.packages[platform] : undefined;
      const pinned = options.officeToolPinned
        ? options.officeToolPinned(registration.id, registered ?? null)
        : registered;
      if (!pinned)
        return applicationError(
          reply,
          400,
          `${registration.title} 在当前平台没有提供下载，请使用电脑上已安装的那一份。`,
        );
      const { started, snapshot } = startOfficeToolInstall({
        toolsDir: options.officeToolsDir,
        toolId: registration.id,
        pinned,
      });
      if (!started)
        return applicationError(reply, 409, "安装已在进行中，请轮询状态。");
      return reply.send(workOfficeToolInstallStatusSchema.parse(snapshot));
    },
  );

  app.get(
    "/api/work/host/office-tools/:toolId/install/status",
    async (request, reply) => {
      if (!(await requireLocalAccess(request, reply))) return;
      const toolId = officeToolId(request);
      if (!findOfficeToolRegistration(toolId))
        return applicationError(reply, 404, "没有这个工具。");
      return reply.send(
        workOfficeToolInstallStatusSchema.parse(
          getOfficeToolInstallSnapshot(toolId),
        ),
      );
    },
  );

  app.delete("/api/work/host/office-tools/:toolId", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const registration = findOfficeToolRegistration(officeToolId(request));
    if (!registration) return applicationError(reply, 404, "没有这个工具。");
    try {
      await removeOfficeTool({
        toolsDir: options.officeToolsDir,
        toolId: registration.id,
      });
    } catch (error) {
      if (error instanceof OfficeToolBusyError)
        return applicationError(reply, 409, error.message);
      throw error;
    }
    return reply.send(await officeToolsSnapshot());
  });

  // ---- 文档保存到项目目录（Work 面绑定的那个项目）----
  // 路径不在客户端给：只接 projectId + 项目内相对路径，根目录由项目文件服务按
  // 服务端持有的 work_dir 解析（`validateRelativePath` 拒绝越界与 `.kenfutwork`）。
  // assetId 每次保存新生成——同一身份换内容会被判成冲突写入。

  app.post("/api/work/host/save", async (request, reply) => {
    const actor = await options.localAccess.authenticate(request);
    if (!actor) return unauthorized(reply, "本机接入凭据缺失或无效。");
    const fields: Record<string, string> = {};
    let bytes: Buffer | null = null;
    try {
      for await (const part of request.parts({
        // 全局 multipart 上限 10MB 装不下设计/视频类文档；这里是本机落盘的本地护栏，
        // 不是 agent 治理数值，不进 `packages/shared/src/governance.ts`。
        limits: {
          files: 1,
          fields: 4,
          parts: 5,
          fileSize: WORK_SAVE_MAX_BYTES,
        },
      })) {
        if (part.type === "file") {
          if (part.fieldname !== "file" || bytes)
            return applicationError(reply, 400, "一次只能保存一个文件。");
          bytes = await part.toBuffer();
        } else {
          if (typeof part.value !== "string" || part.fieldname in fields)
            return applicationError(reply, 400, "保存参数无效。");
          fields[part.fieldname] = part.value;
        }
      }
      const input = workSaveFieldsSchema.parse(fields);
      if (!bytes?.byteLength)
        return applicationError(reply, 400, "保存内容为空。");
      await options.projectFiles.publish(
        actor,
        {
          target: { kind: "project", projectId: input.projectId },
          assetId: input.assetId,
          relativePath: input.relativePath,
          mimeType: input.mimeType,
          writeFingerprint: createHash("sha256").update(bytes).digest("hex"),
        },
        bytes,
      );
      return workSaveResponseSchema.parse({
        relativePath: input.relativePath,
      });
    } catch (error) {
      if (error instanceof ProjectFileError)
        return applicationError(reply, error.statusCode, error.message);
      if (isZodError(error))
        return applicationError(reply, 400, "保存参数无效。");
      throw error;
    }
  });

  // ---- 用户字体（Work 引擎页「字体」）----
  // 编辑器是 WASM 自绘、读不到系统字体：用户把 ttf/otf 放进实例数据目录，宿主在
  // 托管编辑器时映射到站点 `fonts/user/` 并生成 manifest，运行时加载字体的编辑器即可用。

  const fontFailure = (
    request: FastifyRequest,
    reply: FastifyReply,
    error: unknown,
    message: string,
  ) => {
    if (error instanceof WorkFontInputError)
      return applicationError(reply, 400, error.message);
    request.log.error({ err: error }, message);
    return applicationError(reply, 500, message);
  };
  const sendFontSnapshot = async (
    request: FastifyRequest,
    reply: FastifyReply,
    added?: Awaited<ReturnType<typeof addFont>>,
  ) => {
    try {
      return reply.send({
        dir: workFontsDir(options.dataDir),
        fonts: await listFonts(options.dataDir),
        ...(added ? { added } : {}),
      });
    } catch (error) {
      return fontFailure(
        request,
        reply,
        error,
        "无法读取字体 请检查字体目录后重试",
      );
    }
  };

  app.get("/api/work/host/fonts", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    return sendFontSnapshot(request, reply);
  });

  app.post("/api/work/host/fonts", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    try {
      // 全局 multipart 上限是 10MB，但中文字体常超过它：这里按字体上限放行。
      const parts = request.parts({
        limits: { fileSize: MAX_FONT_BYTES, files: 1, fields: 0 },
      });
      let fileName: string | null = null;
      let bytes: Buffer | null = null;
      for await (const part of parts) {
        if (part.type !== "file") continue;
        if (bytes)
          return applicationError(reply, 400, "一次只能上传一个字体。");
        fileName = part.filename ?? null;
        bytes = await part.toBuffer();
      }
      if (!fileName || !bytes)
        return applicationError(reply, 400, "请选择一个字体文件。");
      const font = await addFont({
        dataDir: options.dataDir,
        fileName,
        bytes,
      });
      return sendFontSnapshot(request, reply, font);
    } catch (error) {
      if (error instanceof app.multipartErrors.RequestFileTooLargeError)
        return applicationError(
          reply,
          400,
          `请选择不超过 ${MAX_FONT_BYTES / 1024 / 1024} MB 的字体`,
        );
      if (error instanceof app.multipartErrors.FilesLimitError)
        return applicationError(reply, 400, "一次只能上传一个字体");
      if (error instanceof app.multipartErrors.InvalidMultipartContentTypeError)
        return applicationError(reply, 400, "请选择一个字体文件");
      return fontFailure(
        request,
        reply,
        error,
        "无法上传字体 请检查字体目录后重试",
      );
    }
  });

  app.delete("/api/work/host/fonts/:fileName", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const fileName = String((request.params as { fileName: string }).fileName);
    try {
      await removeFont(options.dataDir, fileName);
    } catch (error) {
      return fontFailure(
        request,
        reply,
        error,
        "无法删除字体 请检查字体目录后重试",
      );
    }
    return sendFontSnapshot(request, reply);
  });

  // ---- 编辑器静态托管（WASM iframe 内嵌的承载面）----

  const MIME: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".wasm": "application/wasm",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".ico": "image/x-icon",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
  };

  app.get("/api/work/host/editors/:editorId/*", async (request, reply) => {
    if (!(await requireLocalAccess(request, reply))) return;
    const params = request.params as { editorId: string; "*": string };
    const editor = findEditor(params.editorId);
    if (!editor) return applicationError(reply, 404, "没有这个编辑器。");
    if (!editor.installed)
      return applicationError(
        reply,
        404,
        `${editor.title}尚未落位，请先下载。`,
      );

    let rel: string;
    try {
      rel = decodeURIComponent(params["*"] ?? "");
    } catch {
      return applicationError(reply, 400, "路径不合法。");
    }
    if (
      rel.length === 0 ||
      rel.startsWith("/") ||
      rel.startsWith("\\") ||
      rel.split(/[\\/]/).includes("..")
    )
      return applicationError(reply, 400, "路径不合法。");
    // 落位标记是安装器的内部事实，不对外提供。
    if (rel.split("/").some((segment) => segment.startsWith(".")))
      return applicationError(reply, 404, "没有这个文件。");

    // 用户字体：站点里的 `fonts/user/<文件名>` 与 `fonts/manifest.txt` 由宿主生成，
    // 不要求用户往每个编辑器目录里各放一份。编辑器包自带的 fonts/ 仍优先。
    const userFonts = workFontsDir(options.dataDir);
    if (rel.startsWith("fonts/user/")) {
      const name = rel.slice("fonts/user/".length);
      if (fontFormatOf(name) === null || /[/]/u.test(name))
        return applicationError(reply, 404, "没有这个文件。");
      // 内置开源字体直接读仓库资产，不复制进数据目录。
      const path = bundledFontPath(name) ?? join(userFonts, name);
      if (!existsSync(path))
        return applicationError(reply, 404, "没有这个字体。");
      const fontMime = fontFormatOf(name) === "otf" ? "font/otf" : "font/ttf";
      return reply
        .header("content-type", fontMime)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "no-cache")
        .send(createReadStream(path));
    }
    if (rel === "fonts/manifest.txt") {
      // 编辑器包自带的 fonts/ 仍要能加载（PhotoCraft 靠这份清单发现包内字形）：
      // 宿主生成的用户字体清单接在包内清单后面，而不是覆盖它。
      const bundledPath = join(
        options.editorsDir,
        editor.id,
        "fonts",
        "manifest.txt",
      );
      const userManifest = manifestFor(await listFonts(options.dataDir));
      const bundled = existsSync(bundledPath)
        ? readFileSync(bundledPath, "utf8")
        : "";
      return reply
        .header("content-type", "text/plain; charset=utf-8")
        .header("cache-control", "no-cache")
        .send(
          `${bundled}${bundled && !bundled.endsWith("\n") ? "\n" : ""}${userManifest}`,
        );
    }
    const root = join(options.editorsDir, editor.id) + sep;
    let filePath = join(root, rel);
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      // 上游静态站点全部相对路径、index.html 是唯一页面：无扩展名的路径回落 index.html。
      if (!rel.includes(".")) filePath = join(root, "index.html");
      else return applicationError(reply, 404, "没有这个文件。");
    }
    if (!filePath.startsWith(root))
      return applicationError(reply, 400, "路径不合法。");

    const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
    reply
      .header("content-type", MIME[ext] ?? "application/octet-stream")
      .header("x-content-type-options", "nosniff")
      .header(
        "cache-control",
        ext === ".wasm" || ext === ".js"
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      );
    if (ext === ".html")
      return reply.send(injectEditorShell(readFileSync(filePath, "utf8")));
    return reply.send(createReadStream(filePath));
  });
}

/**
 * 托管编辑器页时注入的宿主脚本（只改 HTML，静态资产原样流式）：
 *
 * - 语言：KenFutWork 的界面是中文；编辑器按 `navigator.language` 选界面语言，用户系统是
 *   英文时它们退回英文（实测 gridcraft 的 web 壳还会主动跳过中日韩，宁可选英文）。
 *   我们的编辑器包已内嵌简体中文字形（`scripts/build-work-editor-zh.mjs`），一律给 `zh-CN`。
 * - 启动：各编辑器自带的 `Loading …` 文案换成统一的 KenFutWork 启动屏；编辑器就绪后淡出，
 *   并向父页发 `kenfutwork:editor-ready`，宿主据此撤掉遮罩（否则只能等 iframe onLoad，
 *   48MB wasm 的编辑器会在自己的英文 Loading 上停好几秒）。
 */
const EDITOR_THEME_SCRIPT = `<script>(function(){
  var TARGET_ORIGIN;
  try{TARGET_ORIGIN=new URL(document.referrer).origin;}catch(error){TARGET_ORIGIN=location.origin;}
  var currentTheme=new URLSearchParams(location.search).get("theme")==="dark"?"dark":"light";
  var nativeMatchMedia=window.matchMedia?window.matchMedia.bind(window):null;
  var queries=[];
  function createQuery(media){
    var listeners=[];
    var query={
      media:media,
      onchange:null,
      get matches(){return media.indexOf("dark")>=0?currentTheme==="dark":currentTheme!=="dark";},
      addEventListener:function(type,listener){if(type==="change"&&listener&&listeners.indexOf(listener)<0)listeners.push(listener);},
      removeEventListener:function(type,listener){var index=listeners.indexOf(listener);if(type==="change"&&index>=0)listeners.splice(index,1);},
      addListener:function(listener){this.addEventListener("change",listener);},
      removeListener:function(listener){this.removeEventListener("change",listener);}
    };
    queries.push({query:query,listeners:listeners});
    return query;
  }
  window.matchMedia=function(media){
    if(media==="(prefers-color-scheme: dark)"||media==="(prefers-color-scheme: light)")return createQuery(media);
    return nativeMatchMedia?nativeMatchMedia(media):{matches:false,media:media};
  };
  function apply(theme){
    var next=theme==="dark"?"dark":"light";
    var changed=next!==currentTheme;
    currentTheme=next;
    var dark=currentTheme==="dark";
    document.documentElement.style.setProperty("--kfw-editor-boot-bg",dark?"#161616":"#fff");
    document.documentElement.style.setProperty("--kfw-editor-boot-filter",dark?"brightness(0) invert(1)":"brightness(0)");
    document.documentElement.style.setProperty("--kfw-editor-boot-border",dark?"rgba(245,245,245,.2)":"rgba(115,115,115,.3)");
    document.documentElement.style.setProperty("--kfw-editor-boot-border-top",dark?"rgba(245,245,245,.75)":"rgba(60,60,60,.75)");
    if(!changed)return;
    queries.forEach(function(entry){
      var event={matches:entry.query.matches,media:entry.query.media};
      entry.listeners.slice().forEach(function(listener){
        if(typeof listener==="function")listener.call(entry.query,event);
        else if(listener&&typeof listener.handleEvent==="function")listener.handleEvent(event);
      });
      if(typeof entry.query.onchange==="function")entry.query.onchange.call(entry.query,event);
    });
  }
  apply(currentTheme);
  window.addEventListener("message",function(event){if(event.origin!==TARGET_ORIGIN||event.source!==parent)return;var data=event.data;if(data&&data.type==="kenfutwork:editor-theme")apply(data.theme);});
})();</script>`;

const EDITOR_SHELL_SCRIPT = `<script>(function(){var TARGET_ORIGIN;try{TARGET_ORIGIN=new URL(document.referrer).origin;}catch(error){TARGET_ORIGIN=location.origin;}try{Object.defineProperty(Navigator.prototype,"language",{get:function(){return "zh-CN";}});Object.defineProperty(Navigator.prototype,"languages",{get:function(){return ["zh-CN","zh"];}});}catch(error){}var BOOT="kfw-editor-boot";function ready(){var el=document.getElementById(BOOT);if(el&&!el.dataset.done){el.dataset.done="1";el.style.opacity="0";setTimeout(function(){el.remove();},220);}try{parent.postMessage({type:"kenfutwork:editor-ready"},TARGET_ORIGIN);}catch(error){}}function boot(){if(document.getElementById(BOOT))return;var style=document.createElement("style");style.textContent="#kfw-editor-boot{position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;background:var(--kfw-editor-boot-bg,#fff);transition:opacity .2s ease}#kfw-editor-boot img{height:56px;width:auto;filter:var(--kfw-editor-boot-filter,brightness(0))}#kfw-editor-boot i{width:24px;height:24px;border:2px solid var(--kfw-editor-boot-border,rgba(115,115,115,.3));border-top-color:var(--kfw-editor-boot-border-top,rgba(60,60,60,.75));border-radius:9999px;animation:kfw-editor-spin .8s linear infinite}@keyframes kfw-editor-spin{to{transform:rotate(360deg)}}";document.head.appendChild(style);var wrap=document.createElement("div");wrap.id=BOOT;wrap.setAttribute("role","status");wrap.innerHTML='<img src="/logo-mark.png" alt=""><i></i>';document.body.appendChild(wrap);}function start(){boot();var hadLoading=!!document.querySelector('[id$="_loading"]');if(hadLoading){var observer=new MutationObserver(function(){if(!document.querySelector('[id$="_loading"]')){observer.disconnect();ready();}});observer.observe(document.body,{childList:true,subtree:true});}else{window.addEventListener("load",function(){setTimeout(ready,300);},{once:true});}window.addEventListener("TrunkApplicationStarted",ready,{once:true});setTimeout(ready,30000);}if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",start,{once:true});}else{start();}})();</script>`;

/** 绑定项目时，让上游编辑器自己的 Blob 导出分支交给宿主保存。 */
const EDITOR_SAVE_TARGET_SCRIPT = `<script>(function(){
  if(window.parent===window || typeof window.showSaveFilePicker!=="function")return;
  var targetOrigin;
  try{targetOrigin=new URL(document.referrer).origin;}catch(error){targetOrigin=location.origin;}
  var pickerProperty=Object.getOwnPropertyDescriptor(window,"showSaveFilePicker");
  var toProject=false;
  function apply(next){
    if(next===toProject)return;
    if(next){
      Object.defineProperty(window,"showSaveFilePicker",{value:undefined,configurable:true});
    }else if(pickerProperty){
      Object.defineProperty(window,"showSaveFilePicker",pickerProperty);
    }else{
      delete window.showSaveFilePicker;
    }
    toProject=next;
  }
  apply(new URLSearchParams(location.search).get("saveTarget")==="project");
  window.addEventListener("message",function(event){
    if(event.source!==parent||event.origin!==targetOrigin)return;
    var data=event.data;
    if(data&&data.type==="kenfutwork:editor-save-target"&&typeof data.toProject==="boolean")apply(data.toProject);
  });
})();</script>`;

/**
 * Craft 的共同保存出口：上游最终都会点击 Blob 锚点；在 iframe 内截住这一次点击，
 * 把字节交给宿主统一下载缝。非 Blob 与普通链接保持原行为，不碰各应用的文档逻辑。
 */
const EDITOR_SAVE_BRIDGE_SCRIPT = `<script>(function(){var TARGET_ORIGIN;try{TARGET_ORIGIN=new URL(document.referrer).origin;}catch(error){TARGET_ORIGIN=location.origin;}if(window.__kfwEditorSaveBridge)return;window.__kfwEditorSaveBridge=true;var nativeClick=HTMLAnchorElement.prototype.click;var sequence=0;HTMLAnchorElement.prototype.click=function(){var anchor=this;if(!anchor.download||!/^blob:/i.test(anchor.href)){return nativeClick.call(anchor);}var saveId=Date.now().toString(36)+"-"+(++sequence);fetch(anchor.href).then(function(response){if(!response.ok)throw new Error("blob read failed");return response.blob();}).then(function(blob){return blob.arrayBuffer().then(function(bytes){parent.postMessage({type:"kenfutwork:editor-save",saveId:saveId,fileName:anchor.download,mimeType:blob.type||"application/octet-stream",bytes:bytes},TARGET_ORIGIN,[bytes]);});}).catch(function(){parent.postMessage({type:"kenfutwork:editor-save-error",saveId:saveId,message:"读取保存内容失败"},TARGET_ORIGIN);});};})();</script>`;

export function injectEditorShell(html: string): string {
  const scripts =
    EDITOR_THEME_SCRIPT +
    EDITOR_SHELL_SCRIPT +
    EDITOR_SAVE_TARGET_SCRIPT +
    EDITOR_SAVE_BRIDGE_SCRIPT;
  const head = /<head[^>]*>/iu.exec(html);
  if (!head) return scripts + html;
  const at = head.index + head[0].length;
  return html.slice(0, at) + scripts + html.slice(at);
}

/**
 * 计算注册表的落位事实：扩展包目录 `<editorsDir>/<id>` 存在即视为
 * 已落位（下载器以「目录完整 + 校验和标记」为口径，手动放置同目录即认）。
 */
export function resolveInstalledEditors(input: {
  editorsDir: string;
}): WorkEditor[] {
  return listWorkEditorRegistrations().map((registration) => {
    const installed = existsSync(join(input.editorsDir, registration.id));
    return workEditorSchema.parse({ ...registration, installed });
  });
}
