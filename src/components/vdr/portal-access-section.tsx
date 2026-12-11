import * as React from "react";

import { Badge } from "@/components/ui/badge";
import {
  GrantPortalAccessForm,
  RevokePortalAccessButton,
} from "@/components/vdr/portal-access-controls";
import { safeVdrDate, VDR_PORTAL_LINK_NOTE } from "@/components/vdr/vdr-copy";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import { eligiblePortalMembers, memberLabel } from "@/components/vdr/vdr-rows";
import type { OrgMemberRole } from "@/lib/schemas/organizations";
import {
  type ActiveLpPortalLinkDTO,
  deriveVdrCapabilities,
  type LpPortalLinkDTO,
} from "@/lib/schemas/vdr";
import { listOrganizationMembers } from "@/lib/services/organizations";
import { type BoundedList, listActiveLpPortalLinksForOrg, listLpPortalLinks } from "@/lib/services/vdr";

export function PortalAccessHeading(): React.JSX.Element {
  return (
    <div className="space-y-1">
      <h2 id="lp-portal-access-heading" className="text-base font-semibold text-foreground">
        Portal access
      </h2>
      <p className="text-xs text-muted-foreground">
        External LP accounts linked here can open documents shared with this institution.{" "}
        {VDR_PORTAL_LINK_NOTE}
      </p>
    </div>
  );
}

/**
 * LP detail "Portal access" (owner/admin only; hidden for deal leads). Loads links and members
 * in parallel; a failed read degrades only this section.
 */
export async function PortalAccessSection({
  organizationId,
  institutionId,
  institutionArchived,
  role,
  isSandbox,
}: {
  organizationId: string;
  institutionId: string;
  institutionArchived: boolean;
  role: OrgMemberRole;
  isSandbox: boolean;
}): Promise<React.JSX.Element | null> {
  if (role !== "owner" && role !== "admin") return null;
  const capabilities = deriveVdrCapabilities(role, isSandbox);

  let links: BoundedList<LpPortalLinkDTO>;
  let members: Awaited<ReturnType<typeof listOrganizationMembers>>;
  let orgLinks: BoundedList<ActiveLpPortalLinkDTO>;
  try {
    [links, members, orgLinks] = await Promise.all([
      listLpPortalLinks(organizationId, institutionId),
      listOrganizationMembers(organizationId),
      listActiveLpPortalLinksForOrg(organizationId),
    ]);
  } catch {
    return (
      <section aria-labelledby="lp-portal-access-heading" className="space-y-3">
        <PortalAccessHeading />
        <VdrNotice tone="warning" title="Portal access could not be loaded">
          This does not mean there are no links. The rest of this page is unaffected; reload to retry.
        </VdrNotice>
      </section>
    );
  }

  const byMembership = new Map(members.map((member) => [member.id, member]));
  const active = links.items.filter((link) => link.revokedAt === null);
  const revokedCount = links.items.length - active.length;
  // Exclude members actively linked to ANY institution (org-wide), plus this page's own links
  // in case the org-wide list was truncated.
  const eligible = eligiblePortalMembers(members, [...orgLinks.items, ...active]);
  const linkListIncomplete = orgLinks.truncated || orgLinks.droppedRowCount > 0;
  const canManage = capabilities.canManagePortalLinks && !institutionArchived;

  return (
    <section aria-labelledby="lp-portal-access-heading" className="space-y-3">
      <PortalAccessHeading />

      {capabilities.isReadOnlySandbox ? (
        <VdrNotice tone="info">Read-only sandbox: portal links cannot be changed here.</VdrNotice>
      ) : null}
      {institutionArchived && !capabilities.isReadOnlySandbox ? (
        <VdrNotice tone="info">This institution is archived, so new portal links cannot be added.</VdrNotice>
      ) : null}
      {links.truncated ? (
        <VdrNotice tone="warning">Showing the newest portal links only.</VdrNotice>
      ) : null}
      {links.droppedRowCount > 0 ? (
        <VdrNotice tone="warning">
          <span className="tabular-nums">{links.droppedRowCount}</span> link record(s) failed validation and are not shown.
        </VdrNotice>
      ) : null}

      {active.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-card px-4 py-3 text-xs text-muted-foreground">
          No External LP account is linked to this institution.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {active.map((link) => {
            const member = byMembership.get(link.membershipId);
            const label = member ? memberLabel(member) : "Member no longer listed";
            return (
              <li key={link.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-foreground">{label}</p>
                  <p className="text-[11px] text-muted-foreground tabular-nums">
                    Linked {safeVdrDate(link.grantedAt)}
                    {member && member.status !== "active" ? (
                      <Badge variant="pending" className="ml-2">
                        Membership {member.status}
                      </Badge>
                    ) : null}
                  </p>
                </div>
                {capabilities.canManagePortalLinks ? (
                  <RevokePortalAccessButton organizationId={organizationId} linkId={link.id} memberLabel={label} />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {revokedCount > 0 ? (
        <p className="text-[11px] text-muted-foreground tabular-nums">
          {revokedCount} revoked {revokedCount === 1 ? "link" : "links"} kept for the record.
        </p>
      ) : null}

      {canManage ? (
        <GrantPortalAccessForm
          organizationId={organizationId}
          lpInstitutionId={institutionId}
          members={eligible.map((member) => ({ membershipId: member.id, label: memberLabel(member) }))}
          linkListIncomplete={linkListIncomplete}
        />
      ) : null}
    </section>
  );
}
