import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  type DialogSize,
  DialogTitle,
  DialogTrigger,
  DialogContent as UiDialogContent,
  DialogFooter as UiDialogFooter,
} from "@kenfutwork/ui";
import type * as React from "react";

function DialogContent({
  size = "auto",
  ...props
}: React.ComponentProps<typeof UiDialogContent>) {
  return <UiDialogContent size={size} {...props} />;
}

function DialogFooter({
  plain = true,
  ...props
}: React.ComponentProps<typeof UiDialogFooter>) {
  return <UiDialogFooter plain={plain} {...props} />;
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  type DialogSize,
  DialogTitle,
  DialogTrigger,
};
