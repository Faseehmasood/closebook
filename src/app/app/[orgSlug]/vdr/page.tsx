import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { DataWarning, EmptyState, SandboxReadOnlyBanner } from "@/components/crm/notices";
import { buttonVariants } from "@/components/ui/button";
import { DocumentList, type DraftRow, DraftList } from "@/components/vdr/document-list";
import { FolderPanel, type FolderRowData } from "@/components/vdr/folder-panel";
import { LpPortalList } from "@/components/vdr/lp-portal-list";
import { UploadDocumentButton } from "@/components/vdr/upload-dialog";
import { VDR_POPUP_HINT } from "@/components/vdr/vdr-copy";
import { resolveVdrFund, VdrFundPicker } from "@/components/vdr/vdr-fund-picker";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import {
  buildDraftVersionRows,
  isOpenDocument,
  partitionVdrDocuments,
  planDraftActions,
} from "@/components/vdr/vdr-rows";
import { VdrContentSkeleton } from "@/components/vdr/vdr-skeletons";
import type { RawSearchParams } from "@/lib/schemas/crm";
import type { OrgMemberRole } from "@/lib/schemas/organizations";
import { deriveVdrCapabilities, VDR_LINK_TTL_COPY } from "@/lib/schemas/vdr";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";
import { listPipelineFunds, type PipelineFundOptionDTO } from "@/lib/services/pipeline";
import {
  listLpSharedVdrDocuments,
  listVdrDocuments,
  listVdrDraftVersions,
  listVdrFolders,
} from "@/lib/services/vdr";

export const metadata: Metadata = {
  title: "Data Room",
  description: "Fund documents, folders, LP sharing and access link history.",
};

