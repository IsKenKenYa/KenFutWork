import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { NextConfig } from "next";

/**
 * 读取仓库根 `.env.local`（server 用 `--env-file` 读同一个文件）。
 *
 * 为什么要在 web 侧也读：Next 默认只看 `apps/web/.env*` 与 shell 环境，于是
 * 「改一个文件配好前后端」做不到——`NEXT_PUBLIC_SERVER_BASE_URL`（请求 baseUrl）
 * 写在根文件里对 web 无效。这里在配置期显式加载一次：**已存在的环境变量优先**
 * （shell/CI 注入的不会被覆盖），只补缺的键。
 *
 * 解析刻意不用正则：按换行切、`trim()` 收掉行尾 CR，全程普通字符串。
 */
function loadRootEnvLocal(): void {
  const file = path.resolve(process.cwd(), "..", "..", ".env.local");
  if (!existsSync(file)) return;
  for (const rawLine of readFileSync(file, "utf8").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    const first = value.slice(0, 1);
    const last = value.slice(-1);
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadRootEnvLocal();

const zcodeRoot = path.resolve(process.cwd(), "src/components/workbench/zcode");
const docxWasmPath = path.resolve(
  zcodeRoot,
  "node_modules/@extend-ai/react-docx/dist/docx_wasm_bg.wasm",
);
const xlsxWasmPath = path.resolve(
  zcodeRoot,
  "node_modules/@extend-ai/react-xlsx/dist/duke_sheets_wasm_bg.wasm",
);

const nextConfig: NextConfig = {
  output: "export",
  // zcode 源码中的图片静态导入按 URL 字符串消费（与 Vite 行为一致）。
  images: {
    disableStaticImages: true,
    unoptimized: true,
  },
  // Next 16 dev 默认把 127.0.0.1 视为跨源，直接拦截 /_next/*（含 HMR）资源请求。
  allowedDevOrigins: ["127.0.0.1"],
  // 开发代理下的 SSE 必须不压缩：`/api/code-ui/events` 是长连接事件流。
  compress: false,
  // 开发期只保留最近活跃的少量页面在内存里，避免长期运行后旧路由堆积。
  onDemandEntries: {
    maxInactiveAge: 25 * 1000,
    pagesBufferLength: 2,
  },
  experimental: {
    proxyTimeout: 12 * 60 * 1000,
    // 显著降低 Webpack 模式下的堆内存峰值。
    webpackMemoryOptimizations: true,
    // 启动时不预编译未访问的路由，减少冷启动卡顿与初始内存占用。
    preloadEntriesOnStart: false,
  },
  turbopack: {
    resolveAlias: {
      "@zui": "./src/components/workbench/zcode",
      "@zui/*": "./src/components/workbench/zcode/*",
      "@extend-ai/react-docx/docx_wasm_bg.wasm":
        "./src/components/workbench/zcode/node_modules/@extend-ai/react-docx/dist/docx_wasm_bg.wasm",
      "@extend-ai/react-xlsx/duke_sheets_wasm_bg.wasm":
        "./src/components/workbench/zcode/node_modules/@extend-ai/react-xlsx/dist/duke_sheets_wasm_bg.wasm",
    },
    rules: {
      "*.mjs": [
        {
          condition: { query: /url/ },
          type: "asset",
        },
      ],
      "*.wasm": {
        type: "asset",
      },
      "*.png": {
        type: "asset",
      },
      "*.svg": {
        type: "asset",
      },
      "*.jpg": {
        type: "asset",
      },
      "*.jpeg": {
        type: "asset",
      },
      "*.webp": {
        type: "asset",
      },
      "*.gif": {
        type: "asset",
      },
      "*.mp3": {
        type: "asset",
      },
      "*.wav": {
        type: "asset",
      },
      "*.ogg": {
        type: "asset",
      },
    },
  },
  webpack: (config, { dev }) => {
    if (dev) {
      // 限制 watch 范围，避免扫描 monorepo 根下的 references/target/数据目录导致内存与句柄暴涨。
      config.watchOptions = {
        ...(config.watchOptions ?? {}),
        ignored: [
          "**/.git/**",
          "**/node_modules/**",
          "**/references/**",
          "**/target/**",
          "**/.kenfutwork-data/**",
          "**/release/**",
        ],
      };
      // 超过 5000 模块（zcode + excalidraw + shiki + mermaid）下默认 cheap-module-source-map 会占用数 GB 堆内存。
      // 关闭开发态全量 source map 后可把 next-server 内存显著压低并减少 desktop 卡顿。
      config.devtool = false;
    }
    config.resolve ??= {};
    config.resolve.alias = {
      ...(config.resolve.alias ?? {}),
      "@zui": zcodeRoot,
      "@extend-ai/react-docx/docx_wasm_bg.wasm": docxWasmPath,
      "@extend-ai/react-xlsx/duke_sheets_wasm_bg.wasm": xlsxWasmPath,
    };
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      ".js": [".ts", ".tsx", ".js"],
      ".jsx": [".tsx", ".jsx"],
    };
    config.module ??= {};
    config.module.rules ??= [];
    config.module.rules.push(
      {
        test: /@pierre[\\/]diffs[\\/]dist[\\/]worker[\\/]worker(-portable)?\.js$/,
        sideEffects: true,
      },
      {
        resourceQuery: /url/,
        type: "asset/resource",
      },
      {
        test: /\.(png|svg|jpg|jpeg|webp|gif|wasm|mp3|wav|ogg|woff2?|ttf|eot)$/i,
        type: "asset/resource",
      },
    );
    return config;
  },
  env: {
    // 显式 env 白名单（webpack DefinePlugin 的唯一来源）。
    NEXT_PUBLIC_SERVER_BASE_URL: process.env.NEXT_PUBLIC_SERVER_BASE_URL,
  },
};

// 开发期同源代理：/api/* 一律经 dev server 代理到本地 API（3001），避免跨域。
if (process.env.NODE_ENV !== "production") {
  nextConfig.rewrites = async () => ({
    beforeFiles: [
      {
        source: "/api/:path*",
        destination: "http://127.0.0.1:3001/api/:path*",
      },
    ],
  });
}

export default nextConfig;
