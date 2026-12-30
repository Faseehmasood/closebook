import * as React from "react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import { AuditLogTable } from "@/components/workspace/audit-log-table";
import {
  getWorkspaceContextBySlug,
  listOrganizationAuditLogs,
} from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "Activity log",
  description: "Record of changes made in this workspace.",
};

const ENTRY_LIMIT = 100;

export default async function WorkspaceActivityPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}): Promise<React.JSX.Element> {
  const { orgSlug } = await params;
  const context = await getWorkspaceContextBySlug(orgSlug);

  if (!context) {
    notFound();
  }

  const { organization, currentMembership } = context;
  const lpPortalTarget = externalLpRedirectTarget(currentMembership.role, organization.slug);
  if (lpPortalTarget) {
    redirect(lpPortalTarget);
  }

  const logs = currentMembership.canViewAuditLogs
    ? await listOrganizationAuditLogs(organization.id, ENTRY_LIMIT)
    : [];

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Activity log</h1>
        {currentMembership.role === "deal_lead" ? (
          <p className="text-muted-foreground">
            Invitation events are visible to owners and admins.
          </p>
        ) : null}
        {logs.length === ENTRY_LIMIT ? (
          <p className="text-muted-foreground">Showing the latest {ENTRY_LIMIT} entries.</p>
        ) : null}
      </div>

      <AuditLogTable
        orgSlug={organization.slug}
        logs={logs}
        canViewAuditLogs={currentMembership.canViewAuditLogs}
        currentRole={currentMembership.role}
      />
    </div>
  );
}
