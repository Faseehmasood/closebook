"use client";

import * as React from "react";
import { Ban, HandCoins, Plus, Undo2 } from "lucide-react";

import { usePipelineActions } from "@/components/pipeline/actions-context";
import { MoveMenu } from "@/components/pipeline/move-menu";
import type { CommitmentSnapshot, DealSnapshot } from "@/components/pipeline/types";
import { Button } from "@/components/ui/button";
import type { FundStatus } from "@/lib/schemas/crm";
import type { PipelineCapabilitiesDTO } from "@/lib/schemas/pipeline";
import { deriveDealActions, getMoveTargets } from "@/lib/schemas/pipeline-ui";

export interface DealActionButtonsProps {
  deal: DealSnapshot;
  capabilities: PipelineCapabilitiesDTO;
  /** Owner or admin. Only used to explain why closes are not offered to a deal lead. */
  isManager: boolean;
  fundStatus: FundStatus;
}

/**
 * Per-deal controls. Every control is gated by `getMoveTargets` / `deriveDealActions`
 * (affordances only: the database RPCs stay the authority). Record close, void, release and
 * reopen are owner/admin only and are simply absent for a deal lead.
 */
export function DealActionButtons({
  deal,
  capabilities,
  isManager,
  fundStatus,
}: DealActionButtonsProps): React.JSX.Element | null {
  const { open } = usePipelineActions();
  const targets = getMoveTargets({
    stage: deal.stage,
    hasLiveCommitments: deal.hasLiveCommitments,
    ledgerComplete: deal.ledgerComplete,
    capabilities,
  });
  const actions = deriveDealActions({
    stage: deal.stage,
    openAmountCents: deal.openAmountCents,
    hasLiveCommitments: deal.hasLiveCommitments,
    ledgerComplete: deal.ledgerComplete,
    capabilities,
  });

  const isHard = deal.stage === "hard_circle";
  const showLeadNote = isHard && capabilities.canMoveDeal && !isManager;
  const showFundNote =
    isHard &&
    isManager &&
    !capabilities.isReadOnlySandbox &&
    !capabilities.canRecordClose &&
    fundStatus === "planning";

  if (targets.length === 0 && !actions.canRecordClose && !actions.canRelease) {
    return showLeadNote || showFundNote ? (
      <ActionNote lead={showLeadNote} />
    ) : null;
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-start gap-2">
        <MoveMenu
          lpName={deal.lpName}
          targets={targets}
          onSelect={(target) => open({ kind: "move", deal, target })}
        />
        {actions.canRecordClose ? (
          <Button
            type="button"
            size="sm"
            onClick={() => open({ kind: "close", deal })}
          >
            <HandCoins aria-hidden="true" />
            <span>Record close</span>
            <span className="sr-only"> for {deal.lpName}</span>
          </Button>
        ) : null}
        {actions.canRelease ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => open({ kind: "release", deal })}
          >
            <Undo2 aria-hidden="true" />
            <span>Release open amount</span>
            <span className="sr-only"> for {deal.lpName}</span>
          </Button>
        ) : null}
      </div>
      {showLeadNote || showFundNote ? <ActionNote lead={showLeadNote} /> : null}
    </div>
  );
}

function ActionNote({ lead }: { lead: boolean }): React.JSX.Element {
  return (
    <p className="text-[11px] leading-snug text-muted-foreground">
      {lead
        ? "Closes are recorded by a GP Owner or Admin"
        : "Closes can be recorded once the fund is Raising"}
    </p>
  );
}

export function CreateDealButton({
  disabled = false,
  label = "Add deal",
}: {
  disabled?: boolean;
  label?: string;
}): React.JSX.Element {
  const { open } = usePipelineActions();
  return (
    <Button
      type="button"
      size="sm"
      disabled={disabled}
      onClick={() => open({ kind: "create" })}
    >
      <Plus aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );
}

export function VoidCommitmentButton({
  commitment,
}: {
  commitment: CommitmentSnapshot;
}): React.JSX.Element {
  const { open } = usePipelineActions();
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => open({ kind: "void", commitment })}
    >
      <Ban aria-hidden="true" />
      <span>Void</span>
      <span className="sr-only">
        {" "}
        close {commitment.closeNumber} for {commitment.lpName}
      </span>
    </Button>
  );
}
