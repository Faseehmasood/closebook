import * as React from "react";

import { safeUtcDateTime } from "@/components/pipeline/format";
import { SYNC_EVENT_TYPE_LABELS, SYNC_OUTCOME_LABELS } from "@/components/sync/sync-view";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { WebhookEventDTO } from "@/lib/schemas/communications";

export function DeliveriesTable({
  events,
}: {
  events: readonly WebhookEventDTO[];
}): React.JSX.Element {
  return (
    <div className="rounded-lg border border-border bg-card shadow-sm">
      <Table aria-label="Recent webhook deliveries">
        <TableHeader>
          <TableRow>
            <TableHead>Received</TableHead>
            <TableHead>Item</TableHead>
            <TableHead>Event</TableHead>
            <TableHead>Outcome</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {events.map((event, index) => (
            <TableRow key={`${event.receivedAt}-${index}`}>
              <TableCell className="tabular-nums">{safeUtcDateTime(event.receivedAt)}</TableCell>
              <TableCell>{event.communicationKind === "email" ? "Email" : "Meeting"}</TableCell>
              <TableCell>{SYNC_EVENT_TYPE_LABELS[event.eventType]}</TableCell>
              <TableCell>{SYNC_OUTCOME_LABELS[event.outcome]}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
