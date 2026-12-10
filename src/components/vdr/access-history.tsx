import * as React from "react";

import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { safeVdrDateTime } from "@/components/vdr/vdr-copy";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import {
  describeVdrAccessAttempt,
  type VdrAccessAttemptDTO,
  type VdrAccessAttemptTone,
} from "@/lib/schemas/vdr";

const TONE_VARIANT: Record<VdrAccessAttemptTone, "outline" | "pending" | "destructive"> = {
  neutral: "outline",
  warning: "pending",
  danger: "destructive",
};

/**
 * Link-issuance history. Labels come ONLY from `describeVdrAccessAttempt`: a row proves a short
 * link was authorized (and maybe signed), never that the file was looked at or saved.
 */
export function AccessHistory({
  attempts,
  truncated,
  droppedRowCount,
  actorNames,
  institutionNames,
  loadFailed = false,
}: {
  attempts: readonly VdrAccessAttemptDTO[];
  truncated: boolean;
  droppedRowCount: number;
  actorNames: ReadonlyMap<string, string>;
  institutionNames: ReadonlyMap<string, string>;
  loadFailed?: boolean;
}): React.JSX.Element {
  return (
    <section aria-labelledby="vdr-access-heading" className="space-y-3">
      <div className="space-y-1">
        <h2 id="vdr-access-heading" className="text-base font-semibold text-foreground">
          Access link history
        </h2>
        <p className="text-xs text-muted-foreground">
          Each row is a request for a short-lived link. It shows the link was issued, not that the
          file was looked at or saved.
        </p>
      </div>

      {loadFailed ? (
        <VdrNotice tone="warning" title="Access history could not be loaded">
          This does not mean there is none. The rest of this page is unaffected; reload to retry.
        </VdrNotice>
      ) : null}
      {truncated ? (
        <VdrNotice tone="warning">
          Showing the most recent link requests only. Older entries, or entries whose outcome could
          not be matched, are not listed.
        </VdrNotice>
      ) : null}
      {droppedRowCount > 0 ? (
        <VdrNotice tone="warning">
          <span className="tabular-nums">{droppedRowCount}</span> history record(s) could not be
          reported reliably and are not shown.
        </VdrNotice>
      ) : null}

      {!loadFailed && attempts.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-card px-4 py-3 text-xs text-muted-foreground">
          No access links have been requested for this document.
        </p>
      ) : null}

      {attempts.length > 0 ? (
        <div className="rounded-lg border border-border bg-card shadow-sm">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Requested (UTC)</TableHead>
                <TableHead>Requested by</TableHead>
                <TableHead>For</TableHead>
                <TableHead>Outcome</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {attempts.map((attempt) => {
                const description = describeVdrAccessAttempt(attempt);
                return (
                  <TableRow key={attempt.attemptId}>
                    <TableCell className="text-xs tabular-nums">{safeVdrDateTime(attempt.authorizedAt)}</TableCell>
                    <TableCell className="text-xs">
                      {attempt.actorUserId ? (actorNames.get(attempt.actorUserId) ?? "Former member") : "Unknown"}
                    </TableCell>
                    <TableCell className="text-xs">
                      {attempt.lpInstitutionId
                        ? (institutionNames.get(attempt.lpInstitutionId) ?? "LP institution")
                        : "Internal team"}
                    </TableCell>
                    <TableCell className="space-y-1 text-xs">
                      <Badge variant={TONE_VARIANT[description.tone]}>{description.label}</Badge>
                      {description.expiresAt ? (
                        <p className="tabular-nums text-muted-foreground">
                          Link token expires {safeVdrDateTime(description.expiresAt)}
                        </p>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </section>
  );
}
