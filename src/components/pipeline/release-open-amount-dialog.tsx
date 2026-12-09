"use client";

import * as React from "react";

import { releaseDealOpenAmountAction } from "@/actions/pipeline";
import type { DialogCommonProps } from "@/components/pipeline/actions-context";
import { safeExactMoney } from "@/components/pipeline/format";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { PipelineActionAlert } from "@/components/pipeline/pipeline-notices";
import type { DealSnapshot } from "@/components/pipeline/types";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import { releaseDealOpenAmountSchema } from "@/lib/schemas/pipeline";

export interface ReleaseOpenAmountDialogProps extends DialogCommonProps {
  deal: DealSnapshot;
}

export function ReleaseOpenAmountDialog({
  organizationId,
  currency,
  deal,
  onCancel,
  onComplete,
}: ReleaseOpenAmountDialogProps): React.JSX.Element {
  const { failure, isPending, submit } = usePipelineAction();
  const stale = failure?.code === "STALE_WRITE";
  const remaining =
    deal.openAmountCents !== null ? safeExactMoney(deal.openAmountCents, currency) : null;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    submit({
      schema: releaseDealOpenAmountSchema,
      input: {
        organizationId,
        dealId: deal.id,
        expectedRowVersion: deal.rowVersion,
      },
      action: releaseDealOpenAmountAction,
      onSuccess: () =>
        onComplete({
          type: "message",
          message: `Remaining open amount released for ${deal.lpName}. Recorded closes are unchanged.`,
        }),
    });
  }

  return (
    <ModalDialog
      title="Release remaining open amount"
      description={`Release${remaining ? ` the remaining ${remaining}` : " the remaining open amount"} for ${deal.lpName}. Recorded closes stay in the ledger.`}
      onClose={onCancel}
      preventClose={isPending}
    >
      <form noValidate aria-busy={isPending} onSubmit={handleSubmit} className="space-y-4">
        <PipelineActionAlert failure={failure} />
        <p className="text-xs text-muted-foreground">
          Confirm that this institution will not close any more of this amount.
        </p>
        <DialogFooter
          isPending={isPending}
          submitLabel="Release amount"
          pendingLabel="Releasing..."
          submitDisabled={stale}
          onCancel={onCancel}
        />
      </form>
    </ModalDialog>
  );
}
