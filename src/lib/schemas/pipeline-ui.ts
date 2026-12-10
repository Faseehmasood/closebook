import type {
  DealMoveTargetStage,
  DealStage,
  PipelineCapabilitiesDTO,
  PipelineMutationDTO,
} from "@/lib/schemas/pipeline";

/**
 * Pure Cycle 4 pipeline UI helpers (no React, no server-only, no clock/random/crypto: the
 * request-id generator is injected). The database RPCs, grants, RLS and triggers stay the
 * authority; these helpers only decide which affordances to show and which copy to render.
 */

// -----------------------------------------------------------------------------
// Stages
// -----------------------------------------------------------------------------
export const STAGE_ORDER: readonly DealStage[] = [
  "prospect",
  "engaged",
  "soft_circle",
  "hard_circle",
  "closed",
  "declined",
];

export const STAGE_LABELS: Record<DealStage, string> = {
  prospect: "Prospect",
  engaged: "Engaged",
  soft_circle: "Soft circle",
  hard_circle: "Hard circle",
  closed: "Closed",
  declined: "Declined",
};

/** Every stage is present (possibly empty); input order is preserved inside each stage. */
export function groupDealsByStage<T extends { stage: DealStage }>(
  deals: readonly T[],
): Record<DealStage, T[]> {
  const grouped: Record<DealStage, T[]> = {
    prospect: [],
    engaged: [],
    soft_circle: [],
    hard_circle: [],
    closed: [],
    declined: [],
  };
  for (const deal of deals) {
    grouped[deal.stage].push(deal);
  }
  return grouped;
}

// -----------------------------------------------------------------------------
// Move targets & actions
// -----------------------------------------------------------------------------
export interface MoveTarget {
  stage: DealMoveTargetStage;
  requiresAmount: boolean;
  label: string;
}

const MOVE_TARGET_ORDER: readonly DealMoveTargetStage[] = [
  "prospect",
  "engaged",
  "soft_circle",
  "hard_circle",
  "declined",
];

function moveLabel(stage: DealMoveTargetStage): string {
  return `Move to ${STAGE_LABELS[stage]}`;
}

/**
 * Mirrors `move_deal_stage`:
 * - `closed` is never a target (a deal closes only by recording a close).
 * - No targets without `canMoveDeal`.
 * - A `closed` deal can only be moved (reopened) by owner/admin (`canReopenClosedDeal`).
 * - With live commitments the only target is `hard_circle` (a new open amount): an amount
 *   edit for a hard-circle deal, a reopen for a closed deal.
 * - Otherwise every target except the current stage, plus `hard_circle` for a hard-circle
 *   deal (amount edit). Soft/hard targets require an amount.
 */
export function getMoveTargets(input: {
  stage: DealStage;
  hasLiveCommitments: boolean;
  /**
   * `false` when the ledger rows behind `hasLiveCommitments` are truncated or some failed
   * validation. Seeing a live row still proves one exists; seeing none proves nothing, so only
   * the targets valid in BOTH cases are offered (uncertain moves are withheld). Default `true`.
   */
  ledgerComplete?: boolean;
  capabilities: PipelineCapabilitiesDTO;
}): MoveTarget[] {
  const { stage, hasLiveCommitments, capabilities } = input;
  // Closes are recorded only at hard_circle and a deal with live closes can only stay there or
  // be closed, so only those two stages can hide an unseen live row.
  const ledgerMayHideLiveRow = stage === "hard_circle" || stage === "closed";
  if (!hasLiveCommitments && input.ledgerComplete === false && ledgerMayHideLiveRow) {
    const ifLive = getMoveTargets({ stage, hasLiveCommitments: true, capabilities });
    const ifNone = getMoveTargets({ stage, hasLiveCommitments: false, capabilities });
    return ifLive.filter((target) =>
      ifNone.some(
        (other) =>
          other.stage === target.stage &&
          other.label === target.label &&
          other.requiresAmount === target.requiresAmount,
      ),
    );
  }
  if (!capabilities.canMoveDeal) return [];
  if (stage === "closed" && !capabilities.canReopenClosedDeal) return [];

  const hardCircle = (label: string): MoveTarget => ({
    stage: "hard_circle",
    requiresAmount: true,
    label,
  });

  if (hasLiveCommitments) {
    if (stage === "hard_circle") return [hardCircle("Edit open amount")];
    if (stage === "closed") return [hardCircle("Reopen for further closes")];
    return [];
  }

  return MOVE_TARGET_ORDER.flatMap((target): MoveTarget[] => {
    if (target === stage) {
      return target === "hard_circle" ? [hardCircle("Edit open amount")] : [];
    }
    return [
      {
        stage: target,
        requiresAmount: target === "soft_circle" || target === "hard_circle",
        label: moveLabel(target),
      },
    ];
  });
}

