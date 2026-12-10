import * as React from "react";
import { FileText } from "lucide-react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { OpenPdfButton } from "@/components/vdr/open-pdf-button";
import {
  formatVdrBytes,
  safeVdrDate,
  VDR_POPUP_HINT,
  VDR_PORTAL_EMPTY_BODY,
  VDR_PORTAL_EMPTY_TITLE,
  VDR_PORTAL_HEADING,
  VDR_PORTAL_SUBTITLE,
} from "@/components/vdr/vdr-copy";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import { VDR_LINK_TTL_COPY, type LpSharedDocumentDTO } from "@/lib/schemas/vdr";

/**
 * External LP portal. Shows ONLY what `list_lp_shared_vdr_documents` returns (title, fund,
 * version, size, date): no folder names, no internal documents, no controls besides Open PDF.
 * Whether (and to which institution) the account is linked is not readable by the LP, so the
 * copy never assumes a link and the empty state covers both "not linked" and "nothing shared".
 */
export function LpPortalList({
  organizationId,
  documents,
  canOpen,
  isSandbox,
}: {
  organizationId: string;
  documents: readonly LpSharedDocumentDTO[];
  canOpen: boolean;
  isSandbox: boolean;
}): React.JSX.Element {
  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          {VDR_PORTAL_HEADING}
        </h1>
        <p className="text-sm text-muted-foreground">
          {VDR_PORTAL_SUBTITLE}
        </p>
      </header>

      {isSandbox ? (
        <VdrNotice tone="warning" title="Read-only sandbox">
          Shared documents are not available in the sandbox workspace.
        </VdrNotice>
      ) : null}

      {documents.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border bg-card p-8">
          <FileText aria-hidden="true" className="h-6 w-6 text-muted-foreground" />
          <p className="text-sm font-semibold text-foreground">{VDR_PORTAL_EMPTY_TITLE}</p>
          <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">{VDR_PORTAL_EMPTY_BODY}</p>
        </div>
      ) : (
        <section aria-label="Shared documents" className="space-y-3">
          <p className="text-[11px] text-muted-foreground">
            {VDR_LINK_TTL_COPY} {VDR_POPUP_HINT}
          </p>
          <div className="rounded-lg border border-border bg-card shadow-sm">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Document</TableHead>
                  <TableHead>Fund</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead>Size</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {documents.map((doc) => (
                  <TableRow key={doc.documentId}>
                    <TableCell className="max-w-[18rem] break-words font-medium">{doc.title}</TableCell>
                    <TableCell className="text-xs">{doc.fundName}</TableCell>
                    <TableCell className="text-xs tabular-nums">v{doc.versionNumber}</TableCell>
                    <TableCell className="text-xs tabular-nums">{formatVdrBytes(doc.sizeBytes)}</TableCell>
                    <TableCell className="text-xs tabular-nums">{safeVdrDate(doc.finalizedAt)}</TableCell>
                    <TableCell className="text-right">
                      <OpenPdfButton
                        organizationId={organizationId}
                        documentId={doc.documentId}
                        title={doc.title}
                        disabled={!canOpen}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}
