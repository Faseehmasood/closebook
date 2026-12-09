"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";

export interface ModalDialogProps {
  title: string;
  description?: string;
  /** Fired when the dialog closes natively (Escape) or via `onCancel`-style buttons. */
  onClose: () => void;
  /** While a request is in flight Escape is ignored so the user cannot orphan it. */
  preventClose?: boolean;
  children: React.ReactNode;
}

/**
 * Handles the native `close` event. Browsers do not always honour `preventDefault()` on
 * `cancel`: Chromium's close-watcher anti-abuse rule closes the dialog on a REPEATED Escape
 * without fresh user activation, skipping `cancel`. While a request is in flight the dialog is
 * therefore re-opened here instead of reporting a close, so the component (its pending close
 * attempt, request id and eventual result) stays mounted. Pure so it can be unit tested.
 */
export function handleDialogCloseEvent(options: {
  preventClose: boolean;
  dialog: Pick<HTMLDialogElement, "open" | "showModal"> | null;
  onClose: () => void;
}): void {
  const { preventClose, dialog, onClose } = options;
  if (preventClose) {
    if (dialog && !dialog.open) dialog.showModal();
    return;
  }
  onClose();
}

/** Escape keydown while saving: preventing the keydown stops the close request at its source. */
export function shouldBlockEscapeKey(key: string, preventClose: boolean): boolean {
  return preventClose && key === "Escape";
}

/**
 * Native `<dialog>` opened with `showModal()` after mount (never during render): the browser
 * provides the focus trap, inert background, Escape handling and top-layer stacking. Dialogs
 * are mounted only while active, so server HTML never contains one.
 */
export function ModalDialog({
  title,
  description,
  onClose,
  preventClose = false,
  children,
}: ModalDialogProps): React.JSX.Element {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const descriptionId = React.useId();

  React.useEffect(() => {
    const element = ref.current;
    if (element && !element.open) {
      element.showModal();
    }
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-lg border border-border bg-card p-0 text-card-foreground shadow-lg backdrop:bg-foreground/40"
      onKeyDown={(event) => {
        if (shouldBlockEscapeKey(event.key, preventClose)) event.preventDefault();
      }}
      onCancel={(event) => {
        if (preventClose) event.preventDefault();
      }}
      onClose={() => handleDialogCloseEvent({ preventClose, dialog: ref.current, onClose })}
    >
      <div className="space-y-4 p-6">
        <div className="space-y-1">
          <h2 id={titleId} className="text-lg font-semibold tracking-tight text-foreground">
            {title}
          </h2>
          {description ? (
            <p id={descriptionId} className="text-sm text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function DialogFooter({
  isPending,
  submitLabel,
  pendingLabel = "Saving...",
  submitDisabled = false,
  destructive = false,
  onCancel,
}: {
  isPending: boolean;
  submitLabel: string;
  pendingLabel?: string;
  submitDisabled?: boolean;
  destructive?: boolean;
  onCancel: () => void;
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
      <Button type="button" variant="ghost" size="sm" disabled={isPending} onClick={onCancel}>
        Cancel
      </Button>
      <Button
        type="submit"
        size="sm"
        variant={destructive ? "destructive" : "default"}
        disabled={isPending || submitDisabled}
        aria-busy={isPending}
      >
        {isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
        <span>{isPending ? pendingLabel : submitLabel}</span>
      </Button>
    </div>
  );
}