export interface DealActions {
  canMove: boolean;
  canRecordClose: boolean;
  canRelease: boolean;
  /** Applies to each LIVE commitment of the deal. */
  canVoid: boolean;
}

export function deriveDealActions(input: {
  stage: DealStage;
  openAmountCents: number | null;
  hasLiveCommitments: boolean;
  /** See `getMoveTargets`. Release and void already require a SEEN live row. */
  ledgerComplete?: boolean;
  capabilities: PipelineCapabilitiesDTO;
}): DealActions {
  const { stage, openAmountCents, hasLiveCommitments, ledgerComplete, capabilities } = input;
  return {
    canMove:
      getMoveTargets({ stage, hasLiveCommitments, ledgerComplete, capabilities }).length > 0,
    canRecordClose:
      stage === "hard_circle" &&
      openAmountCents !== null &&
      openAmountCents > 0 &&
      capabilities.canRecordClose,
    canRelease:
      stage === "hard_circle" && hasLiveCommitments && capabilities.canReleaseOpenAmount,
    canVoid: hasLiveCommitments && capabilities.canVoidCommitment,
  };
}

// -----------------------------------------------------------------------------
// Close result interpretation (F4 replay handling)
// -----------------------------------------------------------------------------
export type CloseResultKind = "recorded" | "replayed_live" | "replayed_voided";

/**
 * A replayed close returns the stored result and changes nothing. If that commitment was
 * voided since, the UI must say so and never claim the deal is closed.
 */
export function interpretCloseResult(result: PipelineMutationDTO): {
  kind: CloseResultKind;
  message: string;
} {
  if (!result.replayed) {
    return { kind: "recorded", message: "Close recorded." };
  }
  if (result.commitment === null) {
    // Defensive: a replay without a commitment cannot be shown as closed.
    return {
      kind: "replayed_voided",
      message:
        "This close request was already processed and nothing changed. Refresh to see the current state.",
    };
  }
  if (result.commitment.voidedAt !== null) {
    return {
      kind: "replayed_voided",
      message:
        "This close was already recorded and later voided. Nothing changed; the amount is not part of the closed total.",
    };
  }
  return {
    kind: "replayed_live",
    message: "This close was already recorded. Nothing changed.",
  };
}

// -----------------------------------------------------------------------------
// Close attempt lifecycle
// -----------------------------------------------------------------------------
export interface CloseAttempt {
  requestId: string;
  fingerprint: string;
}

/** Identity of one close submission; any field change means a different close. */
export function closeFingerprint(input: {
  dealId: string;
  expectedRowVersion?: number;
  amountCents: number;
  closeNumber: number;
  closedOn: string;
}): string {
  return JSON.stringify([
    input.dealId,
    input.expectedRowVersion ?? null,
    input.amountCents,
    input.closeNumber,
    input.closedOn,
  ]);
}

/**
 * Reuse the previous request id when the fingerprint is identical (retry after a network
 * error or double click, so the server replays instead of double-recording); otherwise
 * generate a fresh one. `generateId` must be `crypto.randomUUID` called from a client event
 * handler, never during SSR render (hydration mismatch).
 */
export function resolveCloseAttempt(
  prev: CloseAttempt | null,
  fingerprint: string,
  generateId: () => string,
): CloseAttempt {
  if (prev !== null && prev.fingerprint === fingerprint) return prev;
  return { requestId: generateId(), fingerprint };
}

/**
 * Semantic reset: call (store `null`) when the dialog closes or a close succeeds, so the
 * next close attempt always receives a fresh request id.
 */
export function resetCloseAttempt(): null {
  return null;
}

// -----------------------------------------------------------------------------
// Error guidance
// -----------------------------------------------------------------------------
export interface ErrorGuidance {
  title: string;
  hint: string;
}

