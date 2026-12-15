"use client";

import { autocompletion } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  MySQL,
  PLSQL,
  PostgreSQL,
  StandardSQL,
  sql as sqlLang,
} from "@codemirror/lang-sql";
import {
  defaultHighlightStyle,
  syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder as placeholderExt,
} from "@codemirror/view";
import type { DatabaseEngine } from "@kenfutwork/shared";
import { useEffect, useRef } from "react";
import { format as formatSqlRaw } from "sql-formatter";

export interface SqlCodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  engine: DatabaseEngine;
  /** 表名 → 列名列表，用于 CodeMirror 6 实时表名/列名补全。 */
  schemaMap?: Record<string, readonly string[]>;
  placeholder?: string;
  onRun?: (selectedOrFullSql: string) => void;
  readOnly?: boolean;
  className?: string;
}

function resolveSqlDialect(engine: DatabaseEngine) {
  switch (engine) {
    case "postgresql":
    case "kingbase":
      return PostgreSQL;
    case "mysql":
      return MySQL;
    case "oracle":
    case "dameng":
      return PLSQL;
    default:
      return StandardSQL;
  }
}

export function formatSqlForEngine(
  sql: string,
  engine: DatabaseEngine,
): string {
  const trimmed = sql.trim();
  if (!trimmed || engine === "redis") return sql;
  const language =
    engine === "postgresql" || engine === "kingbase"
      ? "postgresql"
      : engine === "mysql"
        ? "mysql"
        : engine === "oracle" || engine === "dameng"
          ? "plsql"
          : "sql";
  try {
    return formatSqlRaw(sql, {
      language,
      tabWidth: 2,
      keywordCase: "upper",
    });
  } catch {
    return sql;
  }
}

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "13px",
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily:
      'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
    lineHeight: "1.55",
  },
  ".cm-content": {
    padding: "10px 0",
    caretColor: "var(--foreground)",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--muted-foreground)",
    borderRight:
      "1px solid color-mix(in oklab, var(--border) 50%, transparent)",
    paddingLeft: "4px",
    userSelect: "none",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--foreground)",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in oklab, var(--accent) 30%, transparent)",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    border: "1px solid var(--border)",
    borderRadius: "6px",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-foreground)",
  },
});

export function SqlCodeEditor({
  value,
  onChange,
  engine,
  schemaMap,
  placeholder = "输入 SQL，按 Ctrl+Enter 运行（支持选中局部执行）...",
  onRun,
  readOnly = false,
  className = "",
}: SqlCodeEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const runKeymap = keymap.of([
      {
        key: "Mod-Enter",
        run: (view) => {
          const sel = view.state.selection.main;
          const text = sel.empty
            ? view.state.doc.toString()
            : view.state.sliceDoc(sel.from, sel.to);
          onRunRef.current?.(text);
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        history(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        autocompletion(),
        runKeymap,
        keymap.of([...defaultKeymap, ...historyKeymap]),
        placeholderExt(placeholder),
        editorTheme,
        languageCompartmentRef.current.of(
          engine === "redis"
            ? []
            : sqlLang({
                dialect: resolveSqlDialect(engine),
                ...(schemaMap ? { schema: schemaMap } : {}),
                upperCaseKeywords: true,
              }),
        ),
        readOnlyCompartmentRef.current.of(EditorState.readOnly.of(readOnly)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: container,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // 仅在挂载/卸载时重建编辑器实例，方言/只读/内容通过事务热更新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: languageCompartmentRef.current.reconfigure(
        engine === "redis"
          ? []
          : sqlLang({
              dialect: resolveSqlDialect(engine),
              ...(schemaMap ? { schema: schemaMap } : {}),
              upperCaseKeywords: true,
            }),
      ),
    });
  }, [engine, schemaMap]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure(
        EditorState.readOnly.of(readOnly),
      ),
    });
  }, [readOnly]);

  return (
    <div
      ref={containerRef}
      data-testid="database-sql-editor"
      className={`h-full w-full overflow-hidden bg-background ${className}`}
    />
  );
}
