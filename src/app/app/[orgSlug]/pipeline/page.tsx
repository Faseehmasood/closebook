import * as React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  DataWarning,
  EmptyState,
  SandboxReadOnlyBanner,
} from "@/components/crm/notices";
import { FUND_STATUS_LABELS } from "@/components/crm/labels";
import { PipelineActionsHost } from "@/components/pipeline/actions-host";
import { CreateDealButton } from "@/components/pipeline/deal-action-buttons";
import { PipelineBoard } from "@/components/pipeline/pipeline-board";
import { PipelineAccessRestricted } from "@/components/pipeline/pipeline-notices";
import { parsePipelineQuery, type PipelineView } from "@/components/pipeline/pipeline-query";
import { buildDealRows } from "@/components/pipeline/pipeline-rows";
import { PipelineContentSkeleton } from "@/components/pipeline/pipeline-skeletons";
import { PipelineTable } from "@/components/pipeline/pipeline-table";
import { PipelineSummaryCards } from "@/components/pipeline/summary-cards";
import { FundPicker, ViewToggle } from "@/components/pipeline/view-controls";
import { buttonVariants } from "@/components/ui/button";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import type { RawSearchParams } from "@/lib/schemas/crm";
import { derivePipelineCapabilities } from "@/lib/schemas/pipeline";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";
import {
  getFundPipelineSummary,
  listFundCommitments,
  listFundDeals,
  listPipelineFunds,
  listPipelineLpOptions,
  type PipelineFundOptionDTO,
} from "@/lib/services/pipeline";
import type { OrgMemberRole } from "@/lib/schemas/organizations";

export const metadata: Metadata = {
  title: "Capital Pipeline",
  description: "Fund pipeline by stage with soft, hard and closed commitments.",
};

async function FundPipelineContent({
  orgSlug,
  organizationId,
  role,
  isSandbox,
  fund,
  view,
}: {
  orgSlug: string;
  organizationId: string;
  role: OrgMemberRole;
  isSandbox: boolean;
  fund: PipelineFundOptionDTO;
  view: PipelineView;
}): Promise<React.JSX.Element> {
  const capabilities = derivePipelineCapabilities({
    role,
    isSandbox,
    fundStatus: fund.status,
  });
  const isManager = role === "owner" || role === "admin";

  const [summary, dealsResult, commitmentsResult, lpOptions] = await Promise.all([
    getFundPipelineSummary(organizationId, fund.id),
    listFundDeals(organizationId, fund.id),
    listFundCommitments(organizationId, fund.id),
    capabilities.canCreateDeal ? listPipelineLpOptions(organizationId) : Promise.resolve([]),
  ]);

  const ledgerComplete =
    !commitmentsResult.truncated && commitmentsResult.droppedRowCount === 0;
  const rows = buildDealRows(dealsResult.deals, commitmentsResult.commitments, ledgerComplete);
  const alreadyInFund = new Set(dealsResult.deals.map((deal) => deal.lpInstitutionId));
  const availableLps = lpOptions.filter((option) => !alreadyInFund.has(option.id));
  const droppedRows = dealsResult.droppedRowCount + commitmentsResult.droppedRowCount;

  const viewProps = {
    orgSlug,
    rows,
    currency: fund.currency,
    capabilities,
    isManager,
    fundStatus: fund.status,
  };

  return (
    <div className="space-y-6">
      {summary ? (
        <PipelineSummaryCards summary={summary} />
      ) : (
        <DataWarning>
          The fund summary is unavailable. Deals below are still current.
        </DataWarning>
      )}

      {dealsResult.truncated ? (
        <DataWarning>
          Showing the first {dealsResult.deals.length} deals of this fund. Open a deal from the
          LP detail page to see the rest.
        </DataWarning>
      ) : null}
      {!ledgerComplete ? (
        <DataWarning>
          The commitment ledger could not be fully loaded, so per-deal closed amounts below are
          partial subtotals of the visible rows, and stage changes that depend on unseen closes
          are withheld. Open a deal to act on it. Fund totals above are computed by the database
          and are complete.
        </DataWarning>
      ) : null}
      {droppedRows > 0 ? (
        <DataWarning>
          {droppedRows} record(s) failed validation and are not shown.
        </DataWarning>
      ) : null}

      <PipelineActionsHost
        organizationId={organizationId}
        fundId={fund.id}
        fundName={fund.name}
        currency={fund.currency}
        lpOptions={availableLps}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-foreground">
              Deals <span className="tabular-nums text-muted-foreground">({rows.length})</span>
            </h2>
            {capabilities.canCreateDeal && rows.length > 0 ? (
              <CreateDealButton disabled={availableLps.length === 0} />
            ) : null}
          </div>

          {!capabilities.canMoveDeal && !capabilities.isReadOnlySandbox ? (
            <p
              role="status"
              className="rounded-md border border-border bg-secondary/50 px-3.5 py-2.5 text-xs text-muted-foreground"
            >
              This fund is {FUND_STATUS_LABELS[fund.status].toLowerCase()}, so pipeline changes are
              disabled. Set it to Planning or Raising on the Funds page to make changes.
            </p>
          ) : null}

          {rows.length === 0 ? (
            <EmptyState
              title={`No deals in ${fund.name} yet`}
              description={
                capabilities.canCreateDeal
                  ? "Add an LP institution to start tracking it from prospect to close."
                  : "No deals have been recorded for this fund."
              }
            >
              {capabilities.canCreateDeal ? (
                <CreateDealButton label="Add your first deal" disabled={availableLps.length === 0} />
              ) : null}
              {capabilities.canCreateDeal && availableLps.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Add an LP institution in the{" "}
                  <Link
                    href={`/app/${orgSlug}/lps`}
                    className="text-primary underline underline-offset-4"
                  >
                    LP Directory
                  </Link>{" "}
                  first.
                </p>
              ) : null}
            </EmptyState>
          ) : view === "table" ? (
            <PipelineTable {...viewProps} />
          ) : (
            <PipelineBoard {...viewProps} />
          )}
        </div>
      </PipelineActionsHost>
    </div>
  );
}