const ERROR_GUIDANCE: Record<string, ErrorGuidance> = {
  HARD_CAP_EXCEEDED: {
    title: "Hard cap exceeded",
    hint: "Reduce the amount, or raise the fund hard cap first.",
  },
  HARD_CAP_BELOW_CLOSED: {
    title: "Hard cap is below closed money",
    hint: "Set the hard cap at or above the amount already closed, or void a commitment first.",
  },
  AMOUNT_EXCEEDS_OPEN: {
    title: "Amount exceeds the open amount",
    hint: "Enter an amount up to the deal's open amount, or edit the open amount first.",
  },
  AMOUNT_REQUIRED: {
    title: "An amount is required",
    hint: "Enter a positive amount for soft-circle or hard-circle.",
  },
  FUND_HAS_OPEN_PIPELINE: {
    title: "Fund still has open pipeline",
    hint: "Release or decline the open amounts first, then try again.",
  },
  LP_HAS_OPEN_PIPELINE: {
    title: "Institution still has open pipeline",
    hint: "Release or decline its open deals first, then archive.",
  },
  ALREADY_RECORDED: {
    title: "Close already recorded",
    hint: "Refresh the deal to see the recorded close before trying again.",
  },
  ALREADY_VOIDED: {
    title: "Commitment already voided",
    hint: "Refresh the deal; no further action is needed.",
  },
  IDEMPOTENCY_CONFLICT: {
    title: "Request reused with different details",
    hint: "Close the dialog and start a new close with the details you intend.",
  },
  STALE_WRITE: {
    title: "This record changed",
    hint: "Someone else updated it. Refresh and review before trying again.",
  },
  FORBIDDEN: {
    title: "Not permitted",
    hint: "Your role cannot do this. Ask a workspace owner or admin.",
  },
  UNAUTHENTICATED: {
    title: "Session expired",
    hint: "Sign in again, then retry.",
  },
  SANDBOX_LOCKED: {
    title: "Sandbox is read-only",
    hint: "Synthetic sandbox data cannot be changed. Use a live workspace.",
  },
  FUND_NOT_RAISING: {
    title: "Fund is not open for this change",
    hint: "Set the fund to Raising (or Planning for moves) and try again.",
  },
  INVALID_TRANSITION: {
    title: "That move is not allowed",
    hint: "Deals with recorded closes can only edit the open amount. Release or void first.",
  },
  DUPLICATE_DEAL: {
    title: "Deal already exists",
    hint: "This institution is already in the fund pipeline. Open the existing deal.",
  },
  ARCHIVED_RECORD: {
    title: "Record is archived",
    hint: "Restore the fund or institution first, then retry.",
  },
  NOT_FOUND: {
    title: "Record not found",
    hint: "It may have been removed or you may lack access. Refresh the page.",
  },
  VALIDATION_ERROR: {
    title: "Check the form",
    hint: "Fix the highlighted fields and submit again.",
  },
  ENV_UNCONFIGURED: {
    title: "Service unavailable",
    hint: "The workspace is not configured. Contact support.",
  },
  DUPLICATE_NAME: {
    title: "Name already in use",
    hint: "Choose a different name.",
  },
  DUPLICATE_EMAIL: {
    title: "Email already in use",
    hint: "Use a different email or open the existing contact.",
  },
  CONFLICT_RETRY: {
    title: "Conflicting change",
    hint: "Wait a moment and try again.",
  },
  CONSTRAINT_VIOLATION: {
    title: "Values not accepted",
    hint: "Review the entered values and try again.",
  },
  OPERATION_FAILED: {
    title: "Something went wrong",
    hint: "Nothing was changed. Try again, and contact support if it persists.",
  },
};

/** Static copy only: never echoes server text. `null` for missing/unknown codes. */
export function pipelineErrorGuidance(code: string | undefined): ErrorGuidance | null {
  if (code === undefined) return null;
  return Object.prototype.hasOwnProperty.call(ERROR_GUIDANCE, code)
    ? (ERROR_GUIDANCE[code] as ErrorGuidance)
    : null;
}

// -----------------------------------------------------------------------------
// Money display helpers
// -----------------------------------------------------------------------------
/**
 * Percentage of target with one decimal (e.g. 12.5), computed with BigInt so large cents values
 * stay exact. Over 100 is allowed. Returns 0 for a non-positive/non-integer target or
 * numerator (never NaN/Infinity).
 */
export function percentOfTarget(numeratorCents: number, targetCents: number): number {
  if (
    !Number.isSafeInteger(numeratorCents) ||
    !Number.isSafeInteger(targetCents) ||
    numeratorCents <= 0 ||
    targetCents <= 0
  ) {
    return 0;
  }
  const num = BigInt(numeratorCents);
  const den = BigInt(targetCents);
  // tenths of a percent, rounded half up: round(num * 1000 / den)
  const tenths = (num * BigInt(2000) + den) / (den * BigInt(2));
  return Number(tenths) / 10;
}

/** Remaining room under the hard cap; `null` when there is no cap; never negative. */
export function hardCapHeadroomCents(
  closedTotalCents: number,
  hardCapCents: number | null,
): number | null {
  if (hardCapCents === null) return null;
  return Math.max(0, hardCapCents - closedTotalCents);
}
