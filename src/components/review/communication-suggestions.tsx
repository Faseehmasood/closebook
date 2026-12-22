import * as React from "react";

import { DataWarning } from "@/components/crm/notices";
import { AnalyzeButton } from "@/components/review/analyze-button";
import { ReviewActionsHost } from "@/components/review/review-actions-host";
import { SuggestionCard } from "@/components/review/suggestion-card";
import type { ReviewCapabilitiesDTO } from "@/lib/schemas/ai-suggestions";
import type {
  AnalyzableDealList,
  CommunicationSuggestionList,
} from "@/lib/services/ai-suggestions";

/** `null` for either list means that read failed (never shown as "none"). */
export function CommunicationSuggestions({
  organizationId,
  orgSlug,
  communicationId,
  capabilities,
  hasText,
  matchedInstitutionCount,
  suggestions,
  analyzable,
}: {
  organizationId: string;
  orgSlug: string;
  communicationId: string;
  capabilities: ReviewCapabilitiesDTO;
  hasText: boolean;
  matchedInstitutionCount: number;
  suggestions: CommunicationSuggestionList | null;
  analyzable: AnalyzableDealList | null;
}): React.JSX.Element {
  const showAnalyze = capabilities.canAnalyze || capabilities.isReadOnlySandbox;
  const blockedReason = !hasText
    ? "There is no text to analyze."
    : matchedInstitutionCount === 0
      ? "This is not matched to an LP institution, so there is no deal to analyze it against."
      : analyzable && analyzable.deals.length === 0 && analyzable.droppedRowCount === 0
        ? "No deal to analyze against. The LP institution needs a deal in Prospect, Engaged or Soft circle, in a fund that is planning or raising."
        : null;

  return (
    <section aria-labelledby="communication-suggestions-heading" className="space-y-3">
      <h2 id="communication-suggestions-heading" className="text-lg font-semibold tracking-tight">
        AI suggestions
      </h2>
      <ReviewActionsHost organizationId={organizationId}>
        {showAnalyze ? (
          <div className="rounded-lg border border-border bg-card p-4">
            {blockedReason ? (
              <p className="text-sm text-muted-foreground">{blockedReason}</p>
            ) : analyzable ? (
              <div className="space-y-3">
                {analyzable.droppedRowCount > 0 || analyzable.truncated ? (
                  <DataWarning>Some deals are not listed.</DataWarning>
                ) : null}
                <AnalyzeButton
                  organizationId={organizationId}
                  orgSlug={orgSlug}
                  communicationId={communicationId}
                  deals={analyzable.deals}
                  suggestions={(suggestions?.items ?? []).map(({ id, status }) => ({ id, status }))}
                  isSandbox={capabilities.isReadOnlySandbox}
                />
              </div>
            ) : (
              <DataWarning>Deals could not be loaded. Reload the page to analyze.</DataWarning>
            )}
          </div>
        ) : null}
        {suggestions === null ? (
          <DataWarning>Suggestions could not be loaded. Reload the page to try again.</DataWarning>
        ) : (
          <>
            {suggestions.droppedRowCount > 0 ? (
              <DataWarning>
                {suggestions.droppedRowCount} suggestion record(s) failed validation and are not
                shown.
              </DataWarning>
            ) : null}
            {suggestions.truncated ? (
              <DataWarning>Only the newest suggestions are shown.</DataWarning>
            ) : null}
            {suggestions.items.map((suggestion) => (
              <SuggestionCard
                key={suggestion.id}
                orgSlug={orgSlug}
                suggestion={suggestion}
                capabilities={capabilities}
                showSource={false}
              />
            ))}
          </>
        )}
      </ReviewActionsHost>
    </section>
  );
}
