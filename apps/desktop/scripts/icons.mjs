#!/usr/bin/env node
/**
 * 生成桌面端图标集 + 应用内品牌图（**换标只跑这一条命令**）。
 *
 * 用法：`node scripts/icons.mjs`（在 apps/desktop 下）
 *
 * 两步：
 * 1. **合成应用图标**：源标（`docs/视觉设计/logo/新版.png`，蓝 KF）叠在**白色圆角贴片**上
 *    —— 用户口径「图标后面加上白色背景，圆角还是之前的小米图标同版圆角」：圆角取 22%，
 *    与上一版（岚配色圆角方块）的 clip 半径一致（112/512 ≈ 21.9%）。
 *    合成结果同时落到 `docs/视觉设计/logo/应用图标-白底圆角.png`（可入库的定稿）、
 *    `apps/web/public/logo.png`（应用内品牌图）与 `apps/web/public/app-icon.png`（启动页等）。
 * 2. **出整套平台图标**：交给 Tauri 自带的 `tauri icon`（ico、icns、png、Square 系列、android、ios），
 *    比手写 ICO 打包器可靠，也保证与框架约定一致。
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const iconsDir = join(import.meta.dirname, "..", "src-tauri", "icons");
const publicDir = join(repoRoot, "apps", "web", "public");
const designDir = join(repoRoot, "docs", "视觉设计", "logo");

// sharp 是 apps/server 的依赖（图片生成 provider 用它）；按它的包位置解析，不给桌面壳加依赖
const require = createRequire(join(repoRoot, "apps", "server", "package.json"));
const sharp = require("sharp");

/** 品牌标候选源（按优先级）：当前定稿在前。 */
const SOURCES = ["新版.png"].map((name) => join(designDir, name));
const source = SOURCES.find((path) => existsSync(path));
if (!source) {
  console.error(`找不到品牌标源文件，试过：\n${SOURCES.join("\n")}`);
  process.exit(1);
}

/**
 * 白底圆角贴片参数：1024 画布、圆角 22%（≈上一版方块图标）、标占 **80%**。
 *
 * 取值沿革（每次都拿真机截图量过；下一轮要调只改这一个常量）：
 *   - 68% → 84% → 92% → 100%：用户反复要「标再大一点」，到 100% 时标顶满贴片（左右 0 白边）；
 *   - 100% → 86%：用户「还是要留点边距」；
 *   - 86% → 79%：用户「边距改为现在的 150%」——我把「边距」当成白边宽度，左右 7% → 10.5%；
 *   - 79% → 94%：用户「为什么桌面端还是这么大白边」，白边收到左右各约 3%；
 *   - 94% → 89%：用户「现在边距又太小了，再大一点」，左右白边回到约 5.5%；
 *   - 89% → 85%：用户指着桌面图标「我要这个大小稍微小一点的那种，85 吧」——左右白边约 7.5%；
 *   - 85% → **80%**：用户「图标改成 0.8 吧」——左右白边约 10%
 *     （1024 画布上墨迹约 819px，36px 任务栏图标上约 3.6px）；
 *   - 80% → 90% → **80%**（2026-09-26 一日两调）：用户先「全部改成 90%」，看到 90% 的
 *     桌面标与向导观感差异后又拍板「改成 80%，不要隐形框！！！」——**墨迹一律以可见
 *     白块为尺**：桌面 = 白块的 80%、应用内 = 框的 80%、向导 = 白块的 80%（installer-art
 *     的图框 = 白块本身，隐形小框废除）。白边约 10%。
 *
 * 校验方式：量 `docs/视觉设计/logo/应用图标-白底圆角.png` 的「墨迹宽度 / 1024」。注意标是
 * 805×721、比高宽，`fit: contain` 下**左右是受限边**，这里的百分比说的都是左右那一侧；
 * 上下白边按比例自然更大（0.80 时约 15%）。
 */
const CANVAS = 1024;
const RADIUS = Math.round(CANVAS * 0.22);
const MARK = Math.round(CANVAS * 0.8);

