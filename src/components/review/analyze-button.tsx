"use client";

import * as React from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";

import { analyzeCommunicationAction } from "@/actions/ai-suggestions";
import { SelectField } from "@/components/crm/form-fields";
import { PipelineActionAlert } from "@/components/pipeline/pipeline-notices";
import {
  currentPositionLabel,
  reviewHref,
  SANDBOX_REVIEW_REASON,
} from "@/components/review/review-view";
import { Button } from "@/components/ui/button";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import {
  analyzeCommunicationSchema,
  type AnalyzableDealDTO,
  type AnalyzeCommunicationResult,
  type SuggestionStatus,
} from "@/lib/schemas/ai-suggestions";

const EXISTING_COPY: Record<SuggestionStatus, string> = {
  pending: "Already analyzed for this deal. The suggestion is waiting for review.",
  approved: "Already analyzed for this deal. That suggestion was approved.",
  dismissed: "Already analyzed for this deal. That suggestion was dismissed.",
  superseded:
    "Already analyzed for this deal. That suggestion was superseded because the source changed.",
};

/** What the user is told after an analysis; an existing suggestion shows its real status. */
export function analyzeOutcomeView(
  result: AnalyzeCommunicationResult,
  suggestions: ReadonlyArray<{ id: string; status: SuggestionStatus }>,
): { message: string; link: "pending" | "resolved" | null } {
  if (result.outcome === "no_commitment_found") {
    return { message: "No commitment amount was found in this text.", link: null };
  }
  if (result.outcome === "created") {
    return { message: "AI suggestion created. It needs your review.", link: "pending" };
  }
  const status = suggestions.find((item) => item.id === result.suggestionId)?.status;
  if (!status) return { message: "Already analyzed for this deal.", link: "resolved" };
  return { message: EXISTING_COPY[status], link: status === "pending" ? "pending" : "resolved" };
}

export function AnalyzeButton({
  organizationId,
  orgSlug,
  communicationId,
  deals,
  suggestions,
  isSandbox,
}: {
  organizationId: string;
  orgSlug: string;
  communicationId: string;
  deals: readonly AnalyzableDealDTO[];
  suggestions: ReadonlyArray<{ id: string; status: SuggestionStatus }>;
  isSandbox: boolean;
}): React.JSX.Element {
  const { fieldErrors, failure, isPending, submit, reportFieldErrors } = usePipelineAction();
  const [dealId, setDealId] = React.useState(
    deals.length === 1 ? (deals[0] as AnalyzableDealDTO).id : "",
  );
  const [result, setResult] = React.useState<AnalyzeCommunicationResult | null>(null);
  const reasonId = React.useId();
  const outcome = result ? analyzeOutcomeView(result, suggestions) : null;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (isSandbox || isPending) return;
    setResult(null);
    if (!dealId) {
      reportFieldErrors({ dealId: ["Choose a deal."] });
      return;
    }
    submit({
      schema: analyzeCommunicationSchema,
      input: { organizationId, communicationId, dealId },
      action: analyzeCommunicationAction,
      onSuccess: setResult,
    });
  }

  return (
    <form noValidate aria-busy={isPending} onSubmit={handleSubmit} className="space-y-3">
      <PipelineActionAlert failure={failure} />
      <SelectField
        label="Deal"
        name="dealId"
        value={dealId}
        disabled={isPending || isSandbox}
        error={fieldErrors["dealId"]?.[0]}
        onChange={(event) => {
          setDealId(event.target.value);
          setResult(null);
        }}
      >
        <option value="">Choose a deal</option>
        {deals.map((deal) => (
          <option key={deal.id} value={deal.id}>
            {deal.institutionName} · {deal.fundName} (
            {currentPositionLabel(deal.stage, deal.openAmountCents, deal.currency)})
          </option>
        ))}
      </SelectField>
      <p className="text-xs text-muted-foreground">Analyzing sends this text to Google Gemini.</p>
      <Button
        type="submit"
        size="sm"
        disabled={isPending || isSandbox}
        aria-describedby={isSandbox ? reasonId : undefined}
      >
        {isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
        <span>{isPending ? "Analyzing..." : "Analyze"}</span>
      </Button>
      {isSandbox ? (
        <p id={reasonId} className="text-xs text-muted-foreground">
          {SANDBOX_REVIEW_REASON}
        </p>
      ) : null}
      <div role="status" className="text-sm text-foreground">
        {isPending ? <p>This can take up to 40 seconds.</p> : null}
        {!isPending && outcome ? (
          <p>
            {outcome.message}{" "}
            {outcome.link ? (
              <Link
                href={reviewHref(orgSlug, outcome.link)}
                className="font-medium text-primary underline underline-offset-2"
              >
                Open the review queue
              </Link>
            ) : null}
          </p>
        ) : null}
      </div>
    </form>
  );
}
