import * as React from "react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import type { DealStage } from "@/lib/schemas/pipeline";
import { STAGE_LABELS } from "@/lib/schemas/pipeline-ui";

/** Colour is an enhancement only: every badge carries its stage name as text. */
const STAGE_VARIANTS: Record<DealStage, NonNullable<BadgeProps["variant"]>> = {
  prospect: "outline",
  engaged: "secondary",
  soft_circle: "pending",
  hard_circle: "default",
  closed: "verified",
  declined: "outline",
};

export function StageBadge({ stage }: { stage: DealStage }): React.JSX.Element {
  return <Badge variant={STAGE_VARIANTS[stage]}>{STAGE_LABELS[stage]}</Badge>;
}

/** LIVE vs VOIDED is conveyed by text, a badge and (in tables) strikethrough, not colour alone. */
export function LedgerStatusBadge({ voided }: { voided: boolean }): React.JSX.Element {
  return voided ? (
    <Badge variant="outline" className="border-dashed uppercase">
      <span className="sr-only">Commitment status: </span>Voided
    </Badge>
  ) : (
    <Badge variant="verified" className="uppercase">
      <span className="sr-only">Commitment status: </span>Live
    </Badge>
  );
}
