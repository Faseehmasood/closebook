import * as React from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { FUND_STATUS_LABELS } from "@/components/crm/labels";
import { DataWarning, SandboxReadOnlyBanner } from "@/components/crm/notices";
import { PipelineActionsHost } from "@/components/pipeline/actions-host";
import { DealActionButtons } from "@/components/pipeline/deal-action-buttons";
import { DealHistory } from "@/components/pipeline/deal-history";
import { DealLedger } from "@/components/pipeline/deal-ledger";
import { safeExactMoney } from "@/components/pipeline/format";
import { StageBadge } from "@/components/pipeline/stage-badge";
import { buttonVariants } from "@/components/ui/button";
import type { SupportedCurrency } from "@/lib/schemas/common";
import type { FundStatus } from "@/lib/schemas/crm";
import type { PipelineCapabilitiesDTO } from "@/lib/schemas/pipeline";
import { deriveDealActions } from "@/lib/schemas/pipeline-ui";
import type { DealDetailDTO } from "@/lib/services/pipeline";

export interface DealDetailFund {
  id: string;
  name: string;
  currency: SupportedCurrency;
  /** `null` when the fund could not be loaded: controls are then withheld. */
  status: FundStatus | null;
}

export interface DealDetailViewProps {
  orgSlug: string;
  organizationId: string;
  detail: DealDetailDTO;
  fund: DealDetailFund;
  capabilities: PipelineCapabilitiesDTO;
  isManager: boolean;
}

export function DealDetailView({
  orgSlug,
  organizationId,
  detail,
  fund,
  capabilities,
  isManager,
}: DealDetailViewProps): React.JSX.Element {
  const { deal, commitments, events, ledgerComplete } = detail;
  const liveCommitments = commitments.filter((commitment) => commitment.voidedAt === null);
  // A partial subtotal when the ledger is incomplete: labelled as such, never "Closed to date".
  const closedCents = liveCommitments.reduce((sum, commitment) => sum + commitment.amountCents, 0);
  const hasLive = liveCommitments.length > 0;
  const actions = deriveDealActions({
    stage: deal.stage,
    openAmountCents: deal.openAmountCents,
    hasLiveCommitments: hasLive,
    ledgerComplete,
    capabilities,
  });

  return (
    <div className="space-y-6">
      <Link
        href={`/app/${orgSlug}/pipeline?fund=${fund.id}`}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <ArrowLeft aria-hidden="true" />
        <span>Capital Pipeline</span>
      </Link>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <StageBadge stage={deal.stage} />
        </div>
        <h1 className="break-words text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          {deal.lpInstitutionName}
        </h1>
      </header>

      {capabilities.isReadOnlySandbox ? <SandboxReadOnlyBanner /> : null}
      {fund.status === null ? (
        <DataWarning>
          The fund of this deal could not be loaded, so changes are unavailable here. Open the
          Capital Pipeline to continue.
        </DataWarning>
      ) : null}
      {detail.commitmentsTruncated ? (
        <DataWarning>
          Showing the most recent closes only; older ledger rows are not listed. The closed
          amount below is a partial subtotal, and stage changes that depend on unseen closes are
          withheld.
        </DataWarning>
      ) : null}
      {detail.eventsTruncated ? (
        <DataWarning>Showing the most recent stage history only; older events are not listed.</DataWarning>
      ) : null}
      {detail.droppedRowCount > 0 ? (
        <DataWarning>
          {detail.droppedRowCount} record(s) failed validation and are not shown.
        </DataWarning>
      ) : null}

      <dl className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-card p-5 text-sm shadow-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">Institution</dt>
          <dd className="font-medium">
            <Link
              href={`/app/${orgSlug}/lps/${deal.lpInstitutionId}`}
              className="break-words text-primary underline-offset-4 hover:underline"
            >
              {deal.lpInstitutionName}
            </Link>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Fund</dt>
          <dd className="font-medium">
            {fund.name}
            {fund.status !== null ? (
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                ({FUND_STATUS_LABELS[fund.status]})
              </span>
            ) : null}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Open amount ({fund.currency})</dt>
          <dd className="font-medium tabular-nums">
            {deal.openAmountCents === null
              ? "None"
              : safeExactMoney(deal.openAmountCents, fund.currency)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">
            {ledgerComplete
              ? `Closed to date (${fund.currency})`
              : `Closed, visible rows only (${fund.currency}, partial)`}
          </dt>
          <dd className="font-medium tabular-nums">
            {ledgerComplete
              ? safeExactMoney(closedCents, fund.currency)
              : `At least ${safeExactMoney(closedCents, fund.currency)}`}
          </dd>
        </div>
      </dl>

      <PipelineActionsHost
        organizationId={organizationId}
        fundId={fund.id}
        fundName={fund.name}
        currency={fund.currency}
        lpOptions={[]}
      >
        <div className="space-y-6">
          {fund.status !== null ? (
            <DealActionButtons
              deal={{
                id: deal.id,
                lpName: deal.lpInstitutionName,
                stage: deal.stage,
                openAmountCents: deal.openAmountCents,
                rowVersion: deal.rowVersion,
                hasLiveCommitments: hasLive,
                ledgerComplete,
              }}
              capabilities={capabilities}
              isManager={isManager}
              fundStatus={fund.status}
            />
          ) : null}

          <section aria-labelledby="ledger-heading" className="space-y-3">
            <h2 id="ledger-heading" className="text-lg font-semibold tracking-tight text-foreground">
              Commitment ledger
            </h2>
            <DealLedger
              commitments={commitments}
              currency={fund.currency}
              lpName={deal.lpInstitutionName}
              canVoid={actions.canVoid}
            />
          </section>
        </div>
      </PipelineActionsHost>

      <section aria-labelledby="history-heading" className="space-y-3">
        <h2 id="history-heading" className="text-lg font-semibold tracking-tight text-foreground">
          Stage history
        </h2>
        <DealHistory events={events} currency={fund.currency} />
      </section>
    </div>
  );
}
