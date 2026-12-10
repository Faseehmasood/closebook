import * as React from "react";

import { VoidCommitmentButton } from "@/components/pipeline/deal-action-buttons";
import { safeExactMoney, safeUtcDate, safeUtcDateTime } from "@/components/pipeline/format";
import { LedgerStatusBadge } from "@/components/pipeline/stage-badge";
import { EmptyState } from "@/components/crm/notices";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SupportedCurrency } from "@/lib/schemas/common";
import type { DealCommitmentDTO } from "@/lib/schemas/pipeline";

/**
 * Closed-money ledger of one deal. Voided rows are history, not closed money: they carry a
 * "Voided" badge, strikethrough and visually hidden text, so state never relies on colour.
 */
export function DealLedger({
  commitments,
  currency,
  lpName,
  canVoid,
}: {
  commitments: readonly DealCommitmentDTO[];
  currency: SupportedCurrency;
  lpName: string;
  canVoid: boolean;
}): React.JSX.Element {
  if (commitments.length === 0) {
    return (
      <EmptyState
        title="No closes recorded"
        description="Closes appear here once a GP Owner or Admin records them against a hard-circle deal."
      />
    );
  }

  return (
    <div className="rounded-lg border border-border bg-card shadow-sm">
      <Table>
        <caption className="sr-only">
          Commitment ledger for {lpName}, live and voided closes in {currency}
        </caption>
        <TableHeader>
          <TableRow>
            <TableHead className="px-5">Close</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            <TableHead>Closed on</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Void details</TableHead>
            {canVoid ? <TableHead className="px-5">Actions</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {commitments.map((commitment) => {
            const voided = commitment.voidedAt !== null;
            const struck = voided ? "line-through text-muted-foreground" : "";
            return (
              <TableRow
                key={commitment.id}
                data-ledger-status={voided ? "voided" : "live"}
                className={voided ? "bg-secondary/30" : undefined}
              >
                <TableCell className={`px-5 align-top tabular-nums ${struck}`}>
                  {commitment.closeNumber}
                </TableCell>
                <TableCell className={`text-right align-top tabular-nums ${struck}`}>
                  {safeExactMoney(commitment.amountCents, currency)}
                  {voided ? <span className="sr-only"> (voided, not counted)</span> : null}
                </TableCell>
                <TableCell className={`align-top tabular-nums ${struck}`}>
                  {safeUtcDate(commitment.closedOn)}
                </TableCell>
                <TableCell className="align-top">
                  <LedgerStatusBadge voided={voided} />
                </TableCell>
                <TableCell className="max-w-xs align-top text-xs text-muted-foreground">
                  {voided && commitment.voidedAt !== null ? (
                    <>
                      <span className="block break-words text-foreground">
                        {commitment.voidReason ?? "No reason recorded"}
                      </span>
                      <span className="block tabular-nums">
                        Voided {safeUtcDateTime(commitment.voidedAt)}
                      </span>
                    </>
                  ) : (
                    <span aria-hidden="true">-</span>
                  )}
                </TableCell>
                {canVoid ? (
                  <TableCell className="px-5 align-top">
                    {voided ? null : (
                      <VoidCommitmentButton
                        commitment={{
                          id: commitment.id,
                          lpName,
                          closeNumber: commitment.closeNumber,
                          amountCents: commitment.amountCents,
                        }}
                      />
                    )}
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
