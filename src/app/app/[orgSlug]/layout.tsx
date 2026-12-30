import * as React from "react";
import { redirect } from "next/navigation";

import { Toaster } from "@/components/ui/sonner";
import {
  WorkspaceMobileNav,
  WorkspaceSidebar,
} from "@/components/workspace/workspace-sidebar";
import { WorkspaceTopbar } from "@/components/workspace/workspace-topbar";
import { deriveReviewCapabilities } from "@/lib/schemas/ai-suggestions";
import { countPendingSuggestions } from "@/lib/services/ai-suggestions";
import { getCurrentAuthUser } from "@/lib/services/auth";
import { getCrmCapabilities } from "@/lib/services/funds";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";

export interface WorkspaceOrgLayoutProps {
  children: React.ReactNode;
  params: Promise<{
    orgSlug: string;
  }>;
}

export default async function WorkspaceOrgLayout({
  children,
  params,
}: WorkspaceOrgLayoutProps): Promise<React.JSX.Element> {
  const { orgSlug } = await params;

  const [user, context] = await Promise.all([
    getCurrentAuthUser(),
    getWorkspaceContextBySlug(orgSlug),
  ]);

  if (!user) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}`)}`);
  }

  // When `context` is null (unknown slug, non-member, or unaccepted invite),
  // render a neutral tenant-safe container without leaking organization chrome
  // so child routes trigger `notFound()` into `src/app/app/[orgSlug]/not-found.tsx`.
  if (!context) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        className="flex min-h-screen flex-1 flex-col bg-background focus:outline-none"
      >
        {children}
      </main>
    );
  }

  const { canViewCrm } = getCrmCapabilities({
    role: context.currentMembership.role,
    isSandbox: context.organization.isSandbox,
  });

  // The count is decoration: a failure must never break the workspace layout.
  const pendingReviewCount = deriveReviewCapabilities({
    role: context.currentMembership.role,
    isSandbox: context.organization.isSandbox,
  }).canView
    ? await countPendingSuggestions(context.organization.id).catch(() => null)
    : null;

  return (
    <div className="flex min-h-screen flex-1 bg-background">
      <WorkspaceSidebar
        orgSlug={context.organization.slug}
        orgName={context.organization.name}
        baseCurrency={context.organization.baseCurrency}
        isSandbox={context.organization.isSandbox}
        role={context.currentMembership.role}
        pendingInvitationsCount={context.pendingInvitations.length}
        canViewCrm={canViewCrm}
        pendingReviewCount={pendingReviewCount}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <WorkspaceTopbar
          organization={context.organization}
          currentMembership={context.currentMembership}
          memberships={context.memberships}
          isSandboxDemo={user.isSandboxDemo}
        />

        <WorkspaceMobileNav
          orgSlug={context.organization.slug}
          pendingInvitationsCount={context.pendingInvitations.length}
          canViewCrm={canViewCrm}
          role={context.currentMembership.role}
          pendingReviewCount={pendingReviewCount}
        />

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 px-4 py-6 focus:outline-none sm:px-6 lg:px-8 lg:py-8"
        >
          <div className="mx-auto max-w-[1600px]">{children}</div>
        </main>
      </div>
      <Toaster />
    </div>
  );
}
