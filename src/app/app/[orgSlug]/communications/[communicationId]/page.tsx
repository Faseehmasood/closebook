import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import {
  RECEIVED_MATCHING_COPY,
  unmatchedHref,
} from "@/components/communications/communication-href";
import { ParticipantList } from "@/components/communications/participant-list";
import { DataWarning } from "@/components/crm/notices";
import { safeUtcDateTime } from "@/components/pipeline/format";
import { CommunicationSuggestions } from "@/components/review/communication-suggestions";
import { HighlightedBody } from "@/components/review/highlighted-body";
import { canManageSync } from "@/components/sync/sync-view";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import { deriveReviewCapabilities } from "@/lib/schemas/ai-suggestions";
import {
  listAnalyzableDeals,
  listSuggestionsForCommunication,
} from "@/lib/services/ai-suggestions";
import { getCommunicationDetail } from "@/lib/services/communications";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "Communication",
  description: "A synced email or meeting and its participants.",
};

export default async function CommunicationDetailPage({
  params,
}: {
  params: Promise<{ orgSlug: string; communicationId: string }>;
}): Promise<React.JSX.Element> {
  const { orgSlug, communicationId } = await params;
  const context = await getWorkspaceContextBySlug(orgSlug);
  if (!context) {
    notFound();
  }
  const { organization, currentMembership } = context;
  const lpPortalTarget = externalLpRedirectTarget(currentMembership.role, organization.slug);
  if (lpPortalTarget) {
    redirect(lpPortalTarget);
  }

  const communication = await getCommunicationDetail(organization.id, communicationId);
  if (!communication) {
    notFound();
  }
  const isManager = canManageSync(currentMembership.role);
  const capabilities = deriveReviewCapabilities({
    role: currentMembership.role,
    isSandbox: organization.isSandbox,
  });
  // A failed read is shown as a warning inside the section; the message itself stays usable.
  const [suggestions, analyzable] = capabilities.canView
    ? await Promise.all([
        listSuggestionsForCommunication(organization.id, communication.id).catch(() => null),
        listAnalyzableDeals(organization.id, communication.id).catch(() => null),
      ])
    : [null, null];

  return (
    <div className="space-y-6">
      <Link
        href={isManager ? unmatchedHref(organization.slug) : `/app/${organization.slug}/lps`}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <ArrowLeft aria-hidden="true" />
        <span>{isManager ? "Unmatched communications" : "LP Directory"}</span>
      </Link>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{communication.kind === "email" ? "Email" : "Meeting"}</Badge>
          <span className="text-xs text-muted-foreground tabular-nums">
            {safeUtcDateTime(communication.occurredAt)}
            {communication.endsAt ? ` to ${safeUtcDateTime(communication.endsAt)}` : ""}
          </span>
        </div>
        <h1 className="break-words text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          {communication.subject || "(No subject)"}
        </h1>
        <p className="text-xs text-muted-foreground">{RECEIVED_MATCHING_COPY}</p>
      </header>

      <section aria-labelledby="communication-body-heading" className="space-y-3">
        <h2 id="communication-body-heading" className="text-lg font-semibold tracking-tight">
          {communication.kind === "email" ? "Message" : "Meeting notes"}
        </h2>
        {communication.bodyText ? (
          // Untrusted external content: rendered as text only, never as HTML.
          <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-card p-4 font-sans text-sm shadow-sm">
            <HighlightedBody
              body={communication.bodyText}
              quotes={(suggestions?.items ?? []).map((item) => item.evidenceQuote)}
            />
          </pre>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-card p-4 text-sm text-muted-foreground">
            No text content was synced for this item.
          </p>
        )}
      </section>

      {capabilities.canView ? (
        <CommunicationSuggestions
          organizationId={organization.id}
          orgSlug={organization.slug}
          communicationId={communication.id}
          capabilities={capabilities}
          hasText={Boolean(communication.bodyText)}
          matchedInstitutionCount={communication.matchedInstitutionCount}
          suggestions={suggestions}
          analyzable={analyzable}
        />
      ) : null}

      <section aria-labelledby="communication-participants-heading" className="space-y-3">
        <h2
          id="communication-participants-heading"
          className="text-lg font-semibold tracking-tight"
        >
          Participants{" "}
          <span className="tabular-nums text-muted-foreground">
            ({communication.participants.length})
          </span>
        </h2>
        {communication.droppedParticipantCount > 0 ? (
          <DataWarning>
            {communication.droppedParticipantCount} participant record(s) failed validation and
            are not shown.
          </DataWarning>
        ) : null}
        {communication.participants.length > 0 ? (
          <ParticipantList orgSlug={organization.slug} participants={communication.participants} />
        ) : (
          <p className="text-sm text-muted-foreground">No participants to show.</p>
        )}
      </section>
    </div>
  );
}