async function VdrFundContent({
  orgSlug,
  organizationId,
  userId,
  role,
  isSandbox,
  fund,
}: {
  orgSlug: string;
  organizationId: string;
  userId: string;
  role: OrgMemberRole;
  isSandbox: boolean;
  fund: PipelineFundOptionDTO;
}): Promise<React.JSX.Element> {
  const capabilities = deriveVdrCapabilities(role, isSandbox);
  const isManager = role === "owner" || role === "admin";
  const fundWritable = fund.status !== "archived";

  const [folders, documents, draftVersions] = await Promise.all([
    listVdrFolders(organizationId, fund.id),
    listVdrDocuments(organizationId, fund.id),
    listVdrDraftVersions(organizationId, fund.id),
  ]);

  const activeFolders = folders.items.filter((folder) => folder.archivedAt === null);
  const folderNames = new Map(activeFolders.map((folder) => [folder.id, folder.name]));
  const itemCounts = new Map<string, number>();
  for (const doc of documents.items) {
    if (doc.folderId && isOpenDocument(doc)) {
      itemCounts.set(doc.folderId, (itemCounts.get(doc.folderId) ?? 0) + 1);
    }
  }
  const folderRows: FolderRowData[] = activeFolders.map((folder) => ({
    id: folder.id,
    name: folder.name,
    rowVersion: folder.rowVersion,
    itemCount: itemCounts.get(folder.id) ?? 0,
  }));

  const partition = partitionVdrDocuments(documents.items);
  const viewer = {
    userId,
    canDiscardAnyVersion: capabilities.canDiscardAnyVersion,
    canDiscardOwnVersion: capabilities.canDiscardOwnVersion,
  };
  const draftRows: DraftRow[] = buildDraftVersionRows(draftVersions.items, documents.items, {
    userId,
    canSeeAllDrafts: isManager,
  }).map((row) => ({
    ...row,
    plan: fundWritable
      ? planDraftActions(row.version, viewer)
      : { actions: [], note: "This fund is archived and read-only." },
  }));

  const canUpload = capabilities.canUploadDocument && fundWritable;
  const uploadProps = {
    mode: "new",
    organizationId,
    fundId: fund.id,
    fundName: fund.name,
    folders: activeFolders.map((folder) => ({ id: folder.id, name: folder.name })),
    canChooseVisibility: capabilities.canChooseVisibility,
  } as const;
  const openDisabledReason = capabilities.isReadOnlySandbox
    ? "Opening documents is disabled in the read-only sandbox."
    : undefined;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[18rem_1fr]">
      <FolderPanel
        organizationId={organizationId}
        fundId={fund.id}
        folders={folderRows}
        canManage={capabilities.canManageFolders && fundWritable}
      />

      <div className="min-w-0 space-y-6">
        {!fundWritable ? (
          <VdrNotice tone="info">
            This fund is archived, so its data room is read-only: no uploads, folder or sharing changes.
          </VdrNotice>
        ) : null}
        {documents.truncated ? (
          <DataWarning>
            Showing the newest {documents.items.length} documents of this fund. Older documents are not listed.
          </DataWarning>
        ) : null}
        {documents.droppedRowCount + folders.droppedRowCount > 0 ? (
          <DataWarning>
            {documents.droppedRowCount + folders.droppedRowCount} record(s) failed validation and are not shown.
          </DataWarning>
        ) : null}

        <section aria-labelledby="vdr-documents-heading" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="vdr-documents-heading" className="text-base font-semibold text-foreground">
              Documents <span className="tabular-nums text-muted-foreground">({partition.available.length})</span>
            </h2>
            {canUpload && partition.available.length > 0 ? <UploadDocumentButton {...uploadProps} /> : null}
          </div>

          {partition.available.length === 0 ? (
            <EmptyState
              title={`No documents in ${fund.name} yet`}
              description={
                canUpload
                  ? "Upload a PDF to start this fund's data room. New documents are internal only until an Owner or Admin shares them."
                  : "No documents have been published for this fund."
              }
            >
              {canUpload ? <UploadDocumentButton {...uploadProps} label="Upload the first PDF" /> : null}
            </EmptyState>
          ) : (
            <>
              <p className="text-[11px] text-muted-foreground">
                {VDR_LINK_TTL_COPY} {VDR_POPUP_HINT}
              </p>
              <DocumentList
                orgSlug={orgSlug}
                organizationId={organizationId}
                documents={partition.available}
                folderNames={folderNames}
                canOpen={capabilities.canOpenDocuments}
                openDisabledReason={openDisabledReason}
                permissionCountsTruncated={documents.permissionCountsTruncated}
              />
              {documents.permissionCountsTruncated ? (
                <DataWarning>
                  LP grant counts could not all be loaded, so the share counts above are minimums. Open
                  a document to see its exact LP access.
                </DataWarning>
              ) : null}
            </>
          )}
          {partition.archivedCount > 0 ? (
            <p className="text-[11px] text-muted-foreground tabular-nums">
              {partition.archivedCount} archived {partition.archivedCount === 1 ? "document is" : "documents are"} not listed.
            </p>
          ) : null}
        </section>

        {draftRows.length > 0 || draftVersions.truncated || draftVersions.droppedRowCount > 0 ? (
          <section aria-labelledby="vdr-drafts-heading" className="space-y-3">
            <div className="space-y-1">
              <h2 id="vdr-drafts-heading" className="text-base font-semibold text-foreground">
                {isManager ? "Unfinished uploads" : "Your unfinished uploads"}{" "}
                <span className="tabular-nums text-muted-foreground">({draftRows.length})</span>
              </h2>
              <p className="text-xs text-muted-foreground">
                Unfinished uploads are never visible to LPs and cannot be shared. A failed
                replacement leaves the document&apos;s current version in place.
              </p>
            </div>
            {draftVersions.truncated ? (
              <DataWarning>
                Showing the newest {draftVersions.items.length} unfinished uploads. Older ones are
                not listed here; open a document to see all of its versions.
              </DataWarning>
            ) : null}
            {draftVersions.droppedRowCount > 0 ? (
              <DataWarning>
                {draftVersions.droppedRowCount} unfinished upload record(s) failed validation and
                are not shown.
              </DataWarning>
            ) : null}
            {draftRows.length > 0 ? (
              <DraftList
                orgSlug={orgSlug}
                organizationId={organizationId}
                drafts={draftRows}
                folderNames={folderNames}
              />
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}

export default async function VdrPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<RawSearchParams>;
}): Promise<React.JSX.Element> {
  const [{ orgSlug }, rawSearchParams] = await Promise.all([params, searchParams]);
  const context = await getWorkspaceContextBySlug(orgSlug);
  if (!context) {
    notFound();
  }

  const { organization, currentMembership } = context;
  const capabilities = deriveVdrCapabilities(currentMembership.role, organization.isSandbox);

  if (currentMembership.role === "external_lp") {
    const shared = capabilities.canViewLpSharedList
      ? await listLpSharedVdrDocuments(organization.id)
      : [];
    return (
      <LpPortalList
        organizationId={organization.id}
        documents={shared}
        canOpen={capabilities.canOpenDocuments}
        isSandbox={organization.isSandbox}
      />
    );
  }

  if (!capabilities.canViewInternalVdr) {
    notFound();
  }

  const funds = await listPipelineFunds(organization.id);
  const fund = resolveVdrFund(rawSearchParams, funds);

  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">Data Room</h1>
        <p className="text-sm text-muted-foreground">
          Private fund documents for {organization.name}. Files are stored privately and opened only
          through short-lived links.
        </p>
      </header>

      {capabilities.isReadOnlySandbox ? <SandboxReadOnlyBanner /> : null}

      {!fund ? (
        <EmptyState
          title="No funds yet"
          description="The data room is organised by fund. Create a fund first, then upload its documents."
        >
          <Link
            href={`/app/${organization.slug}/funds`}
            className={buttonVariants({ variant: "default", size: "sm" })}
          >
            Go to Funds
          </Link>
        </EmptyState>
      ) : (
        <>
          <VdrFundPicker orgSlug={organization.slug} funds={funds} selectedFundId={fund.id} />
          <React.Suspense key={`${organization.id}:${fund.id}`} fallback={<VdrContentSkeleton />}>
            <VdrFundContent
              orgSlug={organization.slug}
              organizationId={organization.id}
              userId={currentMembership.userId}
              role={currentMembership.role}
              isSandbox={organization.isSandbox}
              fund={fund}
            />
          </React.Suspense>
        </>
      )}
    </div>
  );
}
