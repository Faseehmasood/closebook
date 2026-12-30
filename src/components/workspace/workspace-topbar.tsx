import * as React from "react";
import Link from "next/link";
import { Landmark, Lock } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { OrgSwitcher } from "@/components/workspace/org-switcher";
import { RoleBadge } from "@/components/workspace/role-badge";
import { SignOutButton } from "@/components/workspace/sign-out-button";
import type {
  OrganizationDTO,
  WorkspaceCurrentMembershipDTO,
  WorkspaceMembershipSummaryDTO,
} from "@/lib/schemas/organizations";

export interface WorkspaceTopbarProps {
  organization: OrganizationDTO;
  currentMembership: WorkspaceCurrentMembershipDTO;
  memberships: WorkspaceMembershipSummaryDTO[];
  isSandboxDemo: boolean;
}

export function WorkspaceTopbar({
  organization,
  currentMembership,
  memberships,
  isSandboxDemo,
}: WorkspaceTopbarProps): React.JSX.Element {
  const identityLabel =
    currentMembership.displayName ??
    currentMembership.email ??
    "Authenticated Member";

  return (
    <header className="sticky top-0 z-20 border-b border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85">
      <div className="flex min-h-[47px] flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-1.5 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center gap-3">
          {/* Mobile Brand Mark */}
          <Link
            href="/"
            aria-label="Closebook Home"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm lg:hidden"
          >
            <Landmark aria-hidden="true" className="h-4 w-4" />
          </Link>

          <OrgSwitcher
            currentOrgSlug={organization.slug}
            memberships={memberships}
            isSandboxDemo={isSandboxDemo}
          />

          {organization.isSandbox ? (
            <Badge variant="pending" className="hidden gap-1 sm:inline-flex">
              <Lock aria-hidden="true" className="h-3 w-3 shrink-0" />
              <span>Sandbox Read-Only</span>
            </Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden items-center gap-2 border-r border-border pr-3 md:flex">
            <div className="text-right">
              <p className="max-w-[180px] truncate text-xs font-medium text-foreground">
                {identityLabel}
              </p>
              {currentMembership.email &&
              currentMembership.displayName &&
              currentMembership.displayName !== currentMembership.email ? (
                <p className="max-w-[180px] truncate font-mono text-xs text-muted-foreground">
                  {currentMembership.email}
                </p>
              ) : null}
            </div>
            <RoleBadge role={currentMembership.role} />
          </div>

          <SignOutButton />
        </div>
      </div>
    </header>
  );
}
