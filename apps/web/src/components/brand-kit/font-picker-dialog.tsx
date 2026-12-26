"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { GoogleFontItem } from "../../lib/font-api";
import { fetchGoogleFonts } from "../../lib/font-api";

interface FontPickerDialogProps {
  open: boolean;
  onClose: () => void;
  onSelect: (font: {
    family: string;
    variant: string;
    category: string;
  }) => void;
}

const CATEGORIES = [
  { value: "", label: "全部字体" },
  { value: "sans-serif", label: "Sans-serif" },
  { value: "serif", label: "Serif" },
  { value: "display", label: "Display" },
  { value: "handwriting", label: "Handwriting" },
  { value: "monospace", label: "Monospace" },
];

const PAGE_SIZE = 50;

export function FontPickerDialog({
  open,
  onClose,
  onSelect,
}: FontPickerDialogProps) {
  const [fonts, setFonts] = useState<GoogleFontItem[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [selected, setSelected] = useState<GoogleFontItem | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const loadedRef = useRef<Set<string>>(new Set());
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const listRef = useRef<HTMLDivElement>(null);

  // Fetch fonts on open / search / category change
  useEffect(() => {
    if (!open) return;
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(
      async () => {
        try {
          const result = await fetchGoogleFonts(
            search || undefined,
            category || undefined,
          );
          setFonts(result);
          setVisibleCount(PAGE_SIZE);
        } catch {
          // API failure — keep current list or show empty
          setFonts([]);
        }
      },
      search ? 300 : 0,
    );
    return () => clearTimeout(searchTimer.current);
  }, [open, search, category]);

  // Load Google Fonts CSS for visible items (side-effect in useEffect, not during render)
  const visibleFamilies = useMemo(
    () => (open ? fonts.slice(0, visibleCount).map((f) => f.family) : []),
    [open, fonts, visibleCount],
  );
  useEffect(() => {
    for (const family of visibleFamilies) {
      if (loadedRef.current.has(family)) continue;
      loadedRef.current.add(family);
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}&display=swap`;
      document.head.appendChild(link);
    }
  }, [visibleFamilies]);

  // Scroll handler for loading more
  const handleScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 100) {
      setVisibleCount((c) => Math.min(c + PAGE_SIZE, fonts.length));
    }
  }, [fonts.length]);

  const handleAdd = useCallback(() => {
    if (!selected) return;
    onSelect({
      family: selected.family,
      variant: selected.variants.includes("regular")
        ? "regular"
        : (selected.variants[0] ?? "400"),
      category: selected.category,
    });
    onClose();
  }, [selected, onSelect, onClose]);

  if (!open) return null;

  const visibleFonts = fonts.slice(0, visibleCount);
  // Font CSS is loaded via useEffect above (visibleFamilies), not during render

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        size="auto"
        showCloseButton={false}
        aria-modal="true"
        aria-describedby={undefined}
        overlayClassName="bg-black/45"
        className="flex max-h-[min(88dvh,520px)] w-[420px] flex-col gap-0 p-0"
      >
        <DialogTitle className="sr-only">选择字体</DialogTitle>
        {/* Search */}
        <div className="p-3 border-b border-border">
          <input
            type="text"
            placeholder="搜索字体..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full px-3 py-1.5 text-sm border border-input-border bg-input text-foreground rounded-lg outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          />
        </div>

        {/* Category filter */}
        <div className="px-3 py-2 border-b">
          <Select
            value={category}
            onValueChange={(next) => {
              if (typeof next === "string") setCategory(next);
            }}
            items={CATEGORIES.map((c) => ({ value: c.value, label: c.label }))}
          >
            <SelectTrigger
              aria-label="字体分类"
              className="border-0 px-2 py-1 shadow-none"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CATEGORIES.map((c) => (
                <SelectItem key={c.value} value={c.value}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Font list */}
        <div
          ref={listRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto min-h-0"
        >
          {visibleFonts.map((font) => (
            <button
              key={font.family}
              type="button"
              onClick={() => setSelected(font)}
              className={`w-full px-4 py-2 text-left text-base hover:bg-muted cursor-pointer ${
                selected?.family === font.family ? "bg-muted" : ""
              }`}
              style={{ fontFamily: `"${font.family}", sans-serif` }}
            >
              {font.family}
            </button>
          ))}
          {fonts.length === 0 && (
            <p className="p-4 text-sm text-muted-foreground text-center">
              {search ? "未找到匹配字体" : "加载中..."}
            </p>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 p-3 border-t">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-sm border rounded-lg hover:bg-muted cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleAdd}
            disabled={!selected}
            className="px-4 py-1.5 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 disabled:opacity-40 cursor-pointer"
          >
            添加
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
