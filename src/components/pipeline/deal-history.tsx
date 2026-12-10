import * as React from "react";

import { EmptyState } from "@/components/crm/notices";
import { safeExactMoney, safeUtcDateTime, shortActorId } from "@/components/pipeline/format";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SupportedCurrency } from "@/lib/schemas/common";
import type { DealEventType, DealStage, DealStageEventDTO } from "@/lib/schemas/pipeline";
import { STAGE_LABELS } from "@/lib/schemas/pipeline-ui";

const EVENT_LABELS: Record<DealEventType, string> = {
  created: "Deal created",
  stage_changed: "Stage changed",
  amount_changed: "Open amount changed",
  close_recorded: "Close recorded",
  commitment_voided: "Commitment voided",
  released: "Open amount released",
};

function stageText(stage: DealStage | null): string {
  return stage === null ? "None" : STAGE_LABELS[stage];
}

function amountText(cents: number | null, currency: SupportedCurrency): string {
  return cents === null ? "None" : safeExactMoney(cents, currency);
}

export function DealHistory({
  events,
  currency,
}: {
  events: readonly DealStageEventDTO[];
  currency: SupportedCurrency;
}): React.JSX.Element {
  if (events.length === 0) {
    return (
      <EmptyState
        title="No history yet"
        description="Stage changes, amount edits, closes and voids are listed here as they happen."
      />
    );
  }

  return (
    <div className="rounded-lg border border-border bg-card shadow-sm">
      <Table>
        <caption className="sr-only">
          Deal history, newest first, amounts in {currency}
        </caption>
        <TableHeader>
          <TableRow>
            <TableHead className="px-5">Event</TableHead>
            <TableHead>Stage</TableHead>
            <TableHead>Open amount</TableHead>
            <TableHead>Actor</TableHead>
            <TableHead className="px-5 text-right">Recorded (UTC)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {events.map((event) => (
            <TableRow key={event.id}>
              <TableCell className="px-5 align-top font-medium">
                {EVENT_LABELS[event.eventType]}
              </TableCell>
              <TableCell className="align-top text-xs">
                {stageText(event.fromStage)}
                <span aria-hidden="true"> → </span>
                <span className="sr-only"> to </span>
                {stageText(event.toStage)}
              </TableCell>
              <TableCell className="align-top text-xs tabular-nums">
                {amountText(event.fromOpenCents, currency)}
                <span aria-hidden="true"> → </span>
                <span className="sr-only"> to </span>
                {amountText(event.toOpenCents, currency)}
              </TableCell>
              <TableCell className="align-top font-mono text-xs tabular-nums text-muted-foreground">
                {shortActorId(event.actorUserId)}
              </TableCell>
              <TableCell className="whitespace-nowrap px-5 text-right align-top font-mono text-xs tabular-nums text-muted-foreground">
                {safeUtcDateTime(event.createdAt)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
