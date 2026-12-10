import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ArrowLeftRight,
  ArrowRight,
  Database,
  FileCheck2,
  Shield,
  Sparkles,
  UserCheck,
} from "lucide-react";

import { PendingInvitationsPanel } from "@/components/organizations/pending-invitations-panel";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AuditLogTable } from "@/components/workspace/audit-log-table";
import {
  formatOrgMemberRole,
  RoleBadge,
} from "@/components/workspace/role-badge";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import { formatInstitutionalUtcDate } from "@/lib/schemas/common";
import {
  getWorkspaceContextBySlug,
  listOrganizationAuditLogs,
} from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "Workspace Governance Overview",
  description:
    "Multi-tenant workspace overview, role-based capability posture, and immutable governance audit trail.",
};

export interface WorkspaceOverviewPageProps {
  params: Promise<{
    orgSlug: string;
  }>;
}

function safeFormatUtcTimestamp(isoTimestamp: string): string {
  try {
    return formatInstitutionalUtcDate(isoTimestamp);
  } catch {
    return "—";
  }
}

export default async function WorkspaceOverviewPage({
  params,
}: WorkspaceOverviewPageProps): Promise<React.JSX.Element> {
  const { orgSlug } = await params;
  const context = await getWorkspaceContextBySlug(orgSlug);

  if (!context) {
    notFound();
  }

  const { organization, currentMembership, pendingInvitations } = context;
  const lpPortalTarget = externalLpRedirectTarget(currentMembership.role, organization.slug);
  if (lpPortalTarget) {
    redirect(lpPortalTarget);
  }

  const auditLogs = currentMembership.canViewAuditLogs
    ? await listOrganizationAuditLogs(organization.id, 30)
    : [];

  return (
    <div className="space-y-8">
      {/* Workspace Header */}
      <section
        aria-labelledby="workspace-overview-heading"
        className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start"
      >
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="font-mono text-xs">
              /app/{organization.slug}
            </Badge>
            <Badge variant="secondary" className="font-mono text-xs">
              Base Currency: {organization.baseCurrency}
            </Badge>
          </div>
          <h1
            id="workspace-overview-heading"
            className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl"
          >
            {organization.name}
          </h1>
          <p className="text-sm text-muted-foreground">
            Tenant-isolated capital formation workspace · Provisioned{" "}
            <span className="font-mono text-xs tabular-nums">
              {safeFormatUtcTimestamp(organization.createdAt)}
            </span>
          </p>
        </div>

        <Link
          href={`/app/${organization.slug}/settings/members`}
          className={buttonVariants({ variant: "outline", size: "default" })}
        >
          <Shield aria-hidden="true" className="h-4 w-4" />
          <span>Members &amp; RBAC</span>
          <ArrowRight aria-hidden="true" className="h-4 w-4" />
        </Link>
      </section>

      {/* Sandbox Reviewer Orientation Banner */}
      {organization.isSandbox ? (
        <div
          role="status"
          aria-label="Multi-tenant sandbox review guide"
          className="rounded-lg border border-primary/25 bg-card p-4 shadow-sm"
        >
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground"
              >
                <Sparkles className="h-4 w-4" />
              </span>
              <div className="space-y-1 text-xs leading-relaxed">
                <p className="font-semibold text-foreground">
                  Interactive Multi-Tenant Sandbox — Active Role:{" "}
                  {formatOrgMemberRole(currentMembership.role)}
                </p>
                <p className="text-muted-foreground">
                  Use the top-bar{" "}
                  <span className="font-medium text-foreground">
                    Org Switcher
                  </span>{" "}
                  to toggle between{" "}
                  <span className="font-medium text-foreground">
                    Redwood Crest Capital
                  </span>{" "}
                  (<code className="font-mono">Owner</code>) and{" "}
                  <span className="font-medium text-foreground">
                    Solstice Municipal Partners
                  </span>{" "}
                  (<code className="font-mono">Deal Lead</code>) to inspect live
                  PostgreSQL RLS isolation and read-only sandbox triggers.
                </p>
              </div>
            </div>
            <Badge
              variant="secondary"
              className="self-start whitespace-nowrap sm:self-center"
            >
              <ArrowLeftRight aria-hidden="true" className="h-3 w-3" />
              <span>Multi-Org RLS Demo</span>
            </Badge>
          </div>
        </div>
      ) : null}

      {/* Consent-Gated Pending Invitations */}
      {pendingInvitations.length > 0 ? (
        <PendingInvitationsPanel invitations={pendingInvitations} />
      ) : null}

      {/* 4-Card RBAC Capability Posture Grid */}
      <section
        aria-labelledby="rbac-posture-heading"
        className="space-y-4"
      >
        <div className="space-y-1">
          <h2
            id="rbac-posture-heading"
            className="text-base font-semibold tracking-tight text-foreground"
          >
            Session Identity &amp; RBAC Capability Posture
          </h2>
          <p className="text-xs text-muted-foreground">
            Effective permissions computed from your active membership and
            enforced independently in PostgreSQL Row-Level Security.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {/* Card 1: Active Role */}
          <Card className="flex flex-col justify-between">
            <CardHeader className="space-y-3 pb-3">
              <div className="flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary text-primary"
                >
                  <UserCheck className="h-4 w-4" />
                </span>
                <RoleBadge role={currentMembership.role} />
              </div>
              <CardTitle>Active Membership</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs text-muted-foreground">
              <p className="truncate font-mono text-foreground">
                {currentMembership.email ?? "Authenticated User"}
              </p>
              <p>
                Consent verified (
                <code className="rounded bg-secondary px-1 py-0.5 font-mono text-foreground">
                  status = &apos;active&apos;
                </code>
                ).
              </p>
            </CardContent>
          </Card>

          {/* Card 2: Member Governance */}
          <Card className="flex flex-col justify-between">
            <CardHeader className="space-y-3 pb-3">
              <div className="flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary text-primary"
                >
                  <Shield className="h-4 w-4" />
                </span>
                {currentMembership.canManageMembers ? (
                  <Badge variant="verified">Permitted</Badge>
                ) : organization.isSandbox ? (
                  <Badge variant="pending">Sandbox Locked</Badge>
                ) : (
                  <Badge variant="outline">Read-Only</Badge>
                )}
              </div>
              <CardTitle>Team &amp; Invite Controls</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs text-muted-foreground">
              <p>
                {currentMembership.canManageMembers
                  ? "Authorized to dispatch consent-gated invites and manage member roles."
                  : organization.isSandbox
                    ? "Mutations are locked by database sandbox guards to preserve shared demo state."
                    : "Member invitations and role changes require GP Owner or GP Admin authority."}
              </p>
              <Link
                href={`/app/${organization.slug}/settings/members`}
                className="inline-block font-medium text-primary underline-offset-4 hover:underline"
              >
                Inspect Member Roster →
              </Link>
            </CardContent>
          </Card>

          {/* Card 3: Tenant Isolation */}
          <Card className="flex flex-col justify-between">
            <CardHeader className="space-y-3 pb-3">
              <div className="flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary text-primary"
                >
                  <Database className="h-4 w-4" />
                </span>
                <Badge variant="verified">RLS Enforced</Badge>
              </div>
              <CardTitle>PostgreSQL Isolation</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs text-muted-foreground">
              <p>
                Queries execute under your SSR cookie session with{" "}
                <code className="rounded bg-secondary px-1 py-0.5 font-mono text-foreground">
                  (SELECT auth.uid())
                </code>{" "}
                predicates and{" "}
                <code className="rounded bg-secondary px-1 py-0.5 font-mono text-foreground">
                  BEFORE UPDATE
                </code>{" "}
                escalation guards.
              </p>
            </CardContent>
          </Card>

          {/* Card 4: Governance Audit Visibility */}
          <Card className="flex flex-col justify-between">
            <CardHeader className="space-y-3 pb-3">
              <div className="flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary text-primary"
                >
                  <FileCheck2 className="h-4 w-4" />
                </span>
                {currentMembership.canViewAuditLogs ? (
                  <Badge variant="verified" className="tabular-nums">
                    {auditLogs.length} Recent
                  </Badge>
                ) : (
                  <Badge variant="outline">Restricted</Badge>
                )}
              </div>
              <CardTitle>Audit Trail Visibility</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs text-muted-foreground">
              <p>
                {currentMembership.canViewAuditLogs
                  ? "Internal GP team members have full read visibility into append-only security logs."
                  : "External LP sessions are isolated from internal GP governance logs by RLS."}
              </p>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Immutable Governance Audit Log Table */}
      <section aria-label="Governance audit trail">
        <AuditLogTable
          orgSlug={organization.slug}
          logs={auditLogs}
          canViewAuditLogs={currentMembership.canViewAuditLogs}
          currentRole={currentMembership.role}
        />
      </section>
    </div>
  );
}
