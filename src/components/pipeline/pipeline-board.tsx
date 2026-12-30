import * as React from "react";
import Link from "next/link";

import { DealActionButtons } from "@/components/pipeline/deal-action-buttons";
import { safeCompactMoney } from "@/components/pipeline/format";
import { type DealRow, toDealSnapshot } from "@/components/pipeline/pipeline-rows";
import { StageBadge } from "@/components/pipeline/stage-badge";
import type { SupportedCurrency } from "@/lib/schemas/common";
import type { FundStatus } from "@/lib/schemas/crm";
import type { PipelineCapabilitiesDTO } from "@/lib/schemas/pipeline";
import { groupDealsByStage, STAGE_LABELS, STAGE_ORDER } from "@/lib/schemas/pipeline-ui";

export interface PipelineViewProps {
  orgSlug: string;
  rows: readonly DealRow[];
  currency: SupportedCurrency;
  capabilities: PipelineCapabilitiesDTO;
  isManager: boolean;
  fundStatus: FundStatus;
}

/** One column per stage (closed and declined included), cards link to the deal detail. */
export function PipelineBoard({
  orgSlug,
  rows,
  currency,
  capabilities,
  isManager,
  fundStatus,
}: PipelineViewProps): React.JSX.Element {
  const grouped = groupDealsByStage(rows.map((row) => ({ stage: row.deal.stage, row })));

  return (
    <div
      role="group"
      aria-label="Pipeline board by stage"
      className="relative grid auto-cols-[minmax(15rem,1fr)] grid-flow-col gap-3 overflow-x-auto pb-2"
    >
      {STAGE_ORDER.map((stage) => {
        const items = grouped[stage];
        const headingId = `stage-${stage}-heading`;
        return (
          <section
            key={stage}
            aria-labelledby={headingId}
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-secondary/30 p-2.5"
          >
            <h3
              id={headingId}
              className="flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
            >
              <span>{STAGE_LABELS[stage]}</span>
              {/* The badge is visual only; screen readers hear "Prospect, 3 deals". A bare
                  aria-label on a span is not reliably announced. */}
              <span
                aria-hidden="true"
                className="rounded bg-card px-1.5 py-0.5 text-xs tabular-nums text-foreground"
              >
                {items.length}
              </span>
              <span className="sr-only">
                , {items.length} {items.length === 1 ? "deal" : "deals"}
              </span>
            </h3>
            {items.length === 0 ? (
              <p className="px-1 py-2 text-xs text-muted-foreground">No deals in this stage.</p>
            ) : (
              <ul className="space-y-2">
                {items.map(({ row }) => (
                  <li
                    key={row.deal.id}
                    className="space-y-2.5 rounded-md border border-border bg-card p-3 shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        href={`/app/${orgSlug}/pipeline/deals/${row.deal.id}`}
                        className="min-w-0 break-words text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {row.deal.lpInstitutionName}
                      </Link>
                      <StageBadge stage={row.deal.stage} />
                    </div>
                    <dl className="grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <dt className="text-muted-foreground">Open</dt>
                        <dd className="font-medium tabular-nums">
                          {row.deal.openAmountCents === null
                            ? "None"
                            : safeCompactMoney(row.deal.openAmountCents, currency)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">
                          {row.ledgerComplete ? "Closed" : "Closed, partial"}
                        </dt>
                        <dd className="font-medium tabular-nums">
                          {row.ledgerComplete
                            ? safeCompactMoney(row.closedCents, currency)
                            : `At least ${safeCompactMoney(row.closedCents, currency)}`}
                        </dd>
                      </div>
                    </dl>
                    <DealActionButtons
                      deal={toDealSnapshot(row)}
                      capabilities={capabilities}
                      isManager={isManager}
                      fundStatus={fundStatus}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
