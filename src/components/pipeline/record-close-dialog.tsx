"use client";

import * as React from "react";

import { TextField } from "@/components/crm/form-fields";
import type { DialogCommonProps } from "@/components/pipeline/actions-context";
import { safeExactMoney } from "@/components/pipeline/format";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { PipelineActionAlert } from "@/components/pipeline/pipeline-notices";
import { submitRecordClose } from "@/components/pipeline/record-close-submit";
import type { DealSnapshot } from "@/components/pipeline/types";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import { centsToMajorUnitsString } from "@/lib/schemas/crm";
import { MAX_CLOSE_NUMBER } from "@/lib/schemas/pipeline";
import { type CloseAttempt, resetCloseAttempt } from "@/lib/schemas/pipeline-ui";

export interface RecordCloseDialogProps extends DialogCommonProps {
  deal: DealSnapshot;
}

export function RecordCloseDialog({
  organizationId,
  currency,
  deal,
  onCancel,
  onComplete,
}: RecordCloseDialogProps): React.JSX.Element {
  const { fieldErrors, failure, isPending, submit, reportInvalid } = usePipelineAction();
  // The close request id is created ONLY inside event handlers (never during render or in a
  // state initialiser), so server HTML and hydration never see a random value.
  const attemptRef = React.useRef<CloseAttempt | null>(null);
  const [amount, setAmount] = React.useState(
    deal.openAmountCents !== null ? centsToMajorUnitsString(deal.openAmountCents) : "",
  );
  const [closeNumber, setCloseNumber] = React.useState("");
  // Deliberately blank: the close date is never derived from the current clock.
  const [closedOn, setClosedOn] = React.useState("");
  const stale = failure?.code === "STALE_WRITE";

  // Dialog OPEN (this component mounts only while the dialog is open): a new close, a new id.
  React.useEffect(() => {
    attemptRef.current = resetCloseAttempt();
  }, []);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    // All request-id logic lives in `submitRecordClose` (unit tested with a mocked action).
    submitRecordClose(
      {
        organizationId,
        deal,
        attemptRef,
        generateId: () => crypto.randomUUID(),
        reportInvalid,
        submit,
        onComplete,
      },
      { amount, closeNumber, closedOn },
    );
  }

  return (
    <ModalDialog
      title="Record close"
      description={`Record a close for ${deal.lpName}. This moves money from the open amount into the closed ledger.`}
      onClose={onCancel}
      preventClose={isPending}
    >
      <form noValidate aria-busy={isPending} onSubmit={handleSubmit} className="space-y-4">
        <PipelineActionAlert failure={failure} />
        <TextField
          label={`Close amount (${currency})`}
          name="amount"
          inputMode="decimal"
          className="tabular-nums"
          hint={
            deal.openAmountCents !== null
              ? `Open amount ${safeExactMoney(deal.openAmountCents, currency)}. A partial close leaves the remainder open.`
              : "Whole currency units, up to 2 decimals."
          }
          value={amount}
          disabled={isPending}
          error={fieldErrors["amount"]?.[0]}
          onChange={(event) => setAmount(event.target.value)}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField
            label="Close number"
            name="closeNumber"
            inputMode="numeric"
            maxLength={2}
            className="tabular-nums"
            hint={`1 to ${MAX_CLOSE_NUMBER}, for example 1 for the first close.`}
            value={closeNumber}
            disabled={isPending}
            error={fieldErrors["closeNumber"]?.[0]}
            onChange={(event) => setCloseNumber(event.target.value)}
          />
          <TextField
            label="Closed on"
            name="closedOn"
            type="date"
            className="tabular-nums"
            hint="Date of the close, YYYY-MM-DD."
            value={closedOn}
            disabled={isPending}
            error={fieldErrors["closedOn"]?.[0]}
            onChange={(event) => setClosedOn(event.target.value)}
          />
        </div>
        <DialogFooter
          isPending={isPending}
          submitLabel="Record close"
          pendingLabel="Recording..."
          submitDisabled={stale}
          onCancel={onCancel}
        />
      </form>
    </ModalDialog>
  );
}
