import * as React from "react";
import Link from "next/link";
import { FileCheck2, Lock, ShieldAlert } from "lucide-react";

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
import { formatInstitutionalUtcDate } from "@/lib/schemas/common";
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

const AUDIT_ACTION_LABELS: Record<string, string> = {
  "organization.created": "Workspace Provisioned",
  "organization.updated": "Workspace Settings Updated",
  "member.invited": "Member Invitation Recorded",
  "member.invitation_superseded": "Invitation Replaced",
  "member.accepted":"Invitation Consent Accepted",
  "member.role_updated": "Member Role Updated",
  "member.status_updated": "Member Status Updated",
  "member.removed": "Member Access Revoked",
  "member.invitation_revoked": "Invitation Revoked",
  "fund.created": "Fund Created",
  "fund.updated": "Fund Updated",
  "fund.status_changed": "Fund Status Changed",
  "lp_institution.created": "LP Institution Added",
  "lp_institution.updated": "LP Institution Updated",
  "lp_institution.archived": "LP Institution Archived",
  "lp_institution.unarchived": "LP Institution Restored",
  "lp_contact.created": "LP Contact Added",
  "lp_contact.updated": "LP Contact Updated",
  "lp_contact.archived": "LP Contact Archived",
  "lp_contact.unarchived": "LP Contact Restored",
  "lp_contact.deleted": "LP Contact Deleted",
  "sandbox.seeded": "Synthetic Sandbox Seeded",
};

function formatAuditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

function safeFormatUtcTimestamp(isoTimestamp: string): string {
  try {
    return formatInstitutionalUtcDate(isoTimestamp);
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

function summarizeAuditMetadata(
  metadata: Record<string, unknown>,
): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  for (const [key, raw] of Object.entries(metadata)) {
    if (entries.length >= 3) {
      break;
    }
    if (
      typeof raw === "string" ||
      typeof raw === "number" ||
      typeof raw === "boolean"
    ) {
      entries.push({ key, value: String(raw) });
    }
  }
  return entries;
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
              <CardTitle as="h2" className="text-lg">
                Immutable Governance Audit Ledger
              </CardTitle>
            </div>
            <Badge variant="outline">Least-Privilege Enforced</Badge>
          </div>
          <CardDescription>
            Internal governance audit logs are restricted to GP internal team
            roles (<code className="font-mono text-xs">owner</code>,{" "}
            <code className="font-mono text-xs">admin</code>, and{" "}
            <code className="font-mono text-xs">deal_lead</code>).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-start gap-3 rounded-md border border-border bg-secondary/45 p-4 text-xs leading-relaxed text-muted-foreground">
            <ShieldAlert
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0 text-primary"
            />
            <p>
              Your active session holds the{" "}
              <span className="font-semibold text-foreground">
                {formatOrgMemberRole(currentRole)}
              </span>{" "}
              role. PostgreSQL policy{" "}
              <code className="rounded bg-card px-1.5 py-0.5 font-mono text-foreground">
                audit_logs_select_internal_team
              </code>{" "}
              withholds internal team RBAC events from external LP accounts.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="space-y-2 border-b border-border pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2">
              <FileCheck2
                aria-hidden="true"
                className="h-4 w-4 text-primary"
              />
              <CardTitle as="h2" className="text-lg">
                Immutable Governance Audit Ledger
              </CardTitle>
            </div>
            <CardDescription>
              Append-only tenant security and RBAC activity enforced by
              PostgreSQL triggers and{" "}
              <code className="font-mono text-xs">(SELECT auth.uid())</code>{" "}
              isolation.
            </CardDescription>
          </div>
          <Badge variant="secondary" className="tabular-nums">
            {logs.length} {logs.length === 1 ? "Event" : "Events"}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {logs.length === 0 ? (
          <div className="flex flex-col items-start justify-between gap-4 p-6 sm:flex-row sm:items-center">
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                No governance events recorded yet
              </p>
              <p className="text-xs text-muted-foreground">
                Role assignments, workspace invitations, and consent acceptances
                appear here automatically.
              </p>
            </div>
            <Link
              href={`/app/${orgSlug}/settings/members`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Open Member Directory
            </Link>
          </div>
        ) : (
          <Table>
            <caption className="sr-only">
              Immutable governance audit events for workspace {orgSlug}
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead className="px-6">Governance Event</TableHead>
                <TableHead>Entity</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Context</TableHead>
                <TableHead className="px-6 text-right">
                  Recorded (UTC)
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs.map((log) => {
                const summaryEntries = summarizeAuditMetadata(log.metadata);
                return (
                  <TableRow key={log.id}>
                    <TableCell className="px-6 align-top">
                      <div className="font-medium text-foreground">
                        {formatAuditActionLabel(log.action)}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                        {log.action}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap align-top">
                      <span className="font-medium text-foreground">
                        {log.entityType}
                      </span>
                      {log.entityId ? (
                        <span className="ml-1.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                          #{shortenIdentifier(log.entityId)}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap align-top font-mono text-xs text-muted-foreground tabular-nums">
                      {shortenIdentifier(log.actorUserId)}
                    </TableCell>
                    <TableCell className="max-w-xs align-top">
                      {summaryEntries.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {summaryEntries.map((item) => (
                            <span
                              key={item.key}
                              className="inline-flex items-center rounded border border-border bg-secondary/60 px-2 py-0.5 font-mono text-[11px] text-foreground"
                            >
                              {item.key}: {item.value}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          Canonical ledger entry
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
