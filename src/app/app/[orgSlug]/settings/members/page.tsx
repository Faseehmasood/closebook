import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, Lock, ShieldCheck } from "lucide-react";

import { AddMemberForm } from "@/components/organizations/add-member-form";
import { MemberDirectoryTable } from "@/components/organizations/member-directory-table";
import { OrgPendingInvitationsTable } from "@/components/organizations/org-pending-invitations-table";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  formatOrgMemberRole,
  RoleBadge,
} from "@/components/workspace/role-badge";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import {
  getWorkspaceContextBySlug,
  listOrganizationMembers,
  listPendingInvitationsForOrg,
} from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "Members & Role-Based Access Control",
  description:
    "Manage institutional workspace members, consent-gated invitations, and least-privilege role assignments.",
};

export interface WorkspaceMembersPageProps {
  params: Promise<{
    orgSlug: string;
  }>;
}

export default async function WorkspaceMembersPage({
  params,
}: WorkspaceMembersPageProps): Promise<React.JSX.Element> {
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
  const [members, pendingInvitations] = await Promise.all([
    listOrganizationMembers(organization.id),
    currentMembership.canManageMembers
      ? listPendingInvitationsForOrg(organization.id)
      : Promise.resolve([]),
  ]);

  return (
    <div className="space-y-8">
      {/* Header */}
      <section
        aria-labelledby="members-rbac-heading"
        className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start"
      >
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="font-mono text-xs">
              {organization.name}
            </Badge>
            <RoleBadge role={currentMembership.role} />
          </div>
          <h1
            id="members-rbac-heading"
            className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl"
          >
            Members &amp; Role-Based Access Control
          </h1>
          <p className="text-sm text-muted-foreground">
            Manage GP Partners, IR Deal Leads, and External LP portal
            invitations with database-enforced privilege boundaries.
          </p>
        </div>

        <Link
          href={`/app/${organization.slug}`}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Back to Overview</span>
        </Link>
      </section>

      {/* Sandbox Read-Only Protection Banner */}
      {organization.isSandbox ? (
        <div
          role="status"
          aria-label="Sandbox read-only protection active"
          className="rounded-lg border border-amber-300 bg-amber-50/90 p-4 text-amber-950 shadow-sm"
        >
          <div className="flex items-start gap-3">
            <Lock
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-amber-800"
            />
            <div className="space-y-1 text-xs leading-relaxed">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-semibold text-amber-950">
                  Sandbox Read-Only Protection Enforced
                </p>
                <Badge variant="pending">Database Locked</Badge>
              </div>
              <p className="text-amber-900">
                <span className="font-medium">{organization.name}</span> is
                flagged with{" "}
                <code className="rounded border border-amber-300 bg-white/80 px-1 py-0.5 font-mono text-[11px]">
                  is_sandbox = true
                </code>
                . PostgreSQL Row-Level Security and{" "}
                <code className="rounded border border-amber-300 bg-white/80 px-1 py-0.5 font-mono text-[11px]">
                  BEFORE UPDATE / DELETE
                </code>{" "}
                triggers block member additions, role changes, and removals so
                every portfolio reviewer inspects a consistent synthetic roster.
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {/* Least-Privilege Notice for Non-Admins in Live Workspaces */}
      {!organization.isSandbox && !currentMembership.canManageMembers ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-border bg-secondary/45 p-4 text-xs leading-relaxed text-muted-foreground"
        >
          <ShieldCheck
            aria-hidden="true"
            className="mt-0.5 h-4 w-4 shrink-0 text-primary"
          />
          <p>
            Your active session holds{" "}
            <span className="font-semibold text-foreground">
              {formatOrgMemberRole(currentMembership.role)}
            </span>{" "}
            permissions (read-only directory access). Member invitations, role
            assignments, and revocations require{" "}
            <span className="font-medium text-foreground">GP Owner</span> or{" "}
            <span className="font-medium text-foreground">GP Admin</span>{" "}
            authority.
          </p>
        </div>
      ) : null}

      {/* Consent-Gated Member Invitation Form (Owners & Admins on Non-Sandbox Orgs) */}
      {currentMembership.canManageMembers ? (
        <AddMemberForm
          organizationId={organization.id}
          callerRole={currentMembership.role}
        />
      ) : null}

      {currentMembership.canManageMembers ? (
        <OrgPendingInvitationsTable
          organizationId={organization.id}
          invitations={pendingInvitations}
          callerRole={currentMembership.role}
        />
      ) : null}

      {/* Canonical Member Directory Table */}
      <MemberDirectoryTable
        organizationId={organization.id}
        members={members}
        currentUserId={currentMembership.userId}
        callerRole={currentMembership.role}
        canManageMembers={currentMembership.canManageMembers}
      />
    </div>
  );
}
