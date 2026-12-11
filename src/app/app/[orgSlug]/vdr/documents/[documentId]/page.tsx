import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { FUND_STATUS_LABELS } from "@/components/crm/labels";
import { SandboxReadOnlyBanner } from "@/components/crm/notices";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { AccessHistory } from "@/components/vdr/access-history";
import {
  ArchiveDocumentControl,
  InternalOnlyToggle,
  SharingControls,
} from "@/components/vdr/document-controls";
import { VisibilityBadge } from "@/components/vdr/document-list";
import { externalLpRedirectTarget, vdrHref } from "@/components/vdr/lp-portal-redirect";
import { OpenPdfButton } from "@/components/vdr/open-pdf-button";
import { ReplaceVersionButton } from "@/components/vdr/upload-dialog";
import { type VersionRow, VersionList } from "@/components/vdr/version-list";
import {
  formatVdrBytes,
  safeVdrDate,
  VDR_POPUP_HINT,
  VDR_REPLACEMENT_NOTE,
} from "@/components/vdr/vdr-copy";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import { memberLabel, planDraftActions, shareBlockedReason } from "@/components/vdr/vdr-rows";
import { VdrSectionSkeleton } from "@/components/vdr/vdr-skeletons";
import { deriveVdrCapabilities, VDR_LINK_TTL_COPY } from "@/lib/schemas/vdr";
import { getWorkspaceContextBySlug, listOrganizationMembers } from "@/lib/services/organizations";
import { getPipelineFund, listPipelineLpOptions } from "@/lib/services/pipeline";
import {
  getVdrDocumentDetail,
  listVdrAccessAttempts,
  listVdrFolders,
  type VdrAccessAttemptsResult,
} from "@/lib/services/vdr";

export const metadata: Metadata = {
  title: "Data Room Document",
  description: "Document versions, LP sharing and access link history.",
};

const REVOKE_REASON_LABELS: Record<string, string> = {
  manual: "Revoked manually",
  made_internal: "Revoked when made internal only",
  document_archived: "Revoked when the document was archived",
  institution_archived: "Revoked when the institution was archived",
  fund_archived: "Revoked when the fund was archived",
};

async function AccessHistorySection({
  organizationId,
  documentId,
  actorNames,
  institutionNames,
}: {
  organizationId: string;
  documentId: string;
  actorNames: ReadonlyMap<string, string>;
  institutionNames: ReadonlyMap<string, string>;
}): Promise<React.JSX.Element> {
  let result: VdrAccessAttemptsResult;
  try {
    result = await listVdrAccessAttempts(organizationId, documentId);
  } catch {
    return (
      <AccessHistory
        attempts={[]}
        truncated={false}
        droppedRowCount={0}
        actorNames={actorNames}
        institutionNames={institutionNames}
        loadFailed
      />
    );
  }
  return (
    <AccessHistory
      attempts={result.attempts}
      truncated={result.truncated}
      droppedRowCount={result.droppedRowCount}
      actorNames={actorNames}
      institutionNames={institutionNames}
    />
  );
}

