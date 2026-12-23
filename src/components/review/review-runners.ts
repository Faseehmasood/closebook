import type { ActionResult } from "@/lib/schemas/common";

/** React-free helpers for the review actions, so node tests can exercise them. */

/** Nothing was written and the card on screen is out of date: a new confirmation is needed. */
export function requiresFreshReview(code: string | undefined): boolean {
  return code === "STALE_WRITE" || code === "ALREADY_DECIDED" || code === "SOURCE_CHANGED";
}

/**
 * Reloads the page data when someone else decided, or the source changed. STALE_WRITE is
 * already reloaded by the shared submit runner. Never retries the action.
 */
export function refreshWhenOutdated<TInput, TData>(
  action: (input: TInput) => Promise<ActionResult<TData>>,
  refresh: () => void,
): (input: TInput) => Promise<ActionResult<TData>> {
  return async (input) => {
    const result = await action(input);
    if (!result.success && (result.code === "ALREADY_DECIDED" || result.code === "SOURCE_CHANGED")) {
      refresh();
    }
    return result;
  };
}
