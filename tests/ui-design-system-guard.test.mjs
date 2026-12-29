import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(dirname, "..");

function walkFiles(relDir, matcher, out = []) {
  const absDir = path.join(rootDir, relDir);
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name.startsWith("dist") ||
      entry.name === ".next"
    ) {
      continue;
    }
    const relPath = path.posix.join(relDir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(relPath, matcher, out);
    } else if (matcher.test(entry.name)) {
      out.push(relPath);
    }
  }
  return out.sort();
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:])\/\/.*$/gmu, "$1");
}

/**
 * 历史手搓全屏弹窗（fixed inset-0 + dialog）只许减不许增（Phase 6 逐步迁移至 @kenfutwork/ui Dialog）。
 */
const LEGACY_ADHOC_MODAL_ALLOWLIST = new Set([
  "apps/web/src/components/database/ConnectionFormDialog.tsx",
  "apps/web/src/components/database/DataGridPanel.tsx",
  "apps/web/src/components/database/DatabaseActionDialog.tsx",
  "apps/web/src/components/database/DatabaseWorkbenchHosts.tsx",
  "apps/web/src/components/database/PolicyAndAuditPanel.tsx",
  "apps/web/src/components/database/RedisBrowserPanel.tsx",
  "apps/web/src/components/database/TableStructureDesigner.tsx",
  "apps/web/src/components/model-edit-dialog.tsx",
  "apps/web/src/components/workbench/zcode/ToolCallBlocks/ToolOutputFullTextLink.tsx",
  "apps/web/src/components/workbench/zcode/host/GroupChatCreateDialog.tsx",
]);

/**
 * 历史 ZCode 内部 Radix UI 直接导入只许减不许增（Phase 6 吸收归一后清零）。
 */
const LEGACY_ZCODE_RADIX_PREFIX =
  "apps/web/src/components/workbench/zcode/components/ui/";
const LEGACY_ZCODE_RADIX_EXTRA = new Set([
  "apps/web/src/components/workbench/zcode/components/ai-elements/reasoning.tsx",
]);
const LEGACY_ZCODE_RADIX_MAX_COUNT = 21;

test("禁止在 apps/web 新增手搓 fixed inset-0 全屏弹窗（必须复用 @kenfutwork/ui Dialog）", () => {
  const files = walkFiles("apps/web/src", /\.tsx$/u);
  const violations = [];

  for (const relPath of files) {
    const content = stripComments(
      readFileSync(path.join(rootDir, relPath), "utf8"),
    );
    const hasFixedBackdrop = /\bfixed\s+inset-0\b/u.test(content);
    const hasDialogSemantics = /\brole=["']dialog["']|\baria-modal=/u.test(
      content,
    );
    if (
      hasFixedBackdrop &&
      hasDialogSemantics &&
      !LEGACY_ADHOC_MODAL_ALLOWLIST.has(relPath)
    ) {
      violations.push(relPath);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `发现新增手搓弹窗，请改用 @kenfutwork/ui Dialog / ConfirmDialog / Sheet：\n${violations.join("\n")}`,
  );
});

test("禁止在 packages/ui 之外新增直接导入 radix-ui（ZCode 存量受棘轮上限约束）", () => {
  const files = walkFiles("apps/web/src", /\.tsx?$/u);
  const outsideViolations = [];
  const legacyZcodeFiles = [];

  for (const relPath of files) {
    const content = stripComments(
      readFileSync(path.join(rootDir, relPath), "utf8"),
    );
    if (/from\s+["'](?:radix-ui|@radix-ui\/react-[^"']+)["']/u.test(content)) {
      if (
        relPath.startsWith(LEGACY_ZCODE_RADIX_PREFIX) ||
        LEGACY_ZCODE_RADIX_EXTRA.has(relPath)
      ) {
        legacyZcodeFiles.push(relPath);
      } else {
        outsideViolations.push(relPath);
      }
    }
  }

  assert.deepEqual(
    outsideViolations,
    [],
    `apps/web 业务代码禁止直接导入 radix-ui，请从 @kenfutwork/ui 或 @/components/ui/* 引入：\n${outsideViolations.join("\n")}`,
  );
  assert.ok(
    legacyZcodeFiles.length <= LEGACY_ZCODE_RADIX_MAX_COUNT,
    `zcode/components/ui 存量 Radix 直接导入超出棘轮上限 (${legacyZcodeFiles.length} > ${LEGACY_ZCODE_RADIX_MAX_COUNT})`,
  );
});

test("apps/web/src/components/ui/* 必须保持为 @kenfutwork/ui 薄转发层", () => {
  const files = walkFiles("apps/web/src/components/ui", /\.tsx?$/u);
  assert.ok(files.length > 0, "未找到 apps/web/src/components/ui/ 转发文件");

  const violations = [];
  for (const relPath of files) {
    const content = stripComments(
      readFileSync(path.join(rootDir, relPath), "utf8"),
    );
    if (!content.includes('"@kenfutwork/ui"')) {
      violations.push(`${relPath}: 缺少从 @kenfutwork/ui 的转发`);
    }
    if (/\bfunction\s+[A-Z]/u.test(content)) {
      violations.push(
        `${relPath}: 不得在薄转发层本地实现组件，请统一沉淀进 packages/ui`,
      );
    }
  }

  assert.deepEqual(violations, []);
});

test("@kenfutwork/ui 严禁 transition-all 与全局禁用键盘焦点环", () => {
  const uiFiles = walkFiles("packages/ui/src", /\.(tsx?|css)$/u).filter(
    (relPath) => !relPath.includes(".test."),
  );
  const transitionViolations = [];
  const focusViolations = [];

  for (const relPath of uiFiles) {
    const content = stripComments(
      readFileSync(path.join(rootDir, relPath), "utf8"),
    );
    if (/\btransition-all\b/u.test(content)) {
      transitionViolations.push(relPath);
    }
    if (/outline\s*:\s*none\s*!important/iu.test(content)) {
      focusViolations.push(relPath);
    }
  }

  const globalsCss = stripComments(
    readFileSync(path.join(rootDir, "apps/web/src/app/globals.css"), "utf8"),
  );
  if (/outline\s*:\s*none\s*!important/iu.test(globalsCss)) {
    focusViolations.push("apps/web/src/app/globals.css");
  }

  assert.deepEqual(
    transitionViolations,
    [],
    `禁止在 @kenfutwork/ui 使用 transition-all，请显式列出合成层属性：\n${transitionViolations.join("\n")}`,
  );
  assert.deepEqual(
    focusViolations,
    [],
    `禁止使用 outline: none !important 破坏键盘 :focus-visible 焦点环：\n${focusViolations.join("\n")}`,
  );
});

test("@kenfutwork/ui 三层组件禁止硬编码十六进制色值（必须消费 --kf-* 令牌）", () => {
  const componentDirs = [
    "packages/ui/src/primitives",
    "packages/ui/src/patterns",
    "packages/ui/src/agent",
  ];
  const violations = [];

  for (const dir of componentDirs) {
    const files = walkFiles(dir, /\.tsx?$/u).filter(
      (relPath) => !relPath.includes(".test."),
    );
    for (const relPath of files) {
      const content = stripComments(
        readFileSync(path.join(rootDir, relPath), "utf8"),
      );
      const matches = content.match(/#[0-9a-fA-F]{3,8}\b/gu);
      if (matches && matches.length > 0) {
        violations.push(`${relPath}: ${matches.join(", ")}`);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `组件层禁止写死十六进制颜色，请改用 --kf-* 语义令牌：\n${violations.join("\n")}`,
  );
});