export default async function VdrDocumentPage({
  params,
}: {
  params: Promise<{ orgSlug: string; documentId: string }>;
}): Promise<React.JSX.Element> {
  const { orgSlug, documentId } = await params;
  const context = await getWorkspaceContextBySlug(orgSlug);
  if (!context) {
    notFound();
  }
  const { organization, currentMembership } = context;
  const lpTarget = externalLpRedirectTarget(currentMembership.role, organization.slug);
  if (lpTarget) {
    redirect(lpTarget);
  }

  const capabilities = deriveVdrCapabilities(currentMembership.role, organization.isSandbox);
  if (!capabilities.canViewInternalVdr) {
    notFound();
  }

  const detail = await getVdrDocumentDetail(organization.id, documentId);
  if (!detail || detail.document.discardedAt !== null) {
    notFound();
  }
  const { document, versions, permissions } = detail;

  const [fund, folders, members, lpOptions] = await Promise.all([
    getPipelineFund(organization.id, document.fundId),
    listVdrFolders(organization.id, document.fundId),
    listOrganizationMembers(organization.id),
    capabilities.canShareDocument ? listPipelineLpOptions(organization.id) : Promise.resolve([]),
  ]);
  if (!fund) {
    notFound();
  }

  const isArchived = document.archivedAt !== null;
  const writable = !isArchived && fund.status !== "archived";
  const currentVersion =
    versions.items.find((version) => version.id === document.currentVersionId) ?? null;
  const hasAvailableVersion = currentVersion?.status === "available";
  const folderName = document.folderId
    ? (folders.items.find((folder) => folder.id === document.folderId)?.name ?? "Folder unavailable")
    : "Top level";

  const actorNames = new Map(members.map((member) => [member.userId, memberLabel(member)]));
  const activeGrants = permissions.items.filter((permission) => permission.revokedAt === null);
  const revokedGrants = permissions.items.filter((permission) => permission.revokedAt !== null);
  const grantedIds = new Set(activeGrants.map((grant) => grant.lpInstitutionId));
  const eligibleLps = lpOptions.filter((option) => !grantedIds.has(option.id));
  const institutionNames = new Map<string, string>();
  for (const option of lpOptions) institutionNames.set(option.id, option.name);
  for (const permission of permissions.items) {
    if (permission.lpInstitutionName) institutionNames.set(permission.lpInstitutionId, permission.lpInstitutionName);
  }

  const viewer = {
    userId: currentMembership.userId,
    canDiscardAnyVersion: capabilities.canDiscardAnyVersion,
    canDiscardOwnVersion: capabilities.canDiscardOwnVersion,
  };
  const versionRows: VersionRow[] = versions.items.map((version) => {
    const isCurrent = version.id === document.currentVersionId;
    return {
      version,
      isCurrent,
      uploaderName: actorNames.get(version.uploadedBy) ?? "Former member",
      plan: !isCurrent && writable ? planDraftActions(version, viewer) : null,
    };
  });

  const isManagerView =
    capabilities.canSetInternalOnly || capabilities.canReplaceDocument || capabilities.canArchiveDocument;

  return (
    <div className="space-y-8">
      <Link
        href={vdrHref(organization.slug, document.fundId)}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <ArrowLeft aria-hidden="true" />
        <span>Data Room</span>
      </Link>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <VisibilityBadge internalOnly={document.internalOnly} activeShareCount={activeGrants.length} />
          {isArchived ? (
            <Badge variant="pending" className="tabular-nums">
              Archived {safeVdrDate(document.archivedAt)}
            </Badge>
          ) : null}
          {document.currentVersionId === null ? <Badge variant="pending">Draft: no available version</Badge> : null}
        </div>
        <h1 className="break-words text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          {document.title}
        </h1>
      </header>

      {capabilities.isReadOnlySandbox ? <SandboxReadOnlyBanner /> : null}
      {!writable && !capabilities.isReadOnlySandbox ? (
        <VdrNotice tone="info">
          {isArchived
            ? "This document is archived and read-only."
            : "This document's fund is archived, so the document is read-only."}
        </VdrNotice>
      ) : null}

      <dl className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-card p-5 text-sm shadow-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">Fund</dt>
          <dd className="font-medium">
            {fund.name} <span className="text-xs text-muted-foreground">({FUND_STATUS_LABELS[fund.status]})</span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Folder</dt>
          <dd className="font-medium">{folderName}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Current version</dt>
          <dd className="font-medium tabular-nums">
            {currentVersion
              ? `v${currentVersion.versionNumber} · ${formatVdrBytes(currentVersion.sizeBytes)}`
              : "None yet"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Finalized</dt>
          <dd className="font-medium tabular-nums">{safeVdrDate(currentVersion?.finalizedAt ?? null)}</dd>
        </div>
      </dl>

      {hasAvailableVersion && !isArchived ? (
        <div className="space-y-2">
          <OpenPdfButton
            organizationId={organization.id}
            documentId={document.id}
            title={document.title}
            disabled={!capabilities.canOpenDocuments}
            disabledReason={
              capabilities.canOpenDocuments ? undefined : "Opening documents is disabled in the read-only sandbox."
            }
          />
          <p className="max-w-3xl text-[11px] text-muted-foreground">
            {VDR_LINK_TTL_COPY} {VDR_POPUP_HINT}
          </p>
        </div>
      ) : null}

      {isManagerView && writable ? (
        <section aria-labelledby="vdr-manage-heading" className="space-y-4 rounded-lg border border-border bg-card p-5 shadow-sm">
          <h2 id="vdr-manage-heading" className="text-base font-semibold text-foreground">
            Manage document
          </h2>
          {capabilities.canSetInternalOnly ? (
            <InternalOnlyToggle
              organizationId={organization.id}
              documentId={document.id}
              internalOnly={document.internalOnly}
              rowVersion={document.rowVersion}
              activeGrantCount={activeGrants.length}
            />
          ) : null}
          {capabilities.canReplaceDocument && hasAvailableVersion ? (
            <div className="space-y-1.5 border-t border-border pt-4">
              <ReplaceVersionButton
                mode="replace"
                organizationId={organization.id}
                documentId={document.id}
                documentTitle={document.title}
                expectedRowVersion={document.rowVersion}
              />
              <p className="text-[11px] text-muted-foreground">{VDR_REPLACEMENT_NOTE}</p>
            </div>
          ) : null}
          {capabilities.canArchiveDocument ? (
            <div className="border-t border-border pt-4">
              <ArchiveDocumentControl organizationId={organization.id} documentId={document.id} title={document.title} />
            </div>
          ) : null}
        </section>
      ) : null}
      {!isManagerView && !capabilities.isReadOnlySandbox ? (
        <p className="text-xs text-muted-foreground">
          Sharing, replacing and archiving are managed by an Owner or Admin.
        </p>
      ) : null}

      <section aria-labelledby="vdr-sharing-heading" className="space-y-3">
        <h2 id="vdr-sharing-heading" className="text-base font-semibold text-foreground">
          LP access <span className="tabular-nums text-muted-foreground">({activeGrants.length} active)</span>
        </h2>
        {permissions.truncated ? <VdrNotice tone="warning">Showing the newest grants only.</VdrNotice> : null}
        {permissions.droppedRowCount > 0 ? (
          <VdrNotice tone="warning">
            <span className="tabular-nums">{permissions.droppedRowCount}</span> grant record(s) failed validation and are not shown.
          </VdrNotice>
        ) : null}
        <SharingControls
          organizationId={organization.id}
          documentId={document.id}
          activeGrants={activeGrants.map((grant) => ({
            id: grant.id,
            lpInstitutionName: grant.lpInstitutionName ?? "LP institution",
            grantedAt: grant.grantedAt,
          }))}
          lpOptions={eligibleLps}
          canShare={capabilities.canShareDocument && writable}
          canRevoke={capabilities.canRevokeShare}
          blockedReason={shareBlockedReason({
            internalOnly: document.internalOnly,
            hasAvailableVersion,
            isWritable: writable,
            eligibleCount: eligibleLps.length,
          })}
        />
        {revokedGrants.length > 0 ? (
          <details className="rounded-lg border border-border bg-card px-4 py-3 text-xs">
            <summary className="cursor-pointer font-medium text-foreground">
              Revoked grants <span className="tabular-nums">({revokedGrants.length})</span>
            </summary>
            <ul className="mt-2 space-y-1 text-muted-foreground">
              {revokedGrants.map((grant) => (
                <li key={grant.id} className="tabular-nums">
                  {grant.lpInstitutionName ?? "LP institution"} ·{" "}
                  {REVOKE_REASON_LABELS[grant.revokeReason ?? "manual"] ?? "Revoked"} {safeVdrDate(grant.revokedAt)}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>

      <VersionList
        organizationId={organization.id}
        documentTitle={document.title}
        rows={versionRows}
        truncated={versions.truncated}
        droppedRowCount={versions.droppedRowCount}
      />

      <React.Suspense
        key={`access-${document.id}`}
        fallback={<VdrSectionSkeleton label="Loading access link history..." />}
      >
        <AccessHistorySection
          organizationId={organization.id}
          documentId={document.id}
          actorNames={actorNames}
          institutionNames={institutionNames}
        />
      </React.Suspense>
    </div>
  );
}