const tile = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}">
     <rect width="${CANVAS}" height="${CANVAS}" rx="${RADIUS}" ry="${RADIUS}" fill="#FFFFFF"/>
   </svg>`,
);
/**
 * 源图自带**透明边距**（GPT 生成的 1254×1254 里字形只占中间一块）。不裁掉它，字形在白底块里
 * 只占 ~60%，桌面上看着就"小一圈"（用户口径：桌面显示的和预览的不一样）。
 * 先 trim 再缩放，字形才真正顶满。
 */
const trimmedSource = await sharp(source)
  .trim({ threshold: 1 })
  .png()
  .toBuffer();
const mark = await sharp(trimmedSource)
  .resize(MARK, MARK, {
    fit: "contain",
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  })
  .png()
  .toBuffer();
const composed = await sharp(tile)
  .composite([{ input: mark, gravity: "center" }])
  .png({ compressionLevel: 9 })
  .toBuffer();

const composedPath = join(designDir, "应用图标-白底圆角.png");
await sharp(composed).toFile(composedPath);
copyFileSync(composedPath, join(publicDir, "logo.png"));
copyFileSync(composedPath, join(publicDir, "app-icon.png"));
/**
 * favicon / apple-touch-icon 也吃这一份。
 *
 * 2026-09-20 踩过：这两个以前是手工放的一次性文件，所有图标重出都没动过它们 —— 而
 * **WebView2 拿页面 favicon 当窗口图标**（任务栏那枚就是它），于是 exe 的图标换了好几轮，
 * 任务栏一直是 15:42 那张老图，用户看到的「89→85 差了不止一点点」其实是两套图在打架。
 * 并进这条命令，以后换图标不可能再漏。
 */
for (const [name, size] of [
  ["favicon.png", 64],
  ["apple-touch-icon.png", 180],
]) {
  await sharp(composed)
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toFile(join(publicDir, name));
}
/**
 * logo-mark.png（应用内裸标记）也并入这条链：**同一份 mark** 居中放进 1024² 透明画布后
 * 等比缩放到 256² 调色板 PNG（页面最大以 56px 渲染，256² 提供 4x 高清余量，体积从 410 KB 压至约 10 KB）：
 * 墨迹与桌面图标逐像素同位（宽 80%，标是宽标、高自然 ~71.6%），应用内和桌面观感一致
 * （2026-09-26 用户口径「所有图标都保持占比 80%」；此前的 805×721 裁边版在 size-* 方框里
 * 还会被水平拉伸 ~11%，正方形画布顺带治掉）。
 */
await sharp({
  create: {
    width: CANVAS,
    height: CANVAS,
    channels: 4,
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  },
})
  .composite([{ input: mark, gravity: "center" }])
  .resize(256, 256)
  .png({ compressionLevel: 9, palette: true })
  .toFile(join(publicDir, "logo-mark.png"));
console.log(
  `应用图标已合成（白底圆角 ${RADIUS}/${CANVAS}）：${composedPath}\n` +
    `  同时写入 apps/web/public/{logo.png, app-icon.png, favicon.png, apple-touch-icon.png, logo-mark.png}`,
);

console.log(`再用 tauri icon 出整套平台图标 → ${iconsDir}`);
// 直接用 node 跑 Tauri CLI：不经过 pnpm / PATH（2026-09-19 真机上机器级 PATH 被别的软件改坏过，
// 那会儿 `pnpm`、`powershell` 这些靠 PATH 解析的启动器全都失灵，脚本得能扛住）
const result = spawnSync(
  process.execPath,
  [
    join(
      repoRoot,
      "apps",
      "desktop",
      "node_modules",
      "@tauri-apps",
      "cli",
      "tauri.js",
    ),
    "icon",
    composedPath,
    "-o",
    iconsDir,
  ],
  { cwd: join(repoRoot, "apps", "desktop"), stdio: "inherit" },
);
if (result.status !== 0) {
  console.error(
    "tauri icon 失败（需要 tauri CLI：pnpm --filter @kenfutwork/desktop exec tauri --version）",
  );
  process.exit(result.status ?? 1);
}
console.log(
  "图标已更新：exe 资源图标 / 安装包向导图标 / 开始菜单与任务栏图标都吃这一份；" +
    "接着重跑 pnpm --filter @kenfutwork/desktop build 让安装包带上新图标。",
);
