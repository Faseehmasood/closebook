import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  cursorPageHref,
  firstParam,
  RECEIVED_MATCHING_COPY,
  unmatchedHref,
} from "@/components/communications/communication-href";
import { CommunicationList, CursorPagination } from "@/components/communications/communication-list";
import { OwnerAdminRestricted } from "@/components/communications/restricted";
import { DataWarning, EmptyState } from "@/components/crm/notices";
import { canManageSync, syncSettingsHref } from "@/components/sync/sync-view";
import { buttonVariants } from "@/components/ui/button";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import { parseCommunicationCursor } from "@/lib/schemas/communications";
import type { RawSearchParams } from "@/lib/schemas/crm";
import { listUnmatchedCommunications } from "@/lib/services/communications";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "Unmatched communications",
  description: "Synced emails and meetings that matched no LP institution.",
};

export default async function UnmatchedCommunicationsPage({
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
  if (!canManageSync(currentMembership.role)) {
    return (
      <OwnerAdminRestricted
        orgSlug={organization.slug}
        description="Unmatched communications are reviewed by a GP Owner or GP Admin."
      />
    );
  }

  const cursor = parseCommunicationCursor(firstParam(rawSearchParams["before"]));
  const page = await listUnmatchedCommunications(organization.id, cursor);
  const path = unmatchedHref(organization.slug);

  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Unmatched communications
        </h1>
        <p className="text-sm text-muted-foreground">
          Emails and meetings that matched no LP institution. Matched items appear on each LP
          institution page. {RECEIVED_MATCHING_COPY}
        </p>
      </header>

      {page.droppedRowCount > 0 ? (
        <DataWarning>
          {page.droppedRowCount} communication record(s) failed validation and are not shown.
        </DataWarning>
      ) : null}

      {page.items.length > 0 ? (
        <CommunicationList
          orgSlug={organization.slug}
          items={page.items}
          label="Unmatched communications"
        />
      ) : page.droppedRowCount === 0 ? (
        <EmptyState
          title={cursor ? "No older communications" : "No unmatched communications"}
          description={
            cursor
              ? "You have reached the end of the list."
              : "Nothing is waiting here. Check your sync connections if you expected items, then reload."
          }
        >
          <Link
            href={syncSettingsHref(organization.slug)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Email &amp; meeting sync
          </Link>
        </EmptyState>
      ) : null}

      <CursorPagination
        label="Unmatched communications pages"
        newestHref={cursor ? cursorPageHref(path, rawSearchParams, "before", null) : null}
        olderHref={
          page.nextCursor
            ? cursorPageHref(path, rawSearchParams, "before", page.nextCursor)
            : null
        }
      />
    </div>
  );
}
