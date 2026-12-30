import * as React from "react";
import Link from "next/link";
import { Lock } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatOrgMemberRole } from "@/components/workspace/role-badge";
import { summarizeAuditEntry } from "@/lib/schemas/audit-display";
import { formatInstitutionalUtcDateTime } from "@/lib/schemas/common";
import type {
  AuditLogDTO,
  OrgMemberRole,
} from "@/lib/schemas/organizations";

export interface AuditLogTableProps {
  orgSlug: string;
  logs: AuditLogDTO[];
  canViewAuditLogs: boolean;
  currentRole: OrgMemberRole;
}

function safeFormatUtcTimestamp(isoTimestamp: string): string {
  try {
    return formatInstitutionalUtcDateTime(isoTimestamp);
  } catch {
    return "—";
  }
}

function shortenIdentifier(id: string | null): string {
  if (!id) {
    return "system";
  }
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

export function AuditLogTable({
  orgSlug,
  logs,
  canViewAuditLogs,
  currentRole,
}: AuditLogTableProps): React.JSX.Element {
  if (!canViewAuditLogs) {
    return (
      <Card>
        <CardHeader className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2">
              <Lock aria-hidden="true" className="h-4 w-4 text-primary" />
              <CardTitle as="h2" className="text-base">
                Activity log
              </CardTitle>
            </div>
            <Badge variant="outline">Restricted</Badge>
          </div>
          <CardDescription>
            Only owners, admins and deal leads can see the activity log. Your role is{" "}
            {formatOrgMemberRole(currentRole)}.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="space-y-2 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardDescription>
            Changes made in this workspace. Entries cannot be edited or deleted.
          </CardDescription>
          <Badge variant="secondary" className="tabular-nums">
            {logs.length} {logs.length === 1 ? "Entry" : "Entries"}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {logs.length === 0 ? (
          <div className="flex flex-col items-start justify-between gap-4 p-6 sm:flex-row sm:items-center">
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                No activity recorded yet
              </p>
              <p className="text-xs text-muted-foreground">
                Changes made in this workspace appear here automatically.
              </p>
            </div>
            <Link
              href={`/app/${orgSlug}/settings/members`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Open Members
            </Link>
          </div>
        ) : (
          <Table>
            <caption className="sr-only">
              Activity log for workspace {orgSlug}
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead className="px-6">Event</TableHead>
                <TableHead>Record</TableHead>
                <TableHead>Done by</TableHead>
                <TableHead>Details</TableHead>
                <TableHead className="px-6 text-right">
                  Recorded (UTC)
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs.map((log) => {
                const summary = summarizeAuditEntry(log);
                return (
                  <TableRow key={log.id}>
                    <TableCell className="px-6 align-top">
                      <div className="font-medium text-foreground">
                        {summary.label}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap align-top">
                      <span className="font-medium text-foreground">
                        {log.entityType.replaceAll("_", " ")}
                      </span>
                      {log.entityId ? (
                        <span className="ml-1.5 font-mono text-xs text-muted-foreground tabular-nums">
                          #{shortenIdentifier(log.entityId)}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap align-top font-mono text-xs text-muted-foreground tabular-nums">
                      {shortenIdentifier(log.actorUserId)}
                    </TableCell>
                    <TableCell className="max-w-xs align-top">
                      {summary.changedFields.length > 0 ||
                      summary.contextChips.length > 0 ? (
                        <div className="space-y-1.5">
                          {summary.changedFields.length > 0 ? (
                            <p className="text-xs text-foreground">
                              <span className="font-medium">Changed:</span>{" "}
                              {summary.changedFields.join(", ")}
                            </p>
                          ) : null}
                          {summary.contextChips.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {summary.contextChips.map((chip) => (
                                <span
                                  key={chip.key}
                                  className="inline-flex items-center rounded border border-border bg-secondary/60 px-2 py-0.5 font-mono text-xs text-foreground"
                                >
                                  {chip.key}: {chip.value}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          No extra details
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap px-6 text-right align-top font-mono text-xs text-muted-foreground tabular-nums">
                      {safeFormatUtcTimestamp(log.createdAt)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
