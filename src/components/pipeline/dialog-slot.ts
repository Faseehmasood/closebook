/**
 * A host owns at most one dialog. A ref (not state) holds the claim, so a second `open` in the
 * same tick is ignored too: swapping a pending dialog would lose its request id or secret.
 */
export function claimDialogSlot(slot: { current: boolean }): boolean {
  if (slot.current) return false;
  slot.current = true;
  return true;
}