export default async function PipelinePage({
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
  const lpPortalTarget = externalLpRedirectTarget(currentMembership.role, organization.slug);
  if (lpPortalTarget) {
    redirect(lpPortalTarget);
  }
  const access = derivePipelineCapabilities({
    role: currentMembership.role,
    isSandbox: organization.isSandbox,
    fundStatus: "planning",
  });
  if (!access.canViewPipeline) {
    return <PipelineAccessRestricted orgSlug={organization.slug} />;
  }

  const funds = await listPipelineFunds(organization.id);
  const query = parsePipelineQuery(rawSearchParams, funds);
  const fund = query ? funds.find((candidate) => candidate.id === query.fundId) : undefined;

  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Capital Pipeline
        </h1>
        <p className="text-sm text-muted-foreground">
          Soft, hard and closed commitments by fund for {organization.name}.
        </p>
      </header>

      {access.isReadOnlySandbox ? <SandboxReadOnlyBanner /> : null}

      {!query || !fund ? (
        <EmptyState
          title="No funds yet"
          description="The pipeline is organised by fund. Create a fund first, then add LP institutions to it."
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
          <div className="flex flex-wrap items-end justify-between gap-3">
            <FundPicker
              orgSlug={organization.slug}
              funds={funds}
              selectedFundId={fund.id}
              view={query.view}
            />
            <ViewToggle orgSlug={organization.slug} fundId={fund.id} view={query.view} />
          </div>

          <React.Suspense
            key={`${organization.id}:${fund.id}:${query.view}`}
            fallback={<PipelineContentSkeleton />}
          >
            <FundPipelineContent
              orgSlug={organization.slug}
              organizationId={organization.id}
              role={currentMembership.role}
              isSandbox={organization.isSandbox}
              fund={fund}
              view={query.view}
            />
          </React.Suspense>
        </>
      )}
    </div>
  );
}
