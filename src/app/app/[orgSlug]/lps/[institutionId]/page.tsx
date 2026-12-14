import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { firstParam } from "@/components/communications/communication-href";
import { LpCommunicationsSkeleton } from "@/components/communications/communication-skeletons";
import { LpCommunicationsSection } from "@/components/communications/lp-communications-section";
import { ContactList } from "@/components/crm/contact-list";
import { InstitutionControls } from "@/components/crm/institution-controls";
import {
  INSTITUTION_TYPE_LABELS,
  safeUtcDate,
  STRATEGY_LABELS,
} from "@/components/crm/labels";
import {
  CrmAccessRestricted,
  SandboxReadOnlyBanner,
} from "@/components/crm/notices";
import { LpPipelineSection } from "@/components/pipeline/lp-pipeline-section";
import { LpPipelineSectionSkeleton } from "@/components/pipeline/pipeline-skeletons";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import { PortalAccessSection } from "@/components/vdr/portal-access-section";
import { VdrSectionSkeleton } from "@/components/vdr/vdr-skeletons";
import {
  formatExactCurrencyFromCents,
  type SupportedCurrency,
} from "@/lib/schemas/common";
import type { LpInstitutionDTO, RawSearchParams } from "@/lib/schemas/crm";
import {
  getCrmCapabilities,
  getLpInstitutionDetail,
} from "@/lib/services/lp-directory";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";
import { listLpDeals, type LpDealsResult } from "@/lib/services/pipeline";

export const metadata: Metadata = {
  title: "LP Institution",
  description: "LP institution mandate, ticket size and contacts.",
};

function formatBound(
  cents: number | null,
  currency: SupportedCurrency | null,
): string {
  return cents === null || currency === null
    ? "Not disclosed"
    : `${formatExactCurrencyFromCents(cents, currency)} ${currency}`;
}

async function LpPipelineResults({
  orgSlug,
  organizationId,
  institution,
}: {
  orgSlug: string;
  organizationId: string;
  institution: LpInstitutionDTO;
}): Promise<React.JSX.Element> {
  let result: LpDealsResult;
  try {
    result = await listLpDeals(organizationId, institution.id);
  } catch {
    // The service already threw a generic message; degrade only this section so the
    // institution, its controls and contacts stay usable.
    return (
      <LpPipelineSection orgSlug={orgSlug} institution={institution} deals={[]} loadFailed />
    );
  }
  return (
    <LpPipelineSection
      orgSlug={orgSlug}
      institution={institution}
      deals={result.deals}
      dealsTruncated={result.truncated}
      droppedRowCount={result.droppedRowCount}
    />
  );
}

export default async function LpInstitutionPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string; institutionId: string }>;
  searchParams?: Promise<RawSearchParams>;
}): Promise<React.JSX.Element> {
  const [{ orgSlug, institutionId }, rawSearchParams = {}] = await Promise.all([
    params,
    searchParams,
  ]);
  const context = await getWorkspaceContextBySlug(orgSlug);
  if (!context) {
    notFound();
  }

  const { organization, currentMembership } = context;
  const lpPortalTarget = externalLpRedirectTarget(currentMembership.role, organization.slug);
  if (lpPortalTarget) {
    redirect(lpPortalTarget);
  }
  const capabilities = getCrmCapabilities({
    role: currentMembership.role,
    isSandbox: organization.isSandbox,
  });
  if (!capabilities.canViewCrm) {
    return <CrmAccessRestricted orgSlug={organization.slug} />;
  }

  const detail = await getLpInstitutionDetail(organization.id, institutionId);
  if (!detail) {
    notFound();
  }
  const { institution } = detail;

  return (
    <div className="space-y-6">
      <Link
        href={`/app/${organization.slug}/lps`}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <ArrowLeft aria-hidden="true" />
        <span>LP Directory</span>
      </Link>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">
            {INSTITUTION_TYPE_LABELS[institution.institutionType]}
          </Badge>
          {institution.archivedAt !== null ? (
            <Badge variant="pending" className="tabular-nums">
              Archived {safeUtcDate(institution.archivedAt)}
            </Badge>
          ) : null}
        </div>
        <h1 className="break-words text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          {institution.name}
        </h1>
      </header>

      {capabilities.isReadOnlySandbox ? <SandboxReadOnlyBanner /> : null}

      {institution.archivedAt !== null && !capabilities.isReadOnlySandbox ? (
        <p
          role="status"
          className="rounded-md border border-border bg-secondary/50 px-3.5 py-2.5 text-xs text-muted-foreground"
        >
          This institution is archived and read-only.
          {capabilities.canArchive
            ? " Restore it to make changes. Its contacts can still be archived or deleted."
            : " A GP Owner or Admin can restore it."}
        </p>
      ) : null}

      <dl className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-card p-5 text-sm shadow-sm sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Country</dt>
          <dd className="font-medium">
            {institution.countryCode ?? "Unknown"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Minimum ticket</dt>
          <dd className="font-medium tabular-nums">
            {formatBound(
              institution.checkSizeMinCents,
              institution.checkSizeCurrency,
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Maximum ticket</dt>
          <dd className="font-medium tabular-nums">
            {formatBound(
              institution.checkSizeMaxCents,
              institution.checkSizeCurrency,
            )}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted-foreground">Mandate strategies</dt>
          <dd className="mt-1 flex flex-wrap gap-1">
            {institution.mandateStrategies.length === 0
              ? "Not recorded"
              : institution.mandateStrategies.map((strategy) => (
                  <Badge key={strategy} variant="secondary">
                    {STRATEGY_LABELS[strategy]}
                  </Badge>
                ))}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Last updated</dt>
          <dd className="font-medium tabular-nums">
            {safeUtcDate(institution.updatedAt)}
          </dd>
        </div>
      </dl>

      <InstitutionControls
        key={institution.id}
        institution={institution}
        canWriteLps={capabilities.canWriteLps}
        canArchive={capabilities.canArchive}
      />

      <ContactList
        key={`contacts-${institution.id}`}
        detail={detail}
        capabilities={capabilities}
      />

      <React.Suspense
        key={`portal-${institution.id}`}
        fallback={<VdrSectionSkeleton label="Loading portal access..." />}
      >
        <PortalAccessSection
          organizationId={organization.id}
          institutionId={institution.id}
          institutionArchived={institution.archivedAt !== null}
          role={currentMembership.role}
          isSandbox={organization.isSandbox}
        />
      </React.Suspense>

      <React.Suspense
        key={`pipeline-${institution.id}`}
        fallback={<LpPipelineSectionSkeleton />}
      >
        <LpPipelineResults
          orgSlug={organization.slug}
          organizationId={organization.id}
          institution={institution}
        />
      </React.Suspense>

      <React.Suspense
        key={`communications-${institution.id}-${firstParam(rawSearchParams["commBefore"]) ?? ""}`}
        fallback={<LpCommunicationsSkeleton />}
      >
        <LpCommunicationsSection
          orgSlug={organization.slug}
          organizationId={organization.id}
          institutionId={institution.id}
          searchParams={rawSearchParams}
        />
      </React.Suspense>
    </div>
  );
}
