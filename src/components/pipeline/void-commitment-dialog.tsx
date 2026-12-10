"use client";

import * as React from "react";

import { voidDealCommitmentAction } from "@/actions/pipeline";
import { safeExactMoney } from "@/components/pipeline/format";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { PipelineActionAlert } from "@/components/pipeline/pipeline-notices";
import { TextAreaField } from "@/components/pipeline/text-area-field";
import type { CommitmentSnapshot } from "@/components/pipeline/types";
import type { DialogCommonProps } from "@/components/pipeline/actions-context";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import { voidDealCommitmentSchema } from "@/lib/schemas/pipeline";

export interface VoidCommitmentDialogProps extends DialogCommonProps {
  commitment: CommitmentSnapshot;
}

export function VoidCommitmentDialog({
  organizationId,
  currency,
  commitment,
  onCancel,
  onComplete,
}: VoidCommitmentDialogProps): React.JSX.Element {
  const { fieldErrors, failure, isPending, submit } = usePipelineAction();
  const [reason, setReason] = React.useState("");

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    submit({
      schema: voidDealCommitmentSchema,
      input: { organizationId, commitmentId: commitment.id, reason },
      action: voidDealCommitmentAction,
      onSuccess: () =>
        onComplete({
          type: "message",
          message: `Close ${commitment.closeNumber} for ${commitment.lpName} was voided. It stays in the ledger as voided.`,
        }),
    });
  }

  return (
    <ModalDialog
      title="Void commitment"
      description={`Void close ${commitment.closeNumber} of ${safeExactMoney(commitment.amountCents, currency)} for ${commitment.lpName}. The amount leaves the closed total; the ledger row is kept as voided.`}
      onClose={onCancel}
      preventClose={isPending}
    >
      <form noValidate aria-busy={isPending} onSubmit={handleSubmit} className="space-y-4">
        <PipelineActionAlert failure={failure} />
        <TextAreaField
          label="Reason"
          name="reason"
          maxLength={300}
          hint="3 to 300 characters. Recorded with the void and visible to the team."
          value={reason}
          disabled={isPending}
          error={fieldErrors["reason"]?.[0]}
          onChange={(event) => setReason(event.target.value)}
        />
        <DialogFooter
          isPending={isPending}
          submitLabel="Void commitment"
          pendingLabel="Voiding..."
          destructive
          onCancel={onCancel}
        />
      </form>
    </ModalDialog>
  );
}
