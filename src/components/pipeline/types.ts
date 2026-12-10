import type { DealStage, PipelineMutationDTO } from "@/lib/schemas/pipeline";

/**
 * Serializable snapshots handed from Server Components to the client action leaves. The
 * `rowVersion` is the version the user SAW; it is sent back as `expectedRowVersion` so a
 * concurrent change is rejected (STALE_WRITE) instead of silently overwritten.
 */
export interface DealSnapshot {
  id: string;
  lpName: string;
  stage: DealStage;
  openAmountCents: number | null;
  rowVersion: number;
  hasLiveCommitments: boolean;
  /**
   * `false` when the ledger behind `hasLiveCommitments` is truncated or partly invalid: actions
   * whose validity depends on an unseen live row are withheld.
   */
  ledgerComplete: boolean;
}

export interface CommitmentSnapshot {
  id: string;
  lpName: string;
  closeNumber: number;
  amountCents: number;
}

export interface LpOption {
  id: string;
  name: string;
}

/** Notice shown after a dialog completes (kept above the board so it survives card moves). */
export type HostNotice =
  | { type: "message"; message: string }
  | { type: "close"; result: PipelineMutationDTO };
