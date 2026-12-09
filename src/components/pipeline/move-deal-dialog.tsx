"use client";

import * as React from "react";

import { moveDealStageAction } from "@/actions/pipeline";
import type { DialogCommonProps } from "@/components/pipeline/actions-context";
import { safeExactMoney } from "@/components/pipeline/format";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { PipelineActionAlert } from "@/components/pipeline/pipeline-notices";
import type { DealSnapshot } from "@/components/pipeline/types";
import { TextField } from "@/components/crm/form-fields";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import { centsToMajorUnitsString } from "@/lib/schemas/crm";
import { moveDealStageSchema } from "@/lib/schemas/pipeline";
import { type MoveTarget, STAGE_LABELS } from "@/lib/schemas/pipeline-ui";

export interface MoveDealDialogProps extends DialogCommonProps {
  deal: DealSnapshot;
  target: MoveTarget;
}

export function MoveDealDialog({
  organizationId,
  currency,
  deal,
  target,
  onCancel,
  onComplete,
}: MoveDealDialogProps): React.JSX.Element {
  const { fieldErrors, failure, isPending, submit } = usePipelineAction();
  const [amount, setAmount] = React.useState(
    deal.openAmountCents !== null ? centsToMajorUnitsString(deal.openAmountCents) : "",
  );
  const isReopen = deal.stage === "closed";
  const isAmountEdit = deal.stage === target.stage;
  const stale = failure?.code === "STALE_WRITE";

  const description = isReopen
    ? `Reopen ${deal.lpName} at Hard circle with a new open amount so further closes can be recorded.`
    : isAmountEdit
      ? `Update the open amount for ${deal.lpName}. Recorded closes are not changed.`
      : `Move ${deal.lpName} from ${STAGE_LABELS[deal.stage]} to ${STAGE_LABELS[target.stage]}.`;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    submit({
      schema: moveDealStageSchema,
      input: {
        organizationId,
        dealId: deal.id,
        expectedRowVersion: deal.rowVersion,
        toStage: target.stage,
        openAmount: target.requiresAmount ? amount : null,
      },
      action: moveDealStageAction,
      onSuccess: () =>
        onComplete({
          type: "message",
          message: isReopen
            ? `${deal.lpName} reopened at Hard circle.`
            : isAmountEdit
              ? `Open amount updated for ${deal.lpName}.`
              : `${deal.lpName} moved to ${STAGE_LABELS[target.stage]}.`,
        }),
    });
  }

  return (
    <ModalDialog
      title={target.label}
      description={description}
      onClose={onCancel}
      preventClose={isPending}
    >
      <form noValidate aria-busy={isPending} onSubmit={handleSubmit} className="space-y-4">
        <PipelineActionAlert failure={failure} />
        {target.requiresAmount ? (
          <TextField
            label={`Open amount (${currency})`}
            name="openAmount"
            inputMode="decimal"
            className="tabular-nums"
            placeholder="25,000,000"
            hint={
              deal.openAmountCents !== null
                ? `Current open amount ${safeExactMoney(deal.openAmountCents, currency)}. Whole currency units, up to 2 decimals.`
                : "Whole currency units, up to 2 decimals."
            }
            value={amount}
            disabled={isPending}
            error={fieldErrors["openAmount"]?.[0]}
            onChange={(event) => setAmount(event.target.value)}
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            No amount is needed for this move. The deal will not carry an open amount.
          </p>
        )}
        <DialogFooter
          isPending={isPending}
          submitLabel={isReopen ? "Reopen deal" : isAmountEdit ? "Save amount" : "Confirm move"}
          submitDisabled={stale}
          onCancel={onCancel}
        />
      </form>
    </ModalDialog>
  );
}
