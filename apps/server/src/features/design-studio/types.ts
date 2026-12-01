import type { ExecutionScopeHandle } from "../execution/scope-service.js";

export type DesignLintSeverity = "error" | "warning" | "info";

export type DesignLintRule =
  | "missing-viewport-meta"
  | "low-contrast"
  | "hardcoded-overflow"
  | "broken-image-src"
  | "broken-stylesheet-href"
  | "missing-img-alt"
  | "missing-control-label"
  | "empty-interactive-button"
  | "undefined-css-var";

export interface DesignLintIssue {
  rule: DesignLintRule;
  severity: DesignLintSeverity;
  filePath: string;
  line: number;
  column?: number;
  message: string;
  snippet?: string;
}

export interface DesignLintInput {
  filePath: string;
  tokensPath?: string | undefined;
}

export interface DesignLintResult {
  filePath: string;
  passed: boolean;
  checkedFiles: string[];
  summary: {
    errors: number;
    warnings: number;
    infos: number;
  };
  issues: DesignLintIssue[];
}

export interface DesignStudioService {
  lint(
    scopeHandle: ExecutionScopeHandle | undefined,
    input: DesignLintInput,
    signal?: AbortSignal,
  ): Promise<DesignLintResult>;
}
