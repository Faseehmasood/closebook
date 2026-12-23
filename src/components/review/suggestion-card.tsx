import * as React from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { communicationHref } from "@/components/communications/communication-href";
import { safeExactMoney, safeUtcDate, safeUtcDateTime } from "@/components/pipeline/format";
import {
  currentPositionLabel,
  SOURCE_REMOVED_COPY,
  SUGGESTION_STATUS_LABELS,
  toSuggestionSnapshot,
} from "@/components/review/review-view";
import { SuggestionActions } from "@/components/review/suggestion-actions";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import type {
  ReviewCapabilitiesDTO,
  ReviewSuggestionDTO,
  SuggestionStatus,
} from "@/lib/schemas/ai-suggestions";

const STATUS_VARIANTS: Record<SuggestionStatus, NonNullable<BadgeProps["variant"]>> = {
  pending: "pending",
  approved: "verified",
  dismissed: "outline",
  superseded: "secondary",
};

/** One AI suggestion. Must be rendered inside `ReviewActionsHost`. */
export function SuggestionCard({
  orgSlug,
  suggestion,
  capabilities,
  showSource = true,
}: {
  orgSlug: string;
  suggestion: ReviewSuggestionDTO;
  capabilities: ReviewCapabilitiesDTO;
  showSource?: boolean;
}): React.JSX.Element {
  const { deal, communication, currency, status } = suggestion;
  const headingId = `suggestion-${suggestion.id}`;
  const sourceKind = communication.kind === "email" ? "Email" : "Meeting";

  return (
    <article
      aria-labelledby={headingId}
      className="space-y-4 rounded-lg border border-border bg-card p-5 shadow-sm"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={headingId} className="text-base font-semibold text-foreground">
            {deal.institutionName}
          </h3>
          <p className="text-sm text-muted-foreground">{deal.fundName}</p>
        </div>
        <Badge variant={STATUS_VARIANTS[status]}>{SUGGESTION_STATUS_LABELS[status]}</Badge>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="min-w-0 space-y-2">
          {suggestion.evidenceQuote ? (
            <blockquote className="whitespace-pre-wrap break-words border-l-2 border-border pl-3 text-sm text-foreground">
              {suggestion.evidenceQuote}
            </blockquote>
          ) : (
            <p className="text-sm text-muted-foreground">{SOURCE_REMOVED_COPY}</p>
          )}
          <p className="break-words text-xs text-muted-foreground">
            {sourceKind}: {communication.subject || "(No subject)"}
            {communication.occurredAt ? (
              <span className="tabular-nums"> · {safeUtcDate(communication.occurredAt)}</span>
            ) : null}
          </p>
          {showSource || status === "pending" ? (
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
              {showSource ? (
                <Link
                  href={communicationHref(orgSlug, communication.id)}
                  className="font-medium text-primary underline underline-offset-2"
                >
                  View source
                </Link>
              ) : null}
              {status === "pending" ? (
                <span className="text-muted-foreground">
                  Check the full message before approving.
                </span>
              ) : null}
            </p>
          ) : null}
        </div>

        <dl className="flex flex-wrap items-center gap-3 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">Current</dt>
            <dd className="tabular-nums">
              {currentPositionLabel(deal.stage, deal.openAmountCents, currency)}
            </dd>
          </div>
          <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
          <div>
            <dt className="text-xs text-muted-foreground">Proposed soft circle</dt>
            <dd className="text-base font-semibold tabular-nums">
              {safeExactMoney(suggestion.proposedAmountCents, currency)}
            </dd>
          </div>
          {status === "approved" && suggestion.finalAmountCents !== null ? (
            <div className="w-full">
              <dt className="text-xs text-muted-foreground">Approved amount</dt>
              <dd className="tabular-nums">
                {safeExactMoney(suggestion.finalAmountCents, currency)}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>

      <p className="text-xs text-muted-foreground">
        AI suggestion · Model {suggestion.model} ·{" "}
        <span className="tabular-nums">{safeUtcDate(suggestion.createdAt)}</span>
      </p>
      {suggestion.decidedAt ? (
        <p className="text-xs text-muted-foreground">
          Reviewed{suggestion.decidedByName ? ` by ${suggestion.decidedByName}` : ""} on{" "}
          <span className="tabular-nums">{safeUtcDateTime(suggestion.decidedAt)}</span>
        </p>
      ) : null}

      {status === "pending" && (capabilities.canDecide || capabilities.isReadOnlySandbox) ? (
        <SuggestionActions
          snapshot={toSuggestionSnapshot(suggestion)}
          isSandbox={capabilities.isReadOnlySandbox}
        />
      ) : null}
    </article>
  );
}
