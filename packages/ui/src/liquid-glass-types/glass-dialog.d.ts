import type { AlertDialogProps } from "@ui-sdk/react/alert-dialog";
import type {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogProps,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import type { ComponentProps, HTMLAttributes, JSX, ReactNode } from "react";
import type { GlassButtonProps } from "./glass-button.js";
import type { GlassCardProps } from "./glass-card.js";

export {
  createAlertDialogController,
  createConfirm,
} from "@ui-sdk/react/alert-dialog";
export { createDialogController } from "@ui-sdk/react/dialog";

export type GlassDialogProps =
  | (Omit<DialogProps, "presentation"> & { alert?: false })
  | (AlertDialogProps & { alert: true });

export type GlassDialogTriggerProps = {
  children?: ReactNode;
  asChild?: boolean;
  className?: string;
} & Pick<
  GlassButtonProps,
  "material" | "size" | "icon" | "iconPosition" | "tint" | "pull"
> &
  Omit<
    ComponentProps<typeof DialogTrigger>,
    "children" | "className" | "render"
  >;

export type GlassDialogContentProps = {
  children?: ReactNode;
  className?: string;
  dim?: number;
  tint?: number;
  blur?: number;
} & Pick<GlassCardProps, "optics"> &
  Omit<
    ComponentProps<typeof DialogContent>,
    "children" | "className" | "render"
  >;

export type GlassDialogCloseProps = {
  variant?: "quiet" | "solid" | "destructive";
  className?: string;
} & Omit<ComponentProps<typeof DialogClose>, "className" | "render">;

export declare function GlassDialog(props: GlassDialogProps): JSX.Element;
export declare function GlassDialogTrigger(
  props: GlassDialogTriggerProps,
): JSX.Element;
export declare function GlassDialogContent(
  props: GlassDialogContentProps,
): JSX.Element;
export declare function GlassDialogIcon(
  props: { className?: string } & Omit<
    HTMLAttributes<HTMLDivElement>,
    "className"
  >,
): JSX.Element;
export declare function GlassDialogTitle(
  props: { className?: string } & Omit<
    ComponentProps<typeof DialogTitle>,
    "className" | "render"
  >,
): JSX.Element;
export declare function GlassDialogDescription(
  props: { className?: string } & Omit<
    ComponentProps<typeof DialogDescription>,
    "className" | "render"
  >,
): JSX.Element;
export declare function GlassDialogFooter(
  props: { className?: string; stack?: boolean } & Omit<
    HTMLAttributes<HTMLDivElement>,
    "className"
  >,
): JSX.Element;
export declare function GlassDialogClose(
  props: GlassDialogCloseProps,
): JSX.Element;

export default GlassDialog;
