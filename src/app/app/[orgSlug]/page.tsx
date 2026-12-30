import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Lock } from "lucide-react";

import { PendingInvitationsPanel } from "@/components/organizations/pending-invitations-panel";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import { getWorkspaceNavSections } from "@/components/workspace/nav-items";
import { getCrmCapabilities } from "@/lib/services/funds";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "Home",
  description: "Workspace start page.",
};

export interface WorkspaceHomePageProps {
  params: Promise<{
    orgSlug: string;
  }>;
}

export default async function WorkspaceHomePage({
  params,
}: WorkspaceHomePageProps): Promise<React.JSX.Element> {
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

  const { canViewCrm } = getCrmCapabilities({
    role: currentMembership.role,
    isSandbox: organization.isSandbox,
  });
  const links = getWorkspaceNavSections({
    orgSlug: organization.slug,
    role: currentMembership.role,
    canViewCrm,
  })
    .flatMap((section) => section.items)
    .filter((item) => !item.exact && !item.restricted);

  return (
    <div className="max-w-[720px] space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">{organization.name}</h1>

      {organization.isSandbox ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-border bg-warning-tint p-4 text-warning"
        >
          <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            This is a sample workspace with made-up data. You can look around, but changes are
            turned off.
          </p>
        </div>
      ) : null}

      {pendingInvitations.length > 0 ? (
        <PendingInvitationsPanel invitations={pendingInvitations} />
      ) : null}

      <ul
        aria-label="Sections"
        className="divide-y divide-border rounded-lg border border-border bg-card"
      >
        {links.map((item) => {
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                className="flex items-start gap-3 px-4 py-3 hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-accent-strong" />
                <span>
                  <span className="block font-medium text-foreground">{item.label}</span>
                  <span className="block text-muted-foreground">{item.description}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
