import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { DraftActionButtons } from "@/components/vdr/draft-actions";
import {
  describeVdrFailureReason,
  formatVdrBytes,
  safeVdrDate,
  VDR_STATUS_LABELS,
} from "@/components/vdr/vdr-copy";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import type { DraftActionPlan } from "@/components/vdr/vdr-rows";
import type { VdrVersionDTO } from "@/lib/schemas/vdr";

export interface VersionRow {
  version: VdrVersionDTO;
  isCurrent: boolean;
  uploaderName: string;
  plan: DraftActionPlan | null;
}

function statusVariant(version: VdrVersionDTO): "verified" | "pending" | "destructive" | "secondary" {
  switch (version.effectiveStatus) {
    case "available":
      return "verified";
    case "pending":
    case "discarding":
      return "pending";
    case "discarded":
      return "secondary";
    default:
      return "destructive";
  }
}

export function VersionList({
  organizationId,
  documentTitle,
  rows,
  truncated,
  droppedRowCount,
}: {
  organizationId: string;
  documentTitle: string;
  rows: readonly VersionRow[];
  truncated: boolean;
  droppedRowCount: number;
}): React.JSX.Element {
  return (
    <section aria-labelledby="vdr-versions-heading" className="space-y-3">
      <h2 id="vdr-versions-heading" className="text-base font-semibold text-foreground">
        Versions <span className="tabular-nums text-muted-foreground">({rows.length})</span>
      </h2>
      {truncated ? (
        <VdrNotice tone="warning">Showing the newest versions only; older versions are not listed.</VdrNotice>
      ) : null}
      {droppedRowCount > 0 ? (
        <VdrNotice tone="warning">
          <span className="tabular-nums">{droppedRowCount}</span> version record(s) failed validation and are not shown.
        </VdrNotice>
      ) : null}
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-card px-4 py-3 text-xs text-muted-foreground">
          No versions are recorded for this document.
        </p>
      ) : (
        <ol className="divide-y divide-border rounded-lg border border-border bg-card">
          {rows.map(({ version, isCurrent, uploaderName, plan }) => (
            <li key={version.id} className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-medium text-foreground tabular-nums">
                    Version {version.versionNumber}
                    <span className="ml-2 break-all font-normal text-muted-foreground">{version.originalFilename}</span>
                  </p>
                  <p className="text-[11px] text-muted-foreground tabular-nums">
                    Uploaded by {uploaderName} · started {safeVdrDate(version.createdAt)}
                    {version.finalizedAt ? ` · finalized ${safeVdrDate(version.finalizedAt)}` : ""} ·{" "}
                    {version.sizeBytes !== null
                      ? formatVdrBytes(version.sizeBytes)
                      : `declared ${formatVdrBytes(version.declaredSizeBytes)}`}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {isCurrent ? <Badge variant="default">Current</Badge> : null}
                  <Badge variant={statusVariant(version)}>{VDR_STATUS_LABELS[version.effectiveStatus]}</Badge>
                </div>
              </div>
              {version.effectiveStatus === "failed" ? (
                <p className="text-xs text-foreground">{describeVdrFailureReason(version.failureReason)}</p>
              ) : null}
              {version.effectiveStatus === "expired" ? (
                <p className="text-xs text-foreground">{describeVdrFailureReason("expired")}</p>
              ) : null}
              {plan?.note ? <p className="text-[11px] text-muted-foreground">{plan.note}</p> : null}
              {plan && plan.actions.length > 0 ? (
                <DraftActionButtons
                  organizationId={organizationId}
                  versionId={version.id}
                  label={`${documentTitle}, version ${version.versionNumber}`}
                  actions={plan.actions}
                />
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
