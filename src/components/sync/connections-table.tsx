import * as React from "react";
import Link from "next/link";

import { safeUtcDateTime } from "@/components/pipeline/format";
import { ConnectionRowActions } from "@/components/sync/sync-actions-host";
import { syncSettingsHref } from "@/components/sync/sync-view";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SyncConnectionDTO } from "@/lib/schemas/communications";

export function ConnectionsTable({
  orgSlug,
  connections,
  selectedId,
  writesDisabled,
}: {
  orgSlug: string;
  connections: readonly SyncConnectionDTO[];
  selectedId: string | null;
  writesDisabled: boolean;
}): React.JSX.Element {
  return (
    <div className="rounded-lg border border-border bg-card shadow-sm">
      <Table aria-label="Sync connections">
        <TableHeader>
          <TableRow>
            <TableHead>Label</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Key version</TableHead>
            <TableHead>Previous key valid until</TableHead>
            <TableHead>Last delivery</TableHead>
            <TableHead>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {connections.map((connection) => (
            <TableRow key={connection.id}>
              <TableCell>
                <span className="block break-words font-medium">{connection.label}</span>
                <span className="block font-mono text-[11px] text-muted-foreground">
                  ID {connection.id}
                </span>
                <Link
                  href={syncSettingsHref(orgSlug, connection.id)}
                  scroll={false}
                  aria-current={connection.id === selectedId ? "true" : undefined}
                  className="text-xs text-primary underline underline-offset-4"
                >
                  Show deliveries<span className="sr-only"> for {connection.label}</span>
                </Link>
              </TableCell>
              <TableCell>
                {connection.status === "active" ? (
                  <Badge variant="verified">Active</Badge>
                ) : (
                  <Badge variant="secondary">Disabled</Badge>
                )}
              </TableCell>
              <TableCell className="tabular-nums">{connection.currentKeyVersion}</TableCell>
              <TableCell className="tabular-nums">
                {connection.previousKeyExpiresAt === null
                  ? "None"
                  : safeUtcDateTime(connection.previousKeyExpiresAt)}
              </TableCell>
              <TableCell className="tabular-nums">
                {connection.lastEventReceivedAt === null
                  ? "No deliveries yet"
                  : safeUtcDateTime(connection.lastEventReceivedAt)}
              </TableCell>
              <TableCell>
                {connection.status === "active" ? (
                  <ConnectionRowActions
                    disabled={writesDisabled}
                    target={{
                      id: connection.id,
                      label: connection.label,
                      keyVersion: connection.currentKeyVersion,
                    }}
                  />
                ) : (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {connection.disabledAt
                      ? `Disabled ${safeUtcDateTime(connection.disabledAt)}`
                      : "Permanently disabled"}
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
