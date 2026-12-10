import * as React from "react";

import { formatPercent, safeExactMoney } from "@/components/pipeline/format";
import type { FundPipelineSummaryDTO } from "@/lib/schemas/pipeline";
import { hardCapHeadroomCents } from "@/lib/schemas/pipeline-ui";

function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: string;
}): React.JSX.Element {
  return (
    <div className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums text-foreground">{value}</dd>
      {note ? <dd className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">{note}</dd> : null}
    </div>
  );
}

/**
 * Fund-level totals in the FUND's currency. Soft, remaining-open hard and closed money are
 * disjoint buckets (see `FundPipelineSummaryDTO`), so the pipeline total is their plain sum.
 */
export function PipelineSummaryCards({
  summary,
}: {
  summary: FundPipelineSummaryDTO;
}): React.JSX.Element {
  const { currency, targetSizeCents: target } = summary;
  const money = (cents: number): string => safeExactMoney(cents, currency);
  const pipelineTotal =
    summary.softTotalCents + summary.hardTotalCents + summary.closedTotalCents;
  const headroom = hardCapHeadroomCents(summary.closedTotalCents, summary.hardCapCents);

  return (
    <section aria-label="Fund pipeline summary" className="space-y-3">
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat
          label="Soft-circled"
          value={money(summary.softTotalCents)}
          note={`${summary.dealCounts.soft_circle} deal${summary.dealCounts.soft_circle === 1 ? "" : "s"}`}
        />
        <Stat
          label="Hard-circled (remaining open)"
          value={money(summary.hardTotalCents)}
          note={`${summary.dealCounts.hard_circle} deal${summary.dealCounts.hard_circle === 1 ? "" : "s"}`}
        />
        <Stat
          label="Closed"
          value={money(summary.closedTotalCents)}
          note={`${formatPercent(summary.closedTotalCents, target)} of target`}
        />
        <Stat
          label="Total pipeline"
          value={formatPercent(pipelineTotal, target)}
          note={`${money(pipelineTotal)} of ${money(target)} target`}
        />
        <Stat
          label="Fund target"
          value={money(target)}
          note={`Amounts in ${currency}`}
        />
        <Stat
          label="Hard-cap headroom"
          value={headroom === null ? "No hard cap" : money(headroom)}
          note={
            summary.hardCapCents === null
              ? undefined
              : `Hard cap ${money(summary.hardCapCents)}`
          }
        />
      </dl>

      {summary.closes.length > 0 ? (
        <div className="rounded-lg border border-border bg-card p-4 shadow-sm">
          <h2 className="text-xs font-medium text-muted-foreground">Closes</h2>
          <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {summary.closes.map((close) => (
              <li
                key={close.closeNumber}
                className="flex items-baseline justify-between gap-3 tabular-nums"
              >
                <span className="text-muted-foreground">
                  Close {close.closeNumber} ({close.commitmentCount}{" "}
                  {close.commitmentCount === 1 ? "commitment" : "commitments"})
                </span>
                <span className="font-medium text-foreground">{money(close.totalCents)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
