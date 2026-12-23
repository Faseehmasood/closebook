import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { firstParam } from "@/components/communications/communication-href";
import { CursorPagination } from "@/components/communications/communication-list";
import { OwnerAdminRestricted } from "@/components/communications/restricted";
import { DataWarning, EmptyState, SandboxReadOnlyBanner } from "@/components/crm/notices";
import { ReviewActionsHost } from "@/components/review/review-actions-host";
import { reviewHref } from "@/components/review/review-view";
import { SuggestionCard } from "@/components/review/suggestion-card";
import { buttonVariants } from "@/components/ui/button";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import {
  deriveReviewCapabilities,
  parseReviewCursor,
  reviewStatusFilterSchema,
} from "@/lib/schemas/ai-suggestions";
import type { RawSearchParams } from "@/lib/schemas/crm";
import { listReviewSuggestions } from "@/lib/services/ai-suggestions";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "Review queue",
  description: "AI suggestions waiting for your review.",
};

const TABS = [
  { status: "pending", label: "Pending" },
  { status: "resolved", label: "Reviewed" },
] as const;

export default async function ReviewQueuePage({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string }>;
  searchParams?: Promise<RawSearchParams>;
}): Promise<React.JSX.Element> {
  const [{ orgSlug }, rawSearchParams = {}] = await Promise.all([params, searchParams]);
  const context = await getWorkspaceContextBySlug(orgSlug);
  if (!context) {
    notFound();
  }
  const { organization, currentMembership } = context;
  const lpPortalTarget = externalLpRedirectTarget(currentMembership.role, organization.slug);
  if (lpPortalTarget) {
    redirect(lpPortalTarget);
  }
  const capabilities = deriveReviewCapabilities({
    role: currentMembership.role,
    isSandbox: organization.isSandbox,
  });
  if (!capabilities.canView) {
    return (
      <OwnerAdminRestricted
        orgSlug={organization.slug}
        description="The review queue is available to GP Owners, GP Admins and Deal Leads."
      />
    );
  }

  const parsedStatus = reviewStatusFilterSchema.safeParse(firstParam(rawSearchParams["status"]));
  const status = parsedStatus.success ? parsedStatus.data : "pending";
  const cursor = parseReviewCursor(firstParam(rawSearchParams["cursor"]));
  const page = await listReviewSuggestions({ organizationId: organization.id, status, cursor });

  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Review queue
        </h1>
        <p className="text-sm text-muted-foreground">
          AI suggestions from synced emails and meetings. Nothing changes in the pipeline until you
          approve it.
        </p>
      </header>

      {capabilities.isReadOnlySandbox ? <SandboxReadOnlyBanner /> : null}

      <nav aria-label="Suggestion status" className="flex flex-wrap gap-2">
        {TABS.map((tab) => (
          <Link
            key={tab.status}
            href={reviewHref(organization.slug, tab.status)}
            aria-current={tab.status === status ? "page" : undefined}
            className={buttonVariants({
              variant: tab.status === status ? "default" : "outline",
              size: "sm",
            })}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      <div className="space-y-4">
        <ReviewActionsHost organizationId={organization.id}>
          {page.droppedRowCount > 0 ? (
            <DataWarning>
              {page.droppedRowCount} suggestion record(s) failed validation and are not shown.
            </DataWarning>
          ) : null}

          {page.items.length > 0 ? (
            page.items.map((suggestion) => (
              <SuggestionCard
                key={suggestion.id}
                orgSlug={organization.slug}
                suggestion={suggestion}
                capabilities={capabilities}
              />
            ))
          ) : page.droppedRowCount === 0 ? (
            <EmptyState
              title={
                cursor
                  ? "No older suggestions"
                  : status === "pending"
                    ? "Nothing to review"
                    : "No reviewed suggestions yet"
              }
              description={
                cursor
                  ? "You have reached the end of the list."
                  : "Open a synced email or meeting from an LP institution and choose Analyze."
              }
            >
              <Link
                href={`/app/${organization.slug}/lps`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Go to LP Directory
              </Link>
            </EmptyState>
          ) : null}
        </ReviewActionsHost>
      </div>

      <CursorPagination
        label="Review queue pages"
        newestHref={cursor ? reviewHref(organization.slug, status) : null}
        olderHref={
          page.nextCursor ? reviewHref(organization.slug, status, page.nextCursor) : null
        }
      />
    </div>
  );
}
