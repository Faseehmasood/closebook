"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogTitle,
} from "@/components/ui/dialog";

export interface ModalDialogProps {
  title: string;
  description?: string;
  /** Fired when the user presses Escape; Cancel buttons call their own handlers. */
  onClose: () => void;
  /** While a request is in flight Escape is ignored so the user cannot orphan it. */
  preventClose?: boolean;
  children: React.ReactNode;
}

/** Escape while saving: preventing it stops the close request at its source. */
export function shouldBlockEscapeKey(key: string, preventClose: boolean): boolean {
  return preventClose && key === "Escape";
}

interface PreventableEvent {
  preventDefault: () => void;
}

export interface ModalDialogHandlers {
  onOpenChange: (open: boolean) => void;
  onEscapeKeyDown: (event: PreventableEvent) => void;
  onPointerDownOutside: (event: PreventableEvent) => void;
  onInteractOutside: (event: PreventableEvent) => void;
}

/**
 * The close rules, pure so they can be unit tested. Escape closes unless a request is in flight
 * (so the user cannot orphan it); a click or touch outside never closes a dialog.
 */
export function getModalDialogHandlers({
  preventClose,
  onClose,
}: {
  preventClose: boolean;
  onClose: () => void;
}): ModalDialogHandlers {
  const block = (event: PreventableEvent): void => event.preventDefault();
  return {
    onOpenChange: (open) => {
      if (!open && !preventClose) onClose();
    },
    onEscapeKeyDown: (event) => {
      if (shouldBlockEscapeKey("Escape", preventClose)) event.preventDefault();
    },
    onPointerDownOutside: block,
    onInteractOutside: block,
  };
}

/**
 * Where focus goes after the dialog unmounts. Hosts that move focus themselves have already done
 * so by then, leaving something other than the body focused: they win. Otherwise focus returns
 * to the opener, if it is still in the document. `null` means leave focus alone.
 */
export function getFocusReturnTarget<T extends { readonly isConnected: boolean }>({
  activeElement,
  body,
  opener,
}: {
  activeElement: object | null;
  body: object;
  opener: T | null;
}): T | null {
  const nobodyMovedFocus = activeElement === null || activeElement === body;
  return nobodyMovedFocus && opener !== null && opener.isConnected ? opener : null;
}

/**
 * Radix only traps Tab while something in the dialog is focused. A pending request disables the
 * controls, which drops focus to the body, so the dialog itself must then take focus.
 */
export function shouldFocusDialogContainer({
  preventClose,
  activeInside,
  activeDisabled,
}: {
  preventClose: boolean;
  activeInside: boolean;
  activeDisabled: boolean;
}): boolean {
  return preventClose && (!activeInside || activeDisabled);
}

/**
 * Where focus goes when a request ends and the dialog stays (an error): a control the user
 * already reached, else the one used before the request, else the first enabled control.
 * `null` means leave focus where it is.
 */
export function getFocusAfterPending<T>({
  activeIsUsableControl,
  previous,
  firstEnabled,
}: {
  activeIsUsableControl: boolean;
  previous: T | null;
  firstEnabled: T | null;
}): T | null {
  return activeIsUsableControl ? null : (previous ?? firstEnabled);
}

const ENABLED_CONTROLS =
  "input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), button:not(:disabled), a[href]";

/** Keeps focus inside the dialog across a pending request. */
function usePendingFocus(
  contentRef: React.RefObject<HTMLDivElement | null>,
  preventClose: boolean,
): void {
  const wasPending = React.useRef(false);
  const beforePending = React.useRef<HTMLElement | null>(null);

  const holdFocus = React.useCallback((): boolean => {
    const container = contentRef.current;
    if (!container?.isConnected) return false;
    const active = document.activeElement;
    const move = shouldFocusDialogContainer({
      preventClose: true,
      activeInside: container.contains(active),
      activeDisabled: active?.matches(":disabled") ?? false,
    });
    if (move) container.focus();
    return move;
  }, [contentRef]);

  // Every render: a child `autoFocus` (the one-time secret) has already run and is kept.
  React.useLayoutEffect(() => {
    const container = contentRef.current;
    if (!container) return;
    const active = document.activeElement;
    if (preventClose) {
      if (!wasPending.current && active instanceof HTMLElement && active !== container) {
        beforePending.current = container.contains(active) ? active : null;
      }
      holdFocus();
    } else if (wasPending.current) {
      const previous = beforePending.current;
      getFocusAfterPending<HTMLElement>({
        activeIsUsableControl:
          active !== container && container.contains(active) && !active?.matches(":disabled"),
        previous: previous?.isConnected && !previous.matches(":disabled") ? previous : null,
        firstEnabled: container.querySelector<HTMLElement>(ENABLED_CONTROLS),
      })?.focus();
    }
    wasPending.current = preventClose;
  });

  // Focus can also reach the body between renders; take it back before a key acts on the page.
  React.useEffect(() => {
    if (!preventClose) return;
    // A timeout, not a microtask: between blur and the next focus the body is briefly active.
    const onFocusOut = (): void => void setTimeout(holdFocus, 0);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (holdFocus() && (event.key === "Tab" || event.key === "Enter")) event.preventDefault();
    };
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [preventClose, holdFocus]);
}

/**
 * Radix modal dialog, mounted only while active (so server HTML of a page never contains one).
 * Radix traps focus and hides the rest of the page. It only returns focus to a `Dialog.Trigger`,
 * which these dialogs do not use, so the opener is remembered here.
 */
export function ModalDialog({
  title,
  description,
  onClose,
  preventClose = false,
  children,
}: ModalDialogProps): React.JSX.Element {
  const contentRef = React.useRef<HTMLDivElement>(null);
  usePendingFocus(contentRef, preventClose);
  const titleId = React.useId();
  const descriptionId = React.useId();
  // Read during the first render, before any child `autoFocus` runs. No DOM on the server.
  const [opener] = React.useState<HTMLElement | null>(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  const { onOpenChange, ...contentHandlers } = getModalDialogHandlers({ preventClose, onClose });

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogOverlay className="flex items-center justify-center p-4">
        <DialogContent
          {...contentHandlers}
          ref={contentRef}
          aria-modal="true"
          // Set explicitly: Radix only adds these after mount, not in server markup.
          aria-labelledby={titleId}
          aria-describedby={description ? descriptionId : undefined}
          className="max-h-full w-full min-w-0 max-w-lg overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            getFocusReturnTarget({
              activeElement: document.activeElement,
              body: document.body,
              opener,
            })?.focus();
          }}
        >
          <div className="space-y-4 p-6">
            <div className="space-y-1">
              {/* `asChild` with its own id: Radix applies a custom title id only after mount. */}
              <DialogTitle id={titleId} asChild>
                <h2 id={titleId} className="text-lg font-semibold tracking-tight text-foreground">
                  {title}
                </h2>
              </DialogTitle>
              {description ? (
                <DialogDescription id={descriptionId} className="text-sm text-muted-foreground">
                  {description}
                </DialogDescription>
              ) : null}
            </div>
            {children}
          </div>
        </DialogContent>
      </DialogOverlay>
    </Dialog>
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
