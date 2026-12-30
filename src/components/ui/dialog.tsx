"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";

import { cn } from "@/components/ui/utils";

/**
 * Styled Radix Dialog parts. There is deliberately no Portal here: a portal renders nothing
 * under `react-dom/server`, and the workspace dialogs must stay testable as static markup.
 */
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>): React.JSX.Element {
  return (
    <DialogPrimitive.Overlay
      // `!m-0`: without a portal the overlay is a child of `space-y-*` containers.
      className={cn("fixed inset-0 z-50 !m-0 bg-foreground/40", className)}
      {...props}
    />
  );
}

export function DialogContent({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>): React.JSX.Element {
  return (
    <DialogPrimitive.Content
      // Openers can live in table cells, so inherited alignment and wrapping are reset.
      className={cn(
        "whitespace-normal rounded-lg border border-border bg-card text-left font-sans text-sm font-normal normal-case tracking-normal text-card-foreground shadow-lg focus:outline-none",
        className,
      )}
      {...props}
    />
  );
}

export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;
