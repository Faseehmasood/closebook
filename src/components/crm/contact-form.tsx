"use client";

import * as React from "react";

import { createLpContactAction, updateLpContactAction } from "@/actions/lp-crm";
import { CreatePanel } from "@/components/crm/create-panel";
import { FormAlert, SuccessNote } from "@/components/crm/form-feedback";
import { FormButtons, TextField } from "@/components/crm/form-fields";
import { useCrmAction } from "@/hooks/use-crm-action";
import {
  createLpContactSchema,
  type LpContactDTO,
  updateLpContactSchema,
} from "@/lib/schemas/crm";

interface ContactFormProps {
  organizationId: string;
  institutionId: string;
  contact?: LpContactDTO;
  onSaved: (contact: LpContactDTO) => void;
  onCancel: () => void;
}

export function ContactForm({
  organizationId,
  institutionId,
  contact,
  onSaved,
  onCancel,
}: ContactFormProps): React.JSX.Element {
  const { fieldErrors, failure, isPending, submit } = useCrmAction();
  // Snapshot the version the user started from so a background refresh cannot mask a stale edit.
  const [snapshot] = React.useState(contact);
  const [fullName, setFullName] = React.useState(snapshot?.fullName ?? "");
  const [title, setTitle] = React.useState(snapshot?.title ?? "");
  const [email, setEmail] = React.useState(snapshot?.email ?? "");
  const [phone, setPhone] = React.useState(snapshot?.phone ?? "");
  const [isPrimary, setIsPrimary] = React.useState(
    snapshot?.isPrimary ?? false,
  );

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const shared = {
      organizationId,
      fullName,
      title,
      email,
      phone,
      isPrimary,
    };
    if (snapshot) {
      submit({
        schema: updateLpContactSchema,
        input: {
          ...shared,
          contactId: snapshot.id,
          expectedRowVersion: snapshot.rowVersion,
        },
        action: updateLpContactAction,
        onSuccess: (data) => onSaved(data.contact),
      });
      return;
    }
    submit({
      schema: createLpContactSchema,
      input: { ...shared, institutionId },
      action: createLpContactAction,
      onSuccess: (data) => onSaved(data.contact),
    });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="max-w-[720px] space-y-4">
      <FormAlert failure={failure} onReload={snapshot ? onCancel : undefined} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          label="Full name"
          name="fullName"
          autoFocus
          value={fullName}
          disabled={isPending}
          error={fieldErrors["fullName"]?.[0]}
          onChange={(event) => setFullName(event.target.value)}
        />
        <TextField
          label="Title (optional)"
          name="title"
          value={title}
          disabled={isPending}
          error={fieldErrors["title"]?.[0]}
          onChange={(event) => setTitle(event.target.value)}
        />
        <TextField
          label="Email (optional)"
          name="email"
          type="email"
          placeholder="investments@borealis-endowment.example"
          value={email}
          disabled={isPending}
          error={fieldErrors["email"]?.[0]}
          onChange={(event) => setEmail(event.target.value)}
        />
        <TextField
          label="Phone (optional)"
          name="phone"
          type="tel"
          className="tabular-nums"
          value={phone}
          disabled={isPending}
          error={fieldErrors["phone"]?.[0]}
          onChange={(event) => setPhone(event.target.value)}
        />
      </div>
      <label className="flex items-center gap-2 text-xs text-foreground">
        <input
          type="checkbox"
          name="isPrimary"
          checked={isPrimary}
          disabled={isPending}
          onChange={(event) => setIsPrimary(event.target.checked)}
          className="h-4 w-4 rounded border-input accent-primary"
        />
        <span>Primary contact (replaces any current primary contact)</span>
      </label>
      <FormButtons
        isPending={isPending}
        submitLabel={snapshot ? "Save changes" : "Add contact"}
        onCancel={onCancel}
      />
    </form>
  );
}

export function CreateContactPanel({
  toggleId,
  organizationId,
  institutionId,
}: {
  toggleId: string;
  organizationId: string;
  institutionId: string;
}): React.JSX.Element {
  return (
    <CreatePanel
      toggleId={toggleId}
      buttonLabel="New contact"
      title="Add contact"
    >
      {(close) => (
        <ContactForm
          organizationId={organizationId}
          institutionId={institutionId}
          onCancel={() => close()}
          onSaved={(contact) =>
            close(<SuccessNote>Added {contact.fullName}.</SuccessNote>)
          }
        />
      )}
    </CreatePanel>
  );
}
