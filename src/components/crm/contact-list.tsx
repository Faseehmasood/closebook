import * as React from "react";

import { ContactControls } from "@/components/crm/contact-controls";
import { CreateContactPanel } from "@/components/crm/contact-form";
import { OpenPanelButton } from "@/components/crm/create-panel";
import { CREATE_PANEL_IDS, safeUtcDate } from "@/components/crm/labels";
import { DataWarning, EmptyState } from "@/components/crm/notices";
import { Badge } from "@/components/ui/badge";
import {
  type CrmCapabilitiesDTO,
  LP_CONTACTS_DETAIL_LIMIT,
  type LpInstitutionDetailDTO,
} from "@/lib/schemas/crm";

export function ContactList({
  detail,
  capabilities,
}: {
  detail: LpInstitutionDetailDTO;
  capabilities: CrmCapabilitiesDTO;
}): React.JSX.Element {
  const { institution, contacts, contactsTruncated, droppedContactCount } =
    detail;
  const institutionArchived = institution.archivedAt !== null;
  const canAdd = capabilities.canWriteLps && !institutionArchived;

  return (
    <section aria-labelledby="contacts-heading" className="space-y-4">
      <h2
        id="contacts-heading"
        className="text-base font-semibold text-foreground"
      >
        Contacts
      </h2>

      {canAdd ? (
        <CreateContactPanel
          toggleId={CREATE_PANEL_IDS.contact}
          organizationId={institution.organizationId}
          institutionId={institution.id}
        />
      ) : null}

      {contactsTruncated ? (
        <DataWarning>
          Only the first {LP_CONTACTS_DETAIL_LIMIT} contacts are shown.
        </DataWarning>
      ) : null}
      {droppedContactCount > 0 ? (
        <DataWarning>
          {droppedContactCount} contact record(s) failed validation and are not
          shown.
        </DataWarning>
      ) : null}

      {contacts.length === 0 && droppedContactCount === 0 ? (
        <EmptyState
          title="No contacts recorded"
          description={
            canAdd
              ? "Add the people your team deals with at this institution."
              : "There are no contacts on this record."
          }
        >
          {canAdd ? (
            <OpenPanelButton
              toggleId={CREATE_PANEL_IDS.contact}
              label="Add the first contact"
            />
          ) : null}
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {contacts.map((contact) => (
            <li
              key={contact.id}
              className="space-y-3 rounded-lg border border-border bg-card p-4 shadow-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="break-words text-sm font-semibold text-foreground">
                  {contact.fullName}
                </h3>
                {contact.isPrimary ? (
                  <Badge variant="verified">Primary</Badge>
                ) : null}
                {contact.archivedAt !== null ? (
                  <Badge variant="outline" className="tabular-nums">
                    Archived {safeUtcDate(contact.archivedAt)}
                  </Badge>
                ) : null}
              </div>
              <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-xs text-muted-foreground">Title</dt>
                  <dd className="break-words">
                    {contact.title ?? "Not recorded"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Email</dt>
                  <dd className="break-all">
                    {contact.email ?? "Not recorded"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Phone</dt>
                  <dd className="tabular-nums">
                    {contact.phone ?? "Not recorded"}
                  </dd>
                </div>
              </dl>
              <ContactControls
                contact={contact}
                institutionArchived={institutionArchived}
                canWriteLps={capabilities.canWriteLps}
                canArchive={capabilities.canArchive}
                canDeleteContacts={capabilities.canDeleteContacts}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
