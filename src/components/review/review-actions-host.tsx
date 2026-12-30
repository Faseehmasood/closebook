"use client";

import * as React from "react";

import { claimDialogSlot } from "@/components/pipeline/dialog-slot";
import { ApproveDialog, type ApproveMode } from "@/components/review/approve-dialog";
import { DismissDialog } from "@/components/review/dismiss-dialog";
import type { SuggestionSnapshot } from "@/components/review/review-view";

export interface ReviewActions {
  /** Opens a confirmation dialog; nothing is written until it is confirmed. */
  open: (snapshot: SuggestionSnapshot, mode: ApproveMode | "dismiss") => void;
}

export const ReviewActionsContext = React.createContext<ReviewActions | null>(null);

/**
 * Owns the dialogs and the success message above the cards: a decided card leaves the pending
 * list on refresh, so neither may live inside it.
 */
export function ReviewActionsHost({
  organizationId,
  children,
}: {
  organizationId: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const [dialog, setDialog] = React.useState<{
    snapshot: SuggestionSnapshot;
    mode: ApproveMode | "dismiss";
  } | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const noticeRef = React.useRef<HTMLDivElement>(null);
  /** The button that opened the dialog, to give focus back after Cancel. */
  const openerRef = React.useRef<HTMLElement | null>(null);

  const slot = React.useRef(false);

  React.useEffect(() => {
    if (message) noticeRef.current?.focus();
  }, [message]);

  React.useEffect(() => {
    if (dialog) return;
    if (openerRef.current?.isConnected) openerRef.current.focus();
    openerRef.current = null;
  }, [dialog]);

  const actions: ReviewActions = {
    open: (snapshot, mode) => {
      if (!claimDialogSlot(slot)) return;
      openerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setMessage(null);
      setDialog({ snapshot, mode });
    },
  };

  function close(): void {
    slot.current = false;
    setDialog(null);
  }

  function complete(text: string): void {
    slot.current = false;
    openerRef.current = null;
    setDialog(null);
    setMessage(text);
  }

  return (
    <ReviewActionsContext.Provider value={actions}>
      <div ref={noticeRef} tabIndex={-1} className="focus:outline-none">
        <div
          role="status"
          className={
            message
              ? "rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-950"
              : "sr-only"
          }
        >
          {message}
        </div>
      </div>
      {children}
      {dialog === null ? null : dialog.mode === "dismiss" ? (
        <DismissDialog
          key={`${dialog.snapshot.id}-dismiss`}
          organizationId={organizationId}
          snapshot={dialog.snapshot}
          onCancel={close}
          onComplete={complete}
        />
      ) : (
        <ApproveDialog
          key={`${dialog.snapshot.id}-${dialog.mode}`}
          organizationId={organizationId}
          snapshot={dialog.snapshot}
          mode={dialog.mode}
          onCancel={close}
          onComplete={complete}
        />
      )}
    </ReviewActionsContext.Provider>
  );
}
