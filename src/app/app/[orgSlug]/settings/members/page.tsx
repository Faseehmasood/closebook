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
  title: "Members",
  description:
    "Invite people to this workspace and set what each of them can do.",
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
        aria-labelledby="members-heading"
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
            id="members-heading"
            className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl"
          >
            Members
          </h1>
          <p className="text-sm text-muted-foreground">
            Invite colleagues and external LPs, and set what each person can do.
          </p>
        </div>

        <Link
          href={`/app/${organization.slug}`}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Back to Home</span>
        </Link>
      </section>

      {/* Sandbox read-only notice */}
      {organization.isSandbox ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-border bg-warning-tint p-4 text-warning"
        >
          <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            This is a read-only sample workspace. Adding, changing and removing members is turned
            off so every visitor sees the same team.
          </p>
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
        <div className="max-w-[720px]">
          <AddMemberForm
            organizationId={organization.id}
            callerRole={currentMembership.role}
          />
        </div>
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
