import type { DealSnapshot } from "@/components/pipeline/types";
import type { DealCommitmentDTO, DealDTO } from "@/lib/schemas/pipeline";

/** A deal row as shown on the board and in the table. */
export interface DealRow {
  deal: DealDTO & { lpInstitutionName: string };
  /**
   * Live (non-voided) closed money of this deal, in the fund currency. A partial subtotal of
   * the VISIBLE rows when `ledgerComplete` is false.
   */
  closedCents: number;
  liveCommitmentCount: number;
  /** `false` when the fund ledger read was truncated or dropped invalid rows. */
  ledgerComplete: boolean;
}

/**
 * Joins deals with the fund's ledger in memory (two bounded queries, no per-row lookups).
 * Only LIVE rows count: voided rows are history and never closed money. Pass
 * `ledgerComplete = false` when the ledger read was truncated or dropped rows: sums are then
 * partial and uncertain stage actions are withheld.
 */
export function buildDealRows(
  deals: readonly (DealDTO & { lpInstitutionName: string })[],
  commitments: readonly DealCommitmentDTO[],
  ledgerComplete = true,
): DealRow[] {
  const closed = new Map<string, { cents: number; live: number }>();
  for (const commitment of commitments) {
    if (commitment.voidedAt !== null) continue;
    const entry = closed.get(commitment.dealId) ?? { cents: 0, live: 0 };
    entry.cents += commitment.amountCents;
    entry.live += 1;
    closed.set(commitment.dealId, entry);
  }
  return deals.map((deal) => {
    const entry = closed.get(deal.id);
    return {
      deal,
      closedCents: entry?.cents ?? 0,
      liveCommitmentCount: entry?.live ?? 0,
      ledgerComplete,
    };
  });
}

export function toDealSnapshot(row: DealRow): DealSnapshot {
  return {
    id: row.deal.id,
    lpName: row.deal.lpInstitutionName,
    stage: row.deal.stage,
    openAmountCents: row.deal.openAmountCents,
    rowVersion: row.deal.rowVersion,
    hasLiveCommitments: row.liveCommitmentCount > 0,
    ledgerComplete: row.ledgerComplete,
  };
}
