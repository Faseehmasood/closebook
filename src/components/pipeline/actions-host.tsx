"use client";

import * as React from "react";
import { CheckCircle2, X } from "lucide-react";

import {
  type ActiveDialog,
  type DialogCommonProps,
  getPipelineDialogKey,
  PipelineActionsProvider,
} from "@/components/pipeline/actions-context";
import { CreateDealDialog } from "@/components/pipeline/create-deal-dialog";
import { claimDialogSlot } from "@/components/pipeline/dialog-slot";
import { MoveDealDialog } from "@/components/pipeline/move-deal-dialog";
import { CloseResultNotice } from "@/components/pipeline/pipeline-notices";
import { RecordCloseDialog } from "@/components/pipeline/record-close-dialog";
import { ReleaseOpenAmountDialog } from "@/components/pipeline/release-open-amount-dialog";
import type { HostNotice, LpOption } from "@/components/pipeline/types";
import { VoidCommitmentDialog } from "@/components/pipeline/void-commitment-dialog";
import { Button } from "@/components/ui/button";
import type { SupportedCurrency } from "@/lib/schemas/common";

export interface PipelineActionsHostProps {
  organizationId: string;
  fundId: string;
  fundName: string;
  currency: SupportedCurrency;
  /** Active institutions without a deal in this fund (empty when the viewer cannot create). */
  lpOptions: readonly LpOption[];
  children: React.ReactNode;
}

type FocusTarget = "opener" | "notice" | null;

/**
 * Single owner of the active dialog and the post-action notice for a pipeline view. Cards and
 * ledger rows only call `open(...)` with serializable snapshots, so one dialog is mounted at a
 * time and the notice survives a card moving to another column after a refresh.
 */
export function PipelineActionsHost({
  organizationId,
  fundId,
  fundName,
  currency,
  lpOptions,
  children,
}: PipelineActionsHostProps): React.JSX.Element {
  const [active, setActive] = React.useState<ActiveDialog | null>(null);
  const [notice, setNotice] = React.useState<HostNotice | null>(null);
  const openerRef = React.useRef<HTMLElement | null>(null);
  const focusAfterClose = React.useRef<FocusTarget>(null);
  const noticeRef = React.useRef<HTMLDivElement>(null);
  const slot = React.useRef(false);

  const open = React.useCallback((dialog: ActiveDialog): void => {
    if (!claimDialogSlot(slot)) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setNotice(null);
    setActive(dialog);
  }, []);

  const cancel = React.useCallback((): void => {
    slot.current = false;
    focusAfterClose.current = "opener";
    setActive(null);
  }, []);

  const complete = React.useCallback((next: HostNotice): void => {
    slot.current = false;
    focusAfterClose.current = "notice";
    setNotice(next);
    setActive(null);
  }, []);

  // Focus management after a dialog unmounts: back to the control that opened it, or to the
  // notice when the action completed (the opener may have moved columns or disappeared).
  React.useEffect(() => {
    if (active !== null) return;
    const target = focusAfterClose.current;
    focusAfterClose.current = null;
    if (target === "notice") {
      noticeRef.current?.focus();
    } else if (target === "opener") {
      const opener = openerRef.current;
      if (opener?.isConnected) opener.focus();
    }
  }, [active, notice]);

  const dialogKey = active ? getPipelineDialogKey(active) : undefined;
  const api = React.useMemo(() => ({ open }), [open]);
  const common: DialogCommonProps = {
    organizationId,
    currency,
    onCancel: cancel,
    onComplete: complete,
  };

  return (
    <PipelineActionsProvider value={api}>
      <div ref={noticeRef} tabIndex={-1} className="focus:outline-none">
        {notice ? (
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              {notice.type === "close" ? (
                <CloseResultNotice result={notice.result} />
              ) : (
                <div
                  role="status"
                  className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs text-emerald-950"
                >
                  <CheckCircle2
                    aria-hidden="true"
                    className="mt-0.5 h-4 w-4 shrink-0 text-emerald-800"
                  />
                  <p>{notice.message}</p>
                </div>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Dismiss message"
              onClick={() => setNotice(null)}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        ) : null}
      </div>

      {children}

      {active?.kind === "create" ? (
        <CreateDealDialog key={dialogKey} {...common} fundId={fundId} fundName={fundName} lpOptions={lpOptions} />
      ) : null}
      {active?.kind === "move" ? (
        <MoveDealDialog key={dialogKey} {...common} deal={active.deal} target={active.target} />
      ) : null}
      {active?.kind === "close" ? <RecordCloseDialog key={dialogKey} {...common} deal={active.deal} /> : null}
      {active?.kind === "release" ? (
        <ReleaseOpenAmountDialog key={dialogKey} {...common} deal={active.deal} />
      ) : null}
      {active?.kind === "void" ? (
        <VoidCommitmentDialog key={dialogKey} {...common} commitment={active.commitment} />
      ) : null}
    </PipelineActionsProvider>
  );
}
