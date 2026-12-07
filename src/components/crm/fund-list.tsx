import * as React from "react";

import { OpenPanelButton } from "@/components/crm/create-panel";
import { FundControls } from "@/components/crm/fund-controls";
import {
  CREATE_PANEL_IDS,
  FUND_STATUS_LABELS,
  safeUtcDate,
  STRATEGY_LABELS,
} from "@/components/crm/labels";
import { DataWarning, EmptyState } from "@/components/crm/notices";
import { CrmPagination } from "@/components/crm/pagination";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { formatExactCurrencyFromCents } from "@/lib/schemas/common";
import type { FundDTO, FundStatus, Paginated } from "@/lib/schemas/crm";

const STATUS_VARIANTS: Record<
  FundStatus,
  NonNullable<BadgeProps["variant"]>
> = {
  planning: "secondary",
  raising: "verified",
  closed: "default",
  archived: "outline",
};

export interface FundListProps {
  orgSlug: string;
  result: Paginated<FundDTO>;
  canManageFunds: boolean;
}

export function FundList({
  orgSlug,
  result,
  canManageFunds,
}: FundListProps): React.JSX.Element {
  if (result.totalCount === 0) {
    return (
      <EmptyState
        title="No funds yet"
        description={
          canManageFunds
            ? "Create the first fund to record its strategy, target size and hard cap."
            : "No funds have been recorded. A GP Owner or Admin of a live workspace can create one."
        }
      >
        {canManageFunds ? (
          <OpenPanelButton
            toggleId={CREATE_PANEL_IDS.fund}
            label="Create your first fund"
          />
        ) : null}
      </EmptyState>
    );
  }

  return (
    <div className="space-y-4">
      {result.droppedRowCount > 0 ? (
        <DataWarning>
          {result.droppedRowCount} record(s) on this page failed validation and
          are not shown.
        </DataWarning>
      ) : null}

      <ul className="space-y-3">
        {result.items.map((fund) => (
          <li
            key={fund.id}
            className="space-y-4 rounded-lg border border-border bg-card p-5 shadow-sm"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <h2 className="break-words text-base font-semibold text-foreground">
                  {fund.name}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {STRATEGY_LABELS[fund.strategy]}
                </p>
              </div>
              <Badge variant={STATUS_VARIANTS[fund.status]}>
                {FUND_STATUS_LABELS[fund.status]}
              </Badge>
            </div>

            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted-foreground">Target size</dt>
                <dd className="font-medium tabular-nums">
                  {formatExactCurrencyFromCents(
                    fund.targetSizeCents,
                    fund.currency,
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Hard cap</dt>
                <dd className="font-medium tabular-nums">
                  {fund.hardCapCents === null
                    ? "Not set"
                    : formatExactCurrencyFromCents(
                        fund.hardCapCents,
                        fund.currency,
                      )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Vintage</dt>
                <dd className="font-medium tabular-nums">
                  {fund.vintageYear ?? "Not set"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Last updated</dt>
                <dd className="font-medium tabular-nums">
                  {safeUtcDate(fund.updatedAt)}
                </dd>
              </div>
            </dl>

            {canManageFunds ? <FundControls fund={fund} /> : null}
          </li>
        ))}
      </ul>

      <CrmPagination
        label="Funds pagination"
        page={result.page}
        totalPages={result.totalPages}
        totalCount={result.totalCount}
        hrefForPage={(page) =>
          page > 1
            ? `/app/${orgSlug}/funds?page=${page}`
            : `/app/${orgSlug}/funds`
        }
      />
    </div>
  );
}
