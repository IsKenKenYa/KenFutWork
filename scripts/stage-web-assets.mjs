import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(resolve(root, "apps/web/package.json"));
const webPublic = resolve(root, "apps/web/public");
const iconsSource = resolve(
  root,
  "apps/web/src/components/workbench/zcode/public/material-icons",
);
const iconsTarget = resolve(webPublic, "material-icons");
const cmapsSource = join(
  dirname(require.resolve("pdfjs-dist/package.json")),
  "cmaps",
);
const cmapsTarget = resolve(webPublic, "pdfjs/cmaps");

await mkdir(webPublic, { recursive: true });
await rm(resolve(webPublic, "code-ui"), { recursive: true, force: true });
await rm(iconsTarget, { recursive: true, force: true });
await cp(iconsSource, iconsTarget, { recursive: true });
await rm(cmapsTarget, { recursive: true, force: true });
await mkdir(dirname(cmapsTarget), { recursive: true });
await cp(cmapsSource, cmapsTarget, { recursive: true });
process.stdout.write("已准备同页 Web 静态图标与 PDF CMap 资源。\n");
