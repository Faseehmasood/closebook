"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { approveAiSuggestionAction } from "@/actions/ai-suggestions";
import { TextField } from "@/components/crm/form-fields";
import { safeExactMoney } from "@/components/pipeline/format";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { PipelineActionAlert } from "@/components/pipeline/pipeline-notices";
import { refreshWhenOutdated, requiresFreshReview } from "@/components/review/review-runners";
import { currentPositionLabel, type SuggestionSnapshot } from "@/components/review/review-view";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import { approveAiSuggestionSchema } from "@/lib/schemas/ai-suggestions";
import { centsToMajorUnitsString } from "@/lib/schemas/crm";

export type ApproveMode = "approve" | "edit";

export function ApproveDialog({
  organizationId,
  snapshot,
  mode,
  onCancel,
  onComplete,
}: {
  organizationId: string;
  snapshot: SuggestionSnapshot;
  mode: ApproveMode;
  onCancel: () => void;
  onComplete: (message: string) => void;
}): React.JSX.Element {
  const router = useRouter();
  const { fieldErrors, failure, isPending, submit } = usePipelineAction();
  const [amount, setAmount] = React.useState(() =>
    centsToMajorUnitsString(snapshot.proposedAmountCents),
  );
  const { currency, institutionName } = snapshot;
  const isEdit = mode === "edit";

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const action = refreshWhenOutdated(approveAiSuggestionAction, () => router.refresh());
    submit({
      schema: approveAiSuggestionSchema,
      input: {
        organizationId,
        suggestionId: snapshot.id,
        expectedDealVersion: snapshot.rowVersion,
        amount,
      },
      action,
      onSuccess: (data) =>
        onComplete(
          data.replayed
            ? "This suggestion had already been approved. Nothing changed."
            : `Approved. Soft circle for ${institutionName} is now ${safeExactMoney(data.finalAmountCents, currency)}.`,
        ),
    });
  }

  return (
    <ModalDialog
      title={isEdit ? "Edit and approve" : "Approve AI suggestion"}
      description="This changes the live pipeline."
      onClose={onCancel}
      preventClose={isPending}
    >
      <form noValidate aria-busy={isPending} onSubmit={handleSubmit} className="space-y-4">
        <PipelineActionAlert failure={failure} />
        <dl className="space-y-1.5 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">Deal</dt>
            <dd className="font-medium">
              {institutionName} · {snapshot.fundName}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Now</dt>
            <dd className="tabular-nums">
              {currentPositionLabel(snapshot.stage, snapshot.openAmountCents, currency)}
            </dd>
          </div>
          {isEdit ? null : (
            <div>
              <dt className="text-xs text-muted-foreground">After approval</dt>
              <dd className="font-semibold tabular-nums">
                Soft circle, {safeExactMoney(snapshot.proposedAmountCents, currency)}
              </dd>
            </div>
          )}
        </dl>
        {isEdit ? (
          <TextField
            label={`Soft circle amount (${currency})`}
            name="amount"
            inputMode="decimal"
            className="tabular-nums"
            hint={`Suggested ${safeExactMoney(snapshot.proposedAmountCents, currency)}. Whole currency units, up to 2 decimals.`}
            value={amount}
            disabled={isPending}
            error={fieldErrors["amount"]?.[0]}
            onChange={(event) => setAmount(event.target.value)}
          />
        ) : null}
        <DialogFooter
          isPending={isPending}
          submitLabel={isEdit ? "Approve this amount" : "Confirm approval"}
          submitDisabled={requiresFreshReview(failure?.code)}
          onCancel={onCancel}
        />
      </form>
    </ModalDialog>
  );
}
