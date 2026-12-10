import * as React from "react";
import Link from "next/link";

import { DealActionButtons } from "@/components/pipeline/deal-action-buttons";
import { safeExactMoney } from "@/components/pipeline/format";
import type { PipelineViewProps } from "@/components/pipeline/pipeline-board";
import { toDealSnapshot } from "@/components/pipeline/pipeline-rows";
import { StageBadge } from "@/components/pipeline/stage-badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export function PipelineTable({
  orgSlug,
  rows,
  currency,
  capabilities,
  isManager,
  fundStatus,
}: PipelineViewProps): React.JSX.Element {
  const ledgerComplete = rows.every((row) => row.ledgerComplete);
  return (
    <div className="rounded-lg border border-border bg-card shadow-sm">
      <Table>
        <caption className="sr-only">
          Deals in this fund, {rows.length} {rows.length === 1 ? "row" : "rows"}, with open and
          closed amounts in {currency}
        </caption>
        <TableHeader>
          <TableRow>
            <TableHead className="px-5">Institution</TableHead>
            <TableHead>Stage</TableHead>
            <TableHead className="text-right">Open amount</TableHead>
            <TableHead className="text-right">
              {ledgerComplete ? "Closed to date" : "Closed, visible rows (partial)"}
            </TableHead>
            <TableHead className="px-5">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.deal.id}>
              <TableCell className="px-5 align-top">
                <Link
                  href={`/app/${orgSlug}/pipeline/deals/${row.deal.id}`}
                  className="break-words font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {row.deal.lpInstitutionName}
                </Link>
              </TableCell>
              <TableCell className="align-top">
                <StageBadge stage={row.deal.stage} />
              </TableCell>
              <TableCell className="text-right align-top tabular-nums">
                {row.deal.openAmountCents === null
                  ? "None"
                  : safeExactMoney(row.deal.openAmountCents, currency)}
              </TableCell>
              <TableCell className="text-right align-top tabular-nums">
                {row.ledgerComplete
                  ? safeExactMoney(row.closedCents, currency)
                  : `At least ${safeExactMoney(row.closedCents, currency)}`}
              </TableCell>
              <TableCell className="px-5 align-top">
                <DealActionButtons
                  deal={toDealSnapshot(row)}
                  capabilities={capabilities}
                  isManager={isManager}
                  fundStatus={fundStatus}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
