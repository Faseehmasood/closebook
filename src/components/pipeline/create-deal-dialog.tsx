"use client";

import * as React from "react";

import { createDealAction } from "@/actions/pipeline";
import { SelectField } from "@/components/crm/form-fields";
import type { DialogCommonProps } from "@/components/pipeline/actions-context";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { PipelineActionAlert } from "@/components/pipeline/pipeline-notices";
import type { LpOption } from "@/components/pipeline/types";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import { createDealSchema } from "@/lib/schemas/pipeline";

export interface CreateDealDialogProps extends DialogCommonProps {
  fundId: string;
  fundName: string;
  lpOptions: readonly LpOption[];
}

export function CreateDealDialog({
  organizationId,
  fundId,
  fundName,
  lpOptions,
  onCancel,
  onComplete,
}: CreateDealDialogProps): React.JSX.Element {
  const { fieldErrors, failure, isPending, submit, reportFieldErrors } = usePipelineAction();
  const [lpId, setLpId] = React.useState("");

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (lpId === "") {
      reportFieldErrors({ lpInstitutionId: ["Select an LP institution"] });
      return;
    }
    submit({
      schema: createDealSchema,
      input: { organizationId, fundId, lpInstitutionId: lpId },
      action: createDealAction,
      onSuccess: () => {
        const name = lpOptions.find((option) => option.id === lpId)?.name ?? "Institution";
        onComplete({
          type: "message",
          message: `${name} added to ${fundName} as a Prospect.`,
        });
      },
    });
  }

  return (
    <ModalDialog
      title="Add deal"
      description={`Add an LP institution to the ${fundName} pipeline. New deals start as Prospect.`}
      onClose={onCancel}
      preventClose={isPending}
    >
      <form noValidate aria-busy={isPending} onSubmit={handleSubmit} className="space-y-4">
        <PipelineActionAlert failure={failure} />
        <SelectField
          label="LP institution"
          name="lpInstitutionId"
          value={lpId}
          disabled={isPending}
          hint="Active institutions without a deal in this fund. Archived institutions are not listed."
          error={fieldErrors["lpInstitutionId"]?.[0]}
          onChange={(event) => setLpId(event.target.value)}
        >
          <option value="">Select an institution</option>
          {lpOptions.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </SelectField>
        <DialogFooter
          isPending={isPending}
          submitLabel="Add deal"
          pendingLabel="Adding..."
          onCancel={onCancel}
        />
      </form>
    </ModalDialog>
  );
}
