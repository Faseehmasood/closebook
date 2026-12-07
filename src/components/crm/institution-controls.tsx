"use client";

import * as React from "react";
import { Archive, ArchiveRestore, Pencil } from "lucide-react";

import { setLpInstitutionArchivedAction } from "@/actions/lp-crm";
import { FormAlert, SuccessNote } from "@/components/crm/form-feedback";
import {
  ConfirmButtons,
  FormButtons,
  TextField,
} from "@/components/crm/form-fields";
import { LpInstitutionForm } from "@/components/crm/lp-institution-form";
import { Button } from "@/components/ui/button";
import { useCrmAction } from "@/hooks/use-crm-action";
import {
  type LpInstitutionDTO,
  setLpInstitutionArchivedSchema,
} from "@/lib/schemas/crm";

type Mode = "idle" | "edit" | "archive" | "restore";

export function InstitutionControls({
  institution,
  canWriteLps,
  canArchive,
}: {
  institution: LpInstitutionDTO;
  canWriteLps: boolean;
  canArchive: boolean;
}): React.JSX.Element | null {
  const [mode, setMode] = React.useState<Mode>("idle");
  const [message, setMessage] = React.useState<string | null>(null);
  const [newName, setNewName] = React.useState("");
  const { fieldErrors, failure, isPending, reset, submit } = useCrmAction();
  const isArchived = institution.archivedAt !== null;
  const canEdit = canWriteLps && !isArchived;

  if (!canEdit && !canArchive) {
    return null;
  }

  // A refresh can revoke the open mode (the record was archived or restored elsewhere).
  const isIdle =
    mode === "idle" ||
    (mode === "edit" && !canEdit) ||
    (mode === "archive" && isArchived) ||
    (mode === "restore" && !isArchived);

  function open(next: Mode): void {
    reset();
    setMessage(null);
    setNewName("");
    setMode(next);
  }

  function setArchived(archived: boolean): void {
    submit({
      schema: setLpInstitutionArchivedSchema,
      input: {
        organizationId: institution.organizationId,
        institutionId: institution.id,
        archived,
        expectedRowVersion: institution.rowVersion,
        newName: archived || newName.trim() === "" ? undefined : newName,
      },
      action: setLpInstitutionArchivedAction,
      onSuccess: () => {
        setMode("idle");
        setMessage(archived ? "Institution archived." : "Institution restored.");
      },
    });
  }

  return (
    <div className="space-y-3">
      {message ? <SuccessNote>{message}</SuccessNote> : null}

      {isIdle ? (
        <div className="flex flex-wrap gap-2">
          {canEdit ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => open("edit")}
            >
              <Pencil aria-hidden="true" />
              <span>Edit institution</span>
            </Button>
          ) : null}
          {canArchive ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => open(isArchived ? "restore" : "archive")}
            >
              {isArchived ? (
                <ArchiveRestore aria-hidden="true" />
              ) : (
                <Archive aria-hidden="true" />
              )}
              <span>
                {isArchived ? "Restore institution" : "Archive institution"}
              </span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {mode === "edit" && canEdit ? (
        <section
          aria-label="Edit institution"
          className="rounded-lg border border-border bg-card p-5 shadow-sm"
        >
          <LpInstitutionForm
            organizationId={institution.organizationId}
            institution={institution}
            onCancel={() => open("idle")}
            onSaved={() => {
              setMode("idle");
              setMessage("Institution saved.");
            }}
          />
        </section>
      ) : null}

      {mode === "archive" && !isArchived ? (
        <div
          role="group"
          aria-label="Confirm archiving institution"
          className="space-y-3 rounded-lg border border-border bg-card p-4"
        >
          <FormAlert failure={failure} onReload={() => open("idle")} />
          <p className="text-xs text-muted-foreground">
            Archive this institution? The record and its contacts become
            read-only until it is restored.
          </p>
          <ConfirmButtons
            isPending={isPending}
            confirmLabel="Confirm archive"
            onConfirm={() => setArchived(true)}
            onCancel={() => open("idle")}
          />
        </div>
      ) : null}

      {mode === "restore" && isArchived ? (
        <form
          noValidate
          className="max-w-md space-y-3 rounded-lg border border-border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            setArchived(false);
          }}
        >
          <FormAlert failure={failure} onReload={() => open("idle")} />
          <TextField
            label="New name (optional)"
            name="newName"
            autoFocus
            hint="Leave blank to keep the current name. Needed only if an active institution now uses it."
            value={newName}
            disabled={isPending}
            error={fieldErrors["newName"]?.[0]}
            onChange={(event) => setNewName(event.target.value)}
          />
          <FormButtons
            isPending={isPending}
            submitLabel="Restore institution"
            onCancel={() => open("idle")}
          />
        </form>
      ) : null}
    </div>
  );
}
