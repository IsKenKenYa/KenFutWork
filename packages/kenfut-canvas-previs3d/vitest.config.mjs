import { defineConfig } from "vitest/config";

// .mjs on purpose: avoids .vite-temp TS-config bundling inside node_modules.
export default defineConfig({
  oxc: {
    jsx: { runtime: "automatic" },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    testTimeout: 20_000,
  },
});
