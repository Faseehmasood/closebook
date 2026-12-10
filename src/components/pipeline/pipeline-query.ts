import { uuidSchema } from "@/lib/schemas/common";
import type { FundStatus, RawSearchParams } from "@/lib/schemas/crm";

export type PipelineView = "board" | "table";

export interface PipelineQuery {
  fundId: string;
  view: PipelineView;
}

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Deterministic default: the first raising fund, else the first planning fund, else the first
 * fund (the list is already ordered by name). `null` when there are no funds.
 */
export function pickDefaultFundId(
  funds: readonly { id: string; status: FundStatus }[],
): string | null {
  return (
    funds.find((fund) => fund.status === "raising")?.id ??
    funds.find((fund) => fund.status === "planning")?.id ??
    funds[0]?.id ??
    null
  );
}

/**
 * Parses `?fund=<uuid>&view=board|table`. Invalid, unknown or foreign values fall back to the
 * defaults; this never throws.
 */
export function parsePipelineQuery(
  raw: RawSearchParams,
  funds: readonly { id: string; status: FundStatus }[],
): PipelineQuery | null {
  const fallback = pickDefaultFundId(funds);
  if (fallback === null) return null;

  const requested = uuidSchema.safeParse(firstValue(raw["fund"]));
  const fundId =
    requested.success && funds.some((fund) => fund.id === requested.data)
      ? requested.data
      : fallback;
  const view: PipelineView = firstValue(raw["view"]) === "table" ? "table" : "board";
  return { fundId, view };
}

export function pipelineHref(orgSlug: string, query: PipelineQuery): string {
  const params = new URLSearchParams({ fund: query.fundId, view: query.view });
  return `/app/${orgSlug}/pipeline?${params.toString()}`;
}
