"use client";

import * as React from "react";
import { Link2, Loader2, Unlink } from "lucide-react";

import { grantLpPortalAccessAction, revokeLpPortalAccessAction } from "@/actions/vdr";
import { ConfirmButtons, SelectField } from "@/components/crm/form-fields";
import { Button } from "@/components/ui/button";
import { VdrActionAlert } from "@/components/vdr/vdr-action-alert";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import { grantLpPortalAccessSchema, revokeLpPortalAccessSchema } from "@/lib/schemas/vdr";

export interface PortalMemberChoice {
  membershipId: string;
  label: string;
}

export function GrantPortalAccessForm({
  organizationId,
  lpInstitutionId,
  members,
  linkListIncomplete,
}: {
  organizationId: string;
  lpInstitutionId: string;
  members: readonly PortalMemberChoice[];
  /** The org-wide active-link list was truncated: a listed member may already be linked. */
  linkListIncomplete: boolean;
}): React.JSX.Element {
  const action = usePipelineAction();
  const [membershipId, setMembershipId] = React.useState("");
  const [linked, setLinked] = React.useState<string | null>(null);
  const noMembers = members.length === 0;

  return (
    <form
      noValidate
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        setLinked(null);
        const label = members.find((member) => member.membershipId === membershipId)?.label ?? null;
        action.submit({
          schema: grantLpPortalAccessSchema,
          input: { organizationId, membershipId, lpInstitutionId },
          action: grantLpPortalAccessAction,
          onSuccess: () => {
            setMembershipId("");
            setLinked(label);
          },
        });
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[16rem] flex-1">
          <SelectField
            label="Link an External LP member"
            name="membershipId"
            value={membershipId}
            disabled={noMembers || action.isPending}
            error={action.fieldErrors.membershipId?.[0]}
            hint={
              noMembers
                ? "No eligible members: every active External LP is already linked, or none exist. Invite the person as an External LP on the Members page, or revoke their other link first."
                : linkListIncomplete
                  ? "Not every existing link could be checked. A member already linked to another institution will be refused; revoke that link first."
                  : "Only active External LP members without a link to any institution are listed."
            }
            onChange={(event) => setMembershipId(event.target.value)}
          >
            <option value="">Choose a member</option>
            {members.map((member) => (
              <option key={member.membershipId} value={member.membershipId}>
                {member.label}
              </option>
            ))}
          </SelectField>
        </div>
        <Button type="submit" size="sm" className="h-9" disabled={noMembers || action.isPending} aria-busy={action.isPending}>
          {action.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Link2 aria-hidden="true" />}
          <span>Link member</span>
        </Button>
      </div>
      <VdrActionAlert failure={action.failure} />
      {linked ? <VdrNotice tone="success">{linked} is now linked to this institution.</VdrNotice> : null}
    </form>
  );
}

export function RevokePortalAccessButton({
  organizationId,
  linkId,
  memberLabel,
}: {
  organizationId: string;
  linkId: string;
  memberLabel: string;
}): React.JSX.Element {
  const action = usePipelineAction();
  const [confirming, setConfirming] = React.useState(false);
  return (
    <div className="space-y-1">
      {confirming ? (
        <ConfirmButtons
          isPending={action.isPending}
          confirmLabel="Revoke link"
          destructive
          onConfirm={() =>
            action.submit({
              schema: revokeLpPortalAccessSchema,
              input: { organizationId, linkId },
              action: revokeLpPortalAccessAction,
              onSuccess: () => setConfirming(false),
            })
          }
          onCancel={() => {
            action.reset();
            setConfirming(false);
          }}
        />
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Revoke portal link for ${memberLabel}`}
          onClick={() => setConfirming(true)}
        >
          <Unlink aria-hidden="true" />
          <span>Revoke</span>
        </Button>
      )}
      <VdrActionAlert failure={action.failure} />
    </div>
  );
}
