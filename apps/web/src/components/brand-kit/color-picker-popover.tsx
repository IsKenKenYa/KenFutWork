"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { HexColorPicker } from "react-colorful";
import { Button, Input, Surface } from "@/components/ui";
import { cn } from "../../lib/utils";

interface ColorPickerPopoverProps {
  open: boolean;
  onClose: () => void;
  onSave: (name: string, hex: string) => void;
  initialName?: string;
  initialHex?: string;
  mode: "create" | "edit";
  anchorRef: React.RefObject<HTMLElement | null>;
}

const HEX_RE = /^[0-9A-Fa-f]{6}$/;

function normalizeHex(raw: string): string | null {
  const cleaned = raw.replace(/^#/, "");
  if (HEX_RE.test(cleaned)) return `#${cleaned.toUpperCase()}`;
  return null;
}

export function ColorPickerPopover({
  open,
  onClose,
  onSave,
  initialName = "",
  initialHex = "#6366F1",
  mode,
  anchorRef,
}: ColorPickerPopoverProps) {
  const [name, setName] = useState(initialName);
  const [hex, setHex] = useState(initialHex);
  const [hexInput, setHexInput] = useState(initialHex.replace("#", ""));
  const containerRef = useRef<HTMLDivElement>(null);

  // Sync initial values when popover opens
  useEffect(() => {
    if (open) {
      setName(initialName);
      setHex(initialHex);
      setHexInput(initialHex.replace("#", ""));
    }
  }, [open, initialName, initialHex]);

  // Outside click detection
  useEffect(() => {
    if (!open) return;

    function handleMouseDown(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node) &&
        anchorRef.current &&
        !anchorRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    }

    document.addEventListener("mousedown", handleMouseDown);
    return () => document.removeEventListener("mousedown", handleMouseDown);
  }, [open, onClose, anchorRef]);

  const handlePickerChange = useCallback((newHex: string) => {
    const upper = newHex.toUpperCase();
    setHex(upper);
    setHexInput(upper.replace("#", ""));
  }, []);

  const handleHexInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      setHexInput(raw);
      const normalized = normalizeHex(raw);
      if (normalized) setHex(normalized);
    },
    [],
  );

  const handleSave = useCallback(() => {
    const trimmedName = name.trim() || hex;
    onSave(trimmedName, hex);
    onClose();
  }, [name, hex, onSave, onClose]);

  if (!open) return null;

  return (
    <Surface
      ref={containerRef}
      variant="elevated"
      padding="sm"
      className={cn(
        "absolute z-50 flex w-[260px] flex-col gap-2.5 rounded-2xl shadow-lg",
      )}
    >
      {/* Name input */}
      <Input
        type="text"
        size="sm"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="颜色名称"
      />

      {/* Color picker */}
      <div className="[&_.react-colorful]:!w-full [&_.react-colorful]:!h-[160px] [&_.react-colorful]:rounded-lg">
        <HexColorPicker color={hex} onChange={handlePickerChange} />
      </div>

      {/* Preview + hex input */}
      <div className="flex items-center gap-2">
        <div
          className="h-8 w-8 shrink-0 rounded-lg border border-border"
          style={{ backgroundColor: hex }}
        />
        <div className="flex flex-1 items-center gap-0.5 rounded-[var(--kf-radius-md)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] px-2 py-1 text-sm">
          <span className="text-muted-foreground">#</span>
          <input
            type="text"
            aria-label="十六进制色值"
            value={hexInput}
            onChange={handleHexInputChange}
            maxLength={6}
            className="w-full bg-transparent font-mono text-sm uppercase outline-none"
          />
        </div>
      </div>

      {/* Actions */}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button type="button" size="sm" onClick={handleSave}>
          {mode === "create" ? "添加" : "保存"}
        </Button>
      </div>
    </Surface>
  );
}
