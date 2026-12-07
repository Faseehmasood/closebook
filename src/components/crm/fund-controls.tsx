"use client";

import * as React from "react";
import { Archive, ArchiveRestore, Pencil } from "lucide-react";

import { updateFundAction } from "@/actions/funds";
import { FormAlert, SuccessNote } from "@/components/crm/form-feedback";
import {
  ConfirmButtons,
  FormButtons,
  SelectField,
} from "@/components/crm/form-fields";
import { EDITABLE_FUND_STATUSES, FundForm } from "@/components/crm/fund-form";
import { FUND_STATUS_LABELS } from "@/components/crm/labels";
import { Button } from "@/components/ui/button";
import { useCrmAction } from "@/hooks/use-crm-action";
import {
  centsToMajorUnitsString,
  type FundDTO,
  type FundStatus,
  type UpdateFundInput,
  updateFundSchema,
} from "@/lib/schemas/crm";

type Mode = "idle" | "edit" | "archive" | "restore";

/** Archive and restore are status changes that resend every other value unchanged. */
function withStatus(fund: FundDTO, status: FundStatus): UpdateFundInput {
  return {
    organizationId: fund.organizationId,
    fundId: fund.id,
    expectedRowVersion: fund.rowVersion,
    name: fund.name,
    strategy: fund.strategy,
    vintageYear: fund.vintageYear,
    targetSize: centsToMajorUnitsString(fund.targetSizeCents),
    hardCap:
      fund.hardCapCents === null
        ? null
        : centsToMajorUnitsString(fund.hardCapCents),
    status,
  };
}

export function FundControls({ fund }: { fund: FundDTO }): React.JSX.Element {
  const [mode, setMode] = React.useState<Mode>("idle");
  const [message, setMessage] = React.useState<string | null>(null);
  const [restoreStatus, setRestoreStatus] =
    React.useState<FundStatus>("planning");
  const { failure, isPending, reset, submit } = useCrmAction();
  const isArchived = fund.status === "archived";

  // A refresh can revoke the open mode (the fund was archived or restored elsewhere).
  const isIdle =
    mode === "idle" || (mode === "restore" ? !isArchived : isArchived);

  function open(next: Mode): void {
    reset();
    setMessage(null);
    setMode(next);
  }

  function changeStatus(status: FundStatus, done: string): void {
    submit({
      schema: updateFundSchema,
      input: withStatus(fund, status),
      action: updateFundAction,
      onSuccess: () => {
        setMode("idle");
        setMessage(done);
      },
    });
  }

  return (
    <div className="space-y-3">
      {message ? <SuccessNote>{message}</SuccessNote> : null}

      {isIdle ? (
        <div className="flex flex-wrap gap-2">
          {isArchived ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Restore ${fund.name}`}
              onClick={() => open("restore")}
            >
              <ArchiveRestore aria-hidden="true" />
              <span>Restore</span>
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Edit ${fund.name}`}
                onClick={() => open("edit")}
              >
                <Pencil aria-hidden="true" />
                <span>Edit</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Archive ${fund.name}`}
                onClick={() => open("archive")}
              >
                <Archive aria-hidden="true" />
                <span>Archive</span>
              </Button>
            </>
          )}
        </div>
      ) : null}

      {mode === "edit" && !isArchived ? (
        <FundForm
          organizationId={fund.organizationId}
          fund={fund}
          defaultCurrency={fund.currency}
          onCancel={() => open("idle")}
          onSaved={() => {
            setMode("idle");
            setMessage("Fund saved.");
          }}
        />
      ) : null}

      {mode === "archive" && !isArchived ? (
        <div
          role="group"
          aria-label={`Confirm archiving ${fund.name}`}
          className="space-y-3"
        >
          <FormAlert failure={failure} onReload={() => open("idle")} />
          <p className="text-xs text-muted-foreground">
            Archive this fund? It becomes read-only until a GP Owner or Admin
            restores it.
          </p>
          <ConfirmButtons
            isPending={isPending}
            confirmLabel="Confirm archive"
            onConfirm={() => changeStatus("archived", "Fund archived.")}
            onCancel={() => open("idle")}
          />
        </div>
      ) : null}

      {mode === "restore" && isArchived ? (
        <form
          noValidate
          className="max-w-xs space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            changeStatus(restoreStatus, "Fund restored.");
          }}
        >
          <FormAlert failure={failure} onReload={() => open("idle")} />
          <SelectField
            label="Restore with status"
            autoFocus
            value={restoreStatus}
            disabled={isPending}
            onChange={(event) => {
              const next = EDITABLE_FUND_STATUSES.find(
                (option) => option === event.target.value,
              );
              if (next) setRestoreStatus(next);
            }}
          >
            {EDITABLE_FUND_STATUSES.map((option) => (
              <option key={option} value={option}>
                {FUND_STATUS_LABELS[option]}
              </option>
            ))}
          </SelectField>
          <FormButtons
            isPending={isPending}
            submitLabel="Restore fund"
            onCancel={() => open("idle")}
          />
        </form>
      ) : null}
    </div>
  );
}
