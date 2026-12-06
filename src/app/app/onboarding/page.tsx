import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Landmark, ShieldCheck } from "lucide-react";

import { OnboardingWorkspaceForm } from "@/components/organizations/onboarding-workspace-form";
import { PendingInvitationsPanel } from "@/components/organizations/pending-invitations-panel";
import { Badge } from "@/components/ui/badge";
import { SignOutButton } from "@/components/workspace/sign-out-button";
import { getCurrentAuthUser } from "@/lib/services/auth";
import {
  listPendingUserInvitations,
  listUserMemberships,
} from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "Workspace Onboarding & Invitations",
  description:
    "Provision a dedicated institutional GP organization or accept pending Closebook workspace invitations.",
};

export default async function OnboardingPage(): Promise<React.JSX.Element> {
  const user = await getCurrentAuthUser();
  if (!user) {
    redirect("/login?next=/app/onboarding");
  }

  const [memberships, pendingInvitations] = await Promise.all([
    listUserMemberships(),
    listPendingUserInvitations(),
  ]);

  const fallbackWorkspaceSlug = user.isSandboxDemo
    ? "redwood-crest-capital"
    : (memberships[0]?.organizationSlug ?? null);

  return (
    <div className="flex min-h-screen flex-1 flex-col bg-background">
      {/* Minimal Institutional Onboarding Bar */}
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              aria-hidden="true"
              className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm"
            >
              <Landmark className="h-4 w-4" />
            </span>
            <span className="text-sm font-semibold tracking-tight text-foreground">
              Closebook
            </span>
          </Link>

          <div className="flex items-center gap-3">
            <span className="hidden max-w-[220px] truncate font-mono text-xs text-muted-foreground sm:inline-block">
              {user.email}
            </span>
            <SignOutButton />
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-2xl flex-1 space-y-6 px-4 py-10 focus:outline-none sm:px-6 lg:py-12"
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">Tenant Onboarding</Badge>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <ShieldCheck
                aria-hidden="true"
                className="h-3.5 w-3.5 text-primary"
              />
              <span>Database-Enforced Multi-Tenancy</span>
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
            Configure Your Institutional Workspace
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Accept pending organization invitations below or provision a new
            tenant-isolated GP capital formation workspace.
          </p>
        </div>

        {pendingInvitations.length > 0 ? (
          <PendingInvitationsPanel invitations={pendingInvitations} />
        ) : null}

        <OnboardingWorkspaceForm
          defaultDisplayName={user.fullName ?? ""}
          isSandboxDemo={user.isSandboxDemo}
          existingWorkspacesCount={memberships.length}
          fallbackWorkspaceSlug={fallbackWorkspaceSlug}
        />
      </main>
    </div>
  );
}
