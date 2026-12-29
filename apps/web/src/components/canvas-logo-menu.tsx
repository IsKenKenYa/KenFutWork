"use client";

import { useGlass } from "@kenfutwork/ui";
import {
  Copy,
  Download,
  ImagePlus,
  Maximize2,
  Menu,
  Plus,
  Redo2,
  Trash2,
  Undo2,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useToast } from "@/components/toast";
import * as Classic from "@/components/ui/dropdown-menu";
import { exportCanvasAssets, restoreCanvasAssets } from "@/lib/server-api";
import type { KenFutCanvasHostActions } from "./canvas/kenfut-canvas-host";

const classicMenu = {
  Root: Classic.DropdownMenu,
  Trigger: Classic.DropdownMenuTrigger,
  Content: Classic.DropdownMenuContent,
  Group: Classic.DropdownMenuGroup,
  Item: Classic.DropdownMenuItem,
  Shortcut: Classic.DropdownMenuShortcut,
  Separator: Classic.DropdownMenuSeparator,
};

interface CanvasLogoMenuProps {
  accessToken: string | null;
  canvasId: string;
  canvasName?: string;
  onCanvasSync: () => Promise<void>;
  prepareCanvas: () => Promise<string | null>;
  /** 建/删画布由宿主工作台执行（见 `canvas-editor-bridge`）。 */
  onNewCanvas: () => void;
  onDeleteCanvas: () => void;
  /** 项目名——导出画布时用作文件名（缺省回落到 canvas）。 */
  projectName?: string | undefined;
  hostActions: KenFutCanvasHostActions | null;
}

export function CanvasLogoMenu({
  accessToken,
  canvasId,
  canvasName,
  onCanvasSync,
  prepareCanvas,
  onNewCanvas,
  onDeleteCanvas,
  projectName,
  hostActions,
}: CanvasLogoMenuProps) {
  const glass = useGlass();
  const {
    Root: DropdownMenu,
    Trigger: DropdownMenuTrigger,
    Content: DropdownMenuContent,
    Group: DropdownMenuGroup,
    Item: DropdownMenuItem,
    Shortcut: DropdownMenuShortcut,
    Separator: DropdownMenuSeparator,
  } = glass?.Menu ?? classicMenu;
  const { error: toastError } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const handleExportCanvas = useCallback(() => {
    if (!hostActions) return;
    try {
      const doc = hostActions.exportDocument();
      const json = JSON.stringify(doc, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${projectName || "canvas"}.canvas.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.warn("Export canvas failed:", err);
      toastError("导出画布失败");
    }
  }, [hostActions, projectName, toastError]);

  const handleExportAssets = useCallback(async () => {
    try {
      const currentRevision = await prepareCanvas();
      if (!currentRevision) {
        toastError("画布保存失败未导出");
        return;
      }
      const blob = await exportCanvasAssets(
        accessToken,
        canvasId,
        currentRevision,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${projectName || "canvas"}-assets.tar`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.warn("Export canvas assets failed:", err);
      toastError("导出素材失败");
    }
  }, [accessToken, canvasId, prepareCanvas, projectName, toastError]);

  const handleRestoreAssets = useCallback(async () => {
    try {
      const currentRevision = await prepareCanvas();
      if (!currentRevision) {
        toastError("画布保存失败未恢复");
        return;
      }
      await restoreCanvasAssets(accessToken, canvasId, currentRevision);
      await onCanvasSync();
    } catch (err) {
      console.warn("Restore canvas assets failed:", err);
      toastError(err instanceof Error ? err.message : "恢复素材失败");
    }
  }, [accessToken, canvasId, onCanvasSync, prepareCanvas, toastError]);

  const handleFileImport = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file || !hostActions) return;
      try {
        await hostActions.importImageFile(file);
      } catch (err) {
        toastError(err instanceof Error ? err.message : "导入图片失败");
      }
    },
    [hostActions, toastError],
  );

  return (
    <>
      <DropdownMenu
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuOpen(open);
          if (!open && !glass) setConfirmingDelete(false);
        }}
      >
        <DropdownMenuTrigger
          data-canvas-id={canvasId}
          className={
            glass
              ? "size-8! px-0!"
              : "flex size-8 cursor-pointer items-center justify-center rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card text-foreground shadow-[var(--kfc-shadow-float)] outline-none transition-colors hover:bg-accent"
          }
          aria-label="菜单"
        >
          <Menu className="size-4" />
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" sideOffset={6} className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={onNewCanvas}>
              <Plus className="size-4" />
              新建画布
            </DropdownMenuItem>
            {glass ? (
              <glass.Menu.Item
                destructive
                onSelect={() => setConfirmingDelete(true)}
              >
                <Trash2 className="size-4" />
                删除画布
              </glass.Menu.Item>
            ) : (
              <Classic.DropdownMenuItem
                variant="destructive"
                closeOnClick={false}
                onClick={() => {
                  if (!confirmingDelete) {
                    setConfirmingDelete(true);
                    return;
                  }
                  setMenuOpen(false);
                  onDeleteCanvas();
                }}
              >
                <Trash2 className="size-4" />
                {confirmingDelete ? "确认删除?" : "删除画布"}
              </Classic.DropdownMenuItem>
            )}
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>
              <ImagePlus className="size-4" />
              导入图片
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={handleExportCanvas}>
              <Download className="size-4" />
              导出画布
              <DropdownMenuShortcut>.canvas.json</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void handleExportAssets()}>
              <Download className="size-4" />
              导出素材包
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void handleRestoreAssets()}>
              <ImagePlus className="size-4" />
              恢复素材索引
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => hostActions?.undo()}>
              <Undo2 className="size-4" />
              撤销
              <DropdownMenuShortcut>⌘Z</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => hostActions?.redo()}>
              <Redo2 className="size-4" />
              重做
              <DropdownMenuShortcut>⇧⌘Z</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => hostActions?.duplicateSelected()}>
              <Copy className="size-4" />
              复制对象
              <DropdownMenuShortcut>⌘D</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => hostActions?.fitView()}>
              <Maximize2 className="size-4" />
              显示画布所有元素
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {glass && (
        <glass.Dialog.Root
          alert
          open={confirmingDelete}
          onOpenChange={setConfirmingDelete}
        >
          <glass.Dialog.Content>
            <glass.Dialog.Title>删除画布</glass.Dialog.Title>
            <glass.Dialog.Description className="break-all">
              {canvasName}
            </glass.Dialog.Description>
            <glass.Dialog.Footer stack>
              <glass.Dialog.Close>取消</glass.Dialog.Close>
              <glass.GlassSlideToConfirm
                fillClassName="bg-destructive text-white"
                onConfirm={() => {
                  setConfirmingDelete(false);
                  onDeleteCanvas();
                }}
              >
                滑动删除画布
              </glass.GlassSlideToConfirm>
            </glass.Dialog.Footer>
          </glass.Dialog.Content>
        </glass.Dialog.Root>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => void handleFileImport(e)}
      />
    </>
  );
}
