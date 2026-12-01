import { useCallback, useMemo, useRef } from "react";

interface PreviewPaneInlineEditorProps {
  value: string;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  saving: boolean;
  saveError: string | null;
  fontSizePx: number;
  editorLabel: string;
  lineNumbersLabel: string;
}

/** 轻量内联文本编辑器：提供等宽编辑框、同步行号栏、Cmd/Ctrl+S 快捷保存与错误提示。 */
export function PreviewPaneInlineEditor({
  value,
  onChange,
  onSave,
  saving,
  saveError,
  fontSizePx,
  editorLabel,
  lineNumbersLabel,
}: PreviewPaneInlineEditorProps) {
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const lineCount = useMemo(() => value.split(/\r?\n/).length, [value]);
  const lineNumbers = useMemo(
    () => Array.from({ length: lineCount }, (_, index) => index + 1),
    [lineCount],
  );

  const handleTextareaScroll = useCallback(
    (event: React.UIEvent<HTMLTextAreaElement>) => {
      if (gutterRef.current) {
        gutterRef.current.scrollTop = event.currentTarget.scrollTop;
      }
    },
    [],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        onSave();
      }
    },
    [onSave],
  );

  const editorFontSize = `${fontSizePx}px`;

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-preview-pane-inline-editor="true"
    >
      {saveError ? (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-ui-sm text-destructive"
        >
          {saveError}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={gutterRef}
          aria-label={lineNumbersLabel}
          className="shrink-0 select-none overflow-hidden border-r border-border bg-surface/30 px-2.5 py-3 text-right font-mono leading-6 text-foreground-subtlest tabular-nums"
          style={{ fontSize: editorFontSize }}
        >
          {lineNumbers.map((lineNumber) => (
            <div key={lineNumber} className="h-6">
              {lineNumber}
            </div>
          ))}
        </div>
        <textarea
          aria-label={editorLabel}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onScroll={handleTextareaScroll}
          onKeyDown={handleKeyDown}
          disabled={saving}
          spellCheck={false}
          wrap="off"
          className="h-full min-w-0 flex-1 resize-none overflow-auto bg-transparent px-3 py-3 font-mono leading-6 text-foreground outline-none disabled:opacity-70"
          style={{ fontSize: editorFontSize }}
        />
      </div>
    </div>
  );
}
