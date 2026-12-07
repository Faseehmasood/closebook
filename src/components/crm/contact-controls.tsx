"use client";

import * as React from "react";
import { Archive, ArchiveRestore, Pencil, Trash2 } from "lucide-react";

import {
  deleteLpContactAction,
  setLpContactArchivedAction,
} from "@/actions/lp-crm";
import { ContactForm } from "@/components/crm/contact-form";
import { FormAlert, SuccessNote } from "@/components/crm/form-feedback";
import {
  ConfirmButtons,
  FormButtons,
  TextField,
} from "@/components/crm/form-fields";
import { Button } from "@/components/ui/button";
import { useCrmAction } from "@/hooks/use-crm-action";
import {
  deleteLpContactSchema,
  type LpContactDTO,
  setLpContactArchivedSchema,
} from "@/lib/schemas/crm";

type Mode = "idle" | "edit" | "archive" | "restore" | "delete";

export interface ContactControlsProps {
  contact: LpContactDTO;
  institutionArchived: boolean;
  canWriteLps: boolean;
  canArchive: boolean;
  canDeleteContacts: boolean;
}

export function ContactControls({
  contact,
  institutionArchived,
  canWriteLps,
  canArchive,
  canDeleteContacts,
}: ContactControlsProps): React.JSX.Element | null {
  const [mode, setMode] = React.useState<Mode>("idle");
  const [message, setMessage] = React.useState<string | null>(null);
  const [newEmail, setNewEmail] = React.useState("");
  const { fieldErrors, failure, isPending, reset, submit } = useCrmAction();

  const isArchived = contact.archivedAt !== null;
  const showEdit = canWriteLps && !isArchived && !institutionArchived;
  const showArchive = canArchive && !isArchived;
  // Restoring is not allowed while the parent institution is archived.
  const showRestore = canArchive && isArchived && !institutionArchived;

  if (!showEdit && !showArchive && !showRestore && !canDeleteContacts) {
    return null;
  }

  // A refresh can revoke the open mode (e.g. the institution was just archived); show buttons again.
  const isIdle =
    mode === "idle" ||
    (mode === "edit" && !showEdit) ||
    (mode === "archive" && !showArchive) ||
    (mode === "restore" && !showRestore);

  function open(next: Mode): void {
    reset();
    setMessage(null);
    setNewEmail("");
    setMode(next);
  }

  function setArchived(archived: boolean): void {
    submit({
      schema: setLpContactArchivedSchema,
      input: {
        organizationId: contact.organizationId,
        contactId: contact.id,
        archived,
        expectedRowVersion: contact.rowVersion,
        newEmail: archived || newEmail.trim() === "" ? undefined : newEmail,
      },
      action: setLpContactArchivedAction,
      onSuccess: () => {
        setMode("idle");
        setMessage(archived ? "Contact archived." : "Contact restored.");
      },
    });
  }

  function confirmDelete(): void {
    submit({
      schema: deleteLpContactSchema,
      input: {
        organizationId: contact.organizationId,
        contactId: contact.id,
      },
      action: deleteLpContactAction,
      onSuccess: () => setMode("idle"),
    });
  }

  return (
    <div className="space-y-3">
      {message ? <SuccessNote>{message}</SuccessNote> : null}

      {isIdle ? (
        <div className="flex flex-wrap gap-2">
          {showEdit ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Edit ${contact.fullName}`}
              onClick={() => open("edit")}
            >
              <Pencil aria-hidden="true" />
              <span>Edit</span>
            </Button>
          ) : null}
          {showArchive ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Archive ${contact.fullName}`}
              onClick={() => open("archive")}
            >
              <Archive aria-hidden="true" />
              <span>Archive</span>
            </Button>
          ) : null}
          {showRestore ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Restore ${contact.fullName}`}
              onClick={() => open("restore")}
            >
              <ArchiveRestore aria-hidden="true" />
              <span>Restore</span>
            </Button>
          ) : null}
          {canDeleteContacts ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Delete ${contact.fullName}`}
              onClick={() => open("delete")}
            >
              <Trash2 aria-hidden="true" />
              <span>Delete</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {mode === "edit" && showEdit ? (
        <ContactForm
          organizationId={contact.organizationId}
          institutionId={contact.lpInstitutionId}
          contact={contact}
          onCancel={() => open("idle")}
          onSaved={() => {
            setMode("idle");
            setMessage("Contact saved.");
          }}
        />
      ) : null}

      {mode === "archive" && showArchive ? (
        <div
          role="group"
          aria-label={`Confirm archiving ${contact.fullName}`}
          className="space-y-3"
        >
          <FormAlert failure={failure} onReload={() => open("idle")} />
          <p className="text-xs text-muted-foreground">
            Archive {contact.fullName}? The contact becomes read-only and is no
            longer primary.
          </p>
          <ConfirmButtons
            isPending={isPending}
            confirmLabel="Confirm archive"
            onConfirm={() => setArchived(true)}
            onCancel={() => open("idle")}
          />
        </div>
      ) : null}

      {mode === "delete" && canDeleteContacts ? (
        <div
          role="group"
          aria-label={`Confirm deleting ${contact.fullName}`}
          className="space-y-3"
        >
          <FormAlert failure={failure} onReload={() => open("idle")} />
          <p className="text-xs text-muted-foreground">
            Permanently delete {contact.fullName}? This cannot be undone.
          </p>
          <ConfirmButtons
            isPending={isPending}
            confirmLabel="Delete permanently"
            destructive
            onConfirm={confirmDelete}
            onCancel={() => open("idle")}
          />
        </div>
      ) : null}

      {mode === "restore" && showRestore ? (
        <form
          noValidate
          className="max-w-md space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            setArchived(false);
          }}
        >
          <FormAlert failure={failure} onReload={() => open("idle")} />
          <TextField
            label="New email (optional)"
            name="newEmail"
            type="email"
            autoFocus
            hint="Leave blank to keep the current email. Needed only if an active contact now uses it."
            value={newEmail}
            disabled={isPending}
            error={fieldErrors["newEmail"]?.[0]}
            onChange={(event) => setNewEmail(event.target.value)}
          />
          <FormButtons
            isPending={isPending}
            submitLabel="Restore contact"
            onCancel={() => open("idle")}
          />
        </form>
      ) : null}
    </div>
  );
}
