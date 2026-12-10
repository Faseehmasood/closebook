import * as React from "react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { DealDetailView } from "@/components/pipeline/deal-detail-view";
import { PipelineAccessRestricted } from "@/components/pipeline/pipeline-notices";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import { derivePipelineCapabilities } from "@/lib/schemas/pipeline";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";
import { getDealDetail, getPipelineFund } from "@/lib/services/pipeline";

export const metadata: Metadata = {
  title: "Deal",
  description: "Pipeline deal, commitment ledger and stage history.",
};

export default async function DealDetailPage({
  params,
}: {
  params: Promise<{ orgSlug: string; dealId: string }>;
}): Promise<React.JSX.Element> {
  const { orgSlug, dealId } = await params;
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

  const detail = await getDealDetail(organization.id, dealId);
  if (!detail) {
    notFound();
  }

  // The deal's own fund, read directly by (organization, id) under RLS: never looked up in the
  // capped picker list, so a fund beyond the first 200 keeps its name, status and controls.
  const fund = await getPipelineFund(organization.id, detail.deal.fundId);
  if (!fund) {
    notFound();
  }

  const capabilities = derivePipelineCapabilities({
    role: currentMembership.role,
    isSandbox: organization.isSandbox,
    fundStatus: fund.status,
  });

  return (
    <DealDetailView
      orgSlug={organization.slug}
      organizationId={organization.id}
      detail={detail}
      fund={{
        id: fund.id,
        name: fund.name,
        currency: fund.currency,
        status: fund.status,
      }}
      capabilities={capabilities}
      isManager={currentMembership.role === "owner" || currentMembership.role === "admin"}
    />
  );
}
