import * as React from "react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { CreateFundPanel } from "@/components/crm/fund-form";
import { FundList } from "@/components/crm/fund-list";
import { CREATE_PANEL_IDS } from "@/components/crm/labels";
import {
  CrmAccessRestricted,
  SandboxReadOnlyBanner,
} from "@/components/crm/notices";
import { CrmListSkeleton } from "@/components/crm/skeletons";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import {
  type FundListQuery,
  parseFundListQuery,
  type RawSearchParams,
} from "@/lib/schemas/crm";
import { getCrmCapabilities, listFunds } from "@/lib/services/funds";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";

export const metadata: Metadata = {
  title: "Funds",
  description: "Fund vehicles, target sizes and fundraising status.",
};

async function FundResults({
  orgSlug,
  organizationId,
  query,
  canManageFunds,
}: {
  orgSlug: string;
  organizationId: string;
  query: FundListQuery;
  canManageFunds: boolean;
}): Promise<React.JSX.Element> {
  const result = await listFunds(organizationId, query);
  return (
    <FundList
      orgSlug={orgSlug}
      result={result}
      canManageFunds={canManageFunds}
    />
  );
}

export default async function FundsPage({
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

  const query = parseFundListQuery(rawSearchParams);

  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Funds
        </h1>
        <p className="text-sm text-muted-foreground">
          Fund vehicles for {organization.name}.
          {!capabilities.canManageFunds && !capabilities.isReadOnlySandbox
            ? " Your role has read-only access; a GP Owner or Admin manages funds."
            : ""}
        </p>
      </header>

      {capabilities.isReadOnlySandbox ? <SandboxReadOnlyBanner /> : null}

      {capabilities.canManageFunds ? (
        <CreateFundPanel
          key={organization.id}
          toggleId={CREATE_PANEL_IDS.fund}
          organizationId={organization.id}
          defaultCurrency={organization.baseCurrency}
        />
      ) : null}

      <React.Suspense
        key={`${organization.id}:${query.page}`}
        fallback={<CrmListSkeleton label="Loading funds..." />}
      >
        <FundResults
          orgSlug={organization.slug}
          organizationId={organization.id}
          query={query}
          canManageFunds={capabilities.canManageFunds}
        />
      </React.Suspense>
    </div>
  );
}
