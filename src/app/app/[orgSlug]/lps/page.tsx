import * as React from "react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { CREATE_PANEL_IDS } from "@/components/crm/labels";
import { LpDirectoryTable } from "@/components/crm/lp-directory-table";
import { LpFilterBar } from "@/components/crm/lp-filter-bar";
import { CreateLpInstitutionPanel } from "@/components/crm/lp-institution-form";
import {
  CrmAccessRestricted,
  SandboxReadOnlyBanner,
} from "@/components/crm/notices";
import { CrmListSkeleton } from "@/components/crm/skeletons";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import {
  type LpDirectoryQuery,
  parseLpDirectoryQuery,
  type RawSearchParams,
  toLpDirectorySearchParams,
} from "@/lib/schemas/crm";
import {
  getCrmCapabilities,
  listLpInstitutions,
} from "@/lib/services/lp-directory";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "LP Directory",
  description: "Institutional LP mandates, ticket sizes and contacts.",
};

async function LpResults({
  orgSlug,
  organizationId,
  query,
  canWriteLps,
}: {
  orgSlug: string;
  organizationId: string;
  query: LpDirectoryQuery;
  canWriteLps: boolean;
}): Promise<React.JSX.Element> {
  const result = await listLpInstitutions(organizationId, query);
  return (
    <LpDirectoryTable
      orgSlug={orgSlug}
      query={query}
      result={result}
      canWriteLps={canWriteLps}
    />
  );
}

export default async function LpDirectoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<RawSearchParams>;
}): Promise<React.JSX.Element> {
  const [{ orgSlug }, rawSearchParams] = await Promise.all([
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

  const query = parseLpDirectoryQuery(rawSearchParams);

  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          LP Directory
        </h1>
        <p className="text-sm text-muted-foreground">
          Institutional limited partners tracked by {organization.name}.
        </p>
      </header>

      {capabilities.isReadOnlySandbox ? <SandboxReadOnlyBanner /> : null}

      {capabilities.canWriteLps ? (
        <CreateLpInstitutionPanel
          key={organization.id}
          toggleId={CREATE_PANEL_IDS.institution}
          organizationId={organization.id}
          orgSlug={organization.slug}
        />
      ) : null}

      <LpFilterBar key={`filters-${organization.id}`} query={query} />

      <React.Suspense
        key={`${organization.id}:${toLpDirectorySearchParams(query)}`}
        fallback={<CrmListSkeleton label="Loading LP directory..." />}
      >
        <LpResults
          orgSlug={organization.slug}
          organizationId={organization.id}
          query={query}
          canWriteLps={capabilities.canWriteLps}
        />
      </React.Suspense>
    </div>
  );
}
