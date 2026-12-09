import * as React from "react";
import Link from "next/link";

import { formatTicketRange } from "@/components/crm/labels";
import { DataWarning, EmptyState } from "@/components/crm/notices";
import { safeExactMoney } from "@/components/pipeline/format";
import { LedgerStatusBadge, StageBadge } from "@/components/pipeline/stage-badge";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import type { LpInstitutionDTO } from "@/lib/schemas/crm";
import type { LpDealDTO } from "@/lib/services/pipeline";

function liveClosedCents(deal: LpDealDTO): number {
  return deal.commitments.reduce(
    (sum, commitment) => (commitment.voidedAt === null ? sum + commitment.amountCents : sum),
    0,
  );
}

/**
 * READ-ONLY pipeline summary on the LP detail page. Amounts are in each deal's FUND currency.
 * The institution's ticket size is reference information only; it is never compared with deal
 * amounts, and a currency mismatch is labelled explicitly.
 */
export function LpPipelineSection({
  orgSlug,
  institution,
  deals,
  dealsTruncated = false,
  droppedRowCount = 0,
  loadFailed = false,
}: {
  orgSlug: string;
  institution: LpInstitutionDTO;
  deals: readonly LpDealDTO[];
  /** More deals exist than are listed. */
  dealsTruncated?: boolean;
  /** Deal rows that failed validation and are not listed. */
  droppedRowCount?: number;
  /** The pipeline read failed: only this section degrades, the LP page stays usable. */
  loadFailed?: boolean;
}): React.JSX.Element {
  const hasTicket =
    institution.checkSizeCurrency !== null &&
    (institution.checkSizeMinCents !== null || institution.checkSizeMaxCents !== null);

  if (loadFailed) {
    return (
      <section aria-labelledby="lp-pipeline-heading" className="space-y-3">
        <h2 id="lp-pipeline-heading" className="text-lg font-semibold tracking-tight text-foreground">
          Pipeline
        </h2>
        <DataWarning>
          This institution&apos;s pipeline deals could not be loaded. The rest of this page is
          unaffected. Reload the page to try again.
        </DataWarning>
      </section>
    );
  }

  return (
    <section aria-labelledby="lp-pipeline-heading" className="space-y-3">
      <div className="space-y-1">
        <h2 id="lp-pipeline-heading" className="text-lg font-semibold tracking-tight text-foreground">
          Pipeline
        </h2>
        {hasTicket ? (
          <p className="text-xs text-muted-foreground tabular-nums">
            Ticket size range {formatTicketRange(institution)}. Reference only, not compared.
          </p>
        ) : null}
      </div>

      {dealsTruncated ? (
        <DataWarning>
          Showing the first {deals.length} deals of this institution; more exist and are not
          listed.
        </DataWarning>
      ) : null}
      {droppedRowCount > 0 ? (
        <DataWarning>{droppedRowCount} deal record(s) failed validation and are not shown.</DataWarning>
      ) : null}

      {deals.length === 0 && droppedRowCount > 0 ? null : deals.length === 0 ? (
        <EmptyState
          title="No pipeline deals yet"
          description="This institution is not in any fund pipeline. Add it from the Capital Pipeline to start tracking soft and hard circles."
        >
          <Link
            href={`/app/${orgSlug}/pipeline`}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Open Capital Pipeline
          </Link>
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {deals.map((deal) => {
            const differentCurrency =
              institution.checkSizeCurrency !== null &&
              institution.checkSizeCurrency !== deal.fundCurrency;
            return (
              <li
                key={deal.id}
                className="space-y-3 rounded-lg border border-border bg-card p-4 shadow-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    href={`/app/${orgSlug}/pipeline/deals/${deal.id}`}
                    className="break-words text-sm font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {deal.fundName}
                    <span className="sr-only"> deal details</span>
                  </Link>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {differentCurrency ? (
                      <Badge variant="outline">Different currency, not compared</Badge>
                    ) : null}
                    <StageBadge stage={deal.stage} />
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      Open amount ({deal.fundCurrency})
                    </dt>
                    <dd className="font-medium tabular-nums">
                      {deal.openAmountCents === null
                        ? "None"
                        : safeExactMoney(deal.openAmountCents, deal.fundCurrency)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {deal.ledgerComplete
                        ? `Closed to date (${deal.fundCurrency})`
                        : `Closed, visible rows only (${deal.fundCurrency}, partial)`}
                    </dt>
                    <dd className="font-medium tabular-nums">
                      {deal.ledgerComplete
                        ? safeExactMoney(liveClosedCents(deal), deal.fundCurrency)
                        : `At least ${safeExactMoney(liveClosedCents(deal), deal.fundCurrency)}`}
                    </dd>
                  </div>
                </dl>
                {!deal.ledgerComplete ? (
                  <p className="text-xs text-muted-foreground">
                    Not every close of this deal could be listed here. Open the deal for its
                    ledger.
                  </p>
                ) : null}
                {deal.commitments.length > 0 ? (
                  <ul aria-label={`Commitments in ${deal.fundName}`} className="space-y-1 text-xs">
                    {deal.commitments.map((commitment) => {
                      const voided = commitment.voidedAt !== null;
                      return (
                        <li
                          key={commitment.id}
                          data-ledger-status={voided ? "voided" : "live"}
                          className="flex flex-wrap items-center gap-2 tabular-nums"
                        >
                          <LedgerStatusBadge voided={voided} />
                          <span className={voided ? "text-muted-foreground line-through" : ""}>
                            Close {commitment.closeNumber}:{" "}
                            {safeExactMoney(commitment.amountCents, deal.fundCurrency)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
