import { safeExactMoney } from "@/components/pipeline/format";
import {
  ANALYZABLE_DEAL_STAGES,
  formatReviewCursor,
  type ReviewCursor,
  type ReviewStatusFilter,
  type ReviewSuggestionDTO,
  type SuggestionStatus,
} from "@/lib/schemas/ai-suggestions";
import type { SupportedCurrency } from "@/lib/schemas/common";
import type { DealStage } from "@/lib/schemas/pipeline";
import { STAGE_LABELS } from "@/lib/schemas/pipeline-ui";

/** Pure display helpers for AI suggestions (no hooks, safe on server and client). */

export const SANDBOX_REVIEW_REASON =
  "This is a read-only sandbox, so AI suggestions cannot be changed here.";

export const SOURCE_REMOVED_COPY = "The source changed, so the quote was removed.";

export const SUGGESTION_STATUS_LABELS: Record<SuggestionStatus, string> = {
  pending: "Pending review",
  approved: "Approved",
  dismissed: "Dismissed",
  superseded: "Superseded",
};

/** The values one card was rendered with. Decisions are made against exactly these. */
export interface SuggestionSnapshot {
  id: string;
  institutionName: string;
  fundName: string;
  stage: DealStage;
  openAmountCents: number | null;
  rowVersion: number;
  proposedAmountCents: number;
  currency: SupportedCurrency;
}

export function toSuggestionSnapshot(suggestion: ReviewSuggestionDTO): SuggestionSnapshot {
  const { deal } = suggestion;
  return {
    id: suggestion.id,
    institutionName: deal.institutionName,
    fundName: deal.fundName,
    stage: deal.stage,
    openAmountCents: deal.openAmountCents,
    rowVersion: deal.rowVersion,
    proposedAmountCents: suggestion.proposedAmountCents,
    currency: suggestion.currency,
  };
}

export function currentPositionLabel(
  stage: DealStage,
  openAmountCents: number | null,
  currency: SupportedCurrency,
): string {
  const amount =
    openAmountCents === null ? "no amount" : safeExactMoney(openAmountCents, currency);
  return `${STAGE_LABELS[stage]}, ${amount}`;
}

/** Plain reasons why a decision is not offered; `null` means it is available. */
export function decisionBlockReasons(
  snapshot: Pick<SuggestionSnapshot, "stage" | "openAmountCents" | "proposedAmountCents">,
): { approve: string | null; edit: string | null } {
  const { stage, openAmountCents, proposedAmountCents } = snapshot;
  if (!ANALYZABLE_DEAL_STAGES.includes(stage)) {
    const reason = `This deal is now at ${STAGE_LABELS[stage]}, so a soft circle amount can no longer be applied.`;
    return { approve: reason, edit: reason };
  }
  if (stage === "soft_circle" && openAmountCents === proposedAmountCents) {
    return { approve: "The deal is already soft circled at this amount.", edit: null };
  }
  return { approve: null, edit: null };
}

export function reviewHref(
  orgSlug: string,
  status: ReviewStatusFilter = "pending",
  cursor: ReviewCursor | null = null,
): string {
  const params = new URLSearchParams();
  if (status !== "pending") params.set("status", status);
  if (cursor) params.set("cursor", formatReviewCursor(cursor));
  const query = params.toString();
  const path = `/app/${encodeURIComponent(orgSlug)}/review`;
  return query ? `${path}?${query}` : path;
}

export interface TextSegment {
  text: string;
  marked: boolean;
}

/**
 * Splits plain text around the first exact occurrence of each quote (overlaps are merged).
 * A quote that is not found leaves the text untouched. Never produces markup.
 */
export function splitByQuotes(body: string, quotes: readonly (string | null)[]): TextSegment[] {
  const ranges = quotes
    .flatMap((quote): Array<[number, number]> => {
      const start = quote ? body.indexOf(quote) : -1;
      return quote && start >= 0 ? [[start, start + quote.length]] : [];
    })
    .sort((a, b) => a[0] - b[0]);
  const segments: TextSegment[] = [];
  let position = 0;
  for (let index = 0; index < ranges.length; index += 1) {
    const [start, firstEnd] = ranges[index] as [number, number];
    let end = firstEnd;
    while (index + 1 < ranges.length && (ranges[index + 1] as [number, number])[0] <= end) {
      index += 1;
      end = Math.max(end, (ranges[index] as [number, number])[1]);
    }
    if (start > position) segments.push({ text: body.slice(position, start), marked: false });
    segments.push({ text: body.slice(start, end), marked: true });
    position = end;
  }
  if (position < body.length) segments.push({ text: body.slice(position), marked: false });
  return segments;
}
