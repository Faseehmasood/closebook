import * as React from "react";
import Link from "next/link";
import { Lock, Share2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DraftActionButtons } from "@/components/vdr/draft-actions";
import { vdrDocumentHref } from "@/components/vdr/lp-portal-redirect";
import { OpenPdfButton } from "@/components/vdr/open-pdf-button";
import {
  describeVdrFailureReason,
  formatVdrBytes,
  safeVdrDate,
  sharedWithLabel,
  VDR_STATUS_LABELS,
} from "@/components/vdr/vdr-copy";
import type { DraftActionPlan, DraftVersionRow, VdrListDocument } from "@/components/vdr/vdr-rows";

export function VisibilityBadge({
  internalOnly,
  activeShareCount,
  countIsLowerBound = false,
}: {
  internalOnly: boolean;
  activeShareCount: number;
  /** The count may be incomplete (the grant count read was truncated). */
  countIsLowerBound?: boolean;
}): React.JSX.Element {
  if (internalOnly) {
    return (
      <Badge variant="secondary">
        <Lock aria-hidden="true" className="h-3 w-3" />
        Internal only
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="tabular-nums">
      <Share2 aria-hidden="true" className="h-3 w-3" />
      {sharedWithLabel(activeShareCount, countIsLowerBound)}
    </Badge>
  );
}

export interface DocumentListProps {
  orgSlug: string;
  organizationId: string;
  documents: readonly VdrListDocument[];
  folderNames: ReadonlyMap<string, string>;
  canOpen: boolean;
  openDisabledReason?: string;
  permissionCountsTruncated: boolean;
}

export function DocumentList({
  orgSlug,
  organizationId,
  documents,
  folderNames,
  canOpen,
  openDisabledReason,
  permissionCountsTruncated,
}: DocumentListProps): React.JSX.Element {
  return (
    <div className="rounded-lg border border-border bg-card shadow-sm">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Document</TableHead>
            <TableHead>Folder</TableHead>
            <TableHead>LP visibility</TableHead>
            <TableHead>Current version</TableHead>
            <TableHead>Finalized</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {documents.map((doc) => {
            const version = doc.currentVersion;
            return (
              <TableRow key={doc.id}>
                <TableCell className="max-w-[18rem]">
                  <Link
                    href={vdrDocumentHref(orgSlug, doc.id)}
                    className="break-words font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {doc.title}
                  </Link>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {doc.folderId ? (folderNames.get(doc.folderId) ?? "Archived folder") : "Top level"}
                </TableCell>
                <TableCell>
                  <VisibilityBadge
                    internalOnly={doc.internalOnly}
                    activeShareCount={doc.activePermissionCount}
                    countIsLowerBound={permissionCountsTruncated}
                  />
                </TableCell>
                <TableCell className="text-xs tabular-nums">
                  {version ? (
                    <>
                      v{version.versionNumber} · {formatVdrBytes(version.sizeBytes)}
                    </>
                  ) : (
                    "Unavailable"
                  )}
                </TableCell>
                <TableCell className="text-xs tabular-nums">
                  {safeVdrDate(version?.finalizedAt ?? null)}
                </TableCell>
                <TableCell className="text-right">
                  <OpenPdfButton
                    organizationId={organizationId}
                    documentId={doc.id}
                    title={doc.title}
                    disabled={!canOpen}
                    disabledReason={canOpen ? undefined : openDisabledReason}
                  />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

export interface DraftRow extends DraftVersionRow {
  plan: DraftActionPlan;
}

export function DraftList({
  orgSlug,
  organizationId,
  drafts,
  folderNames,
}: {
  orgSlug: string;
  organizationId: string;
  drafts: readonly DraftRow[];
  folderNames: ReadonlyMap<string, string>;
}): React.JSX.Element {
  return (
    <ul className="divide-y divide-border rounded-lg border border-amber-200 bg-card">
      {drafts.map(({ version, document, isReplacement, plan }) => {
        const title = document?.title ?? "Document not in the loaded list";
        const folder = document
          ? document.folderId
            ? (folderNames.get(document.folderId) ?? "Archived folder")
            : "Top level"
          : null;
        return (
          <li key={version.id} className="space-y-2 px-4 py-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <Link
                  href={vdrDocumentHref(orgSlug, version.documentId)}
                  className="break-words text-sm font-medium text-primary underline-offset-4 hover:underline"
                >
                  {title}
                </Link>
                <p className="text-[11px] text-muted-foreground tabular-nums">
                  {isReplacement ? `Replacement, version ${version.versionNumber}` : "New document"}
                  {folder ? ` · ${folder}` : ""} · {version.originalFilename} · declared{" "}
                  {formatVdrBytes(version.declaredSizeBytes)} · started {safeVdrDate(version.createdAt)}
                </p>
              </div>
              <Badge variant={version.effectiveStatus === "pending" ? "pending" : "destructive"}>
                {VDR_STATUS_LABELS[version.effectiveStatus]}
              </Badge>
            </div>
            {version.effectiveStatus === "failed" || version.effectiveStatus === "expired" ? (
              <p className="text-xs text-foreground">
                {version.effectiveStatus === "expired"
                  ? describeVdrFailureReason("expired")
                  : describeVdrFailureReason(version.failureReason)}
              </p>
            ) : null}
            {isReplacement ? (
              <p className="text-[11px] text-muted-foreground">
                The document&apos;s current version is unchanged until this upload is confirmed.
              </p>
            ) : null}
            {plan.note ? <p className="text-[11px] text-muted-foreground">{plan.note}</p> : null}
            <DraftActionButtons
              organizationId={organizationId}
              versionId={version.id}
              label={`${title}, version ${version.versionNumber}`}
              actions={plan.actions}
            />
          </li>
        );
      })}
    </ul>
  );
}
