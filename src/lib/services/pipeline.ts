import "server-only";

import { z } from "zod";
import { uuidSchema } from "@/lib/schemas/common";
import {
  DEAL_COLUMNS,
  DEAL_COMMITMENT_COLUMNS,
  DEAL_STAGE_EVENT_COLUMNS,
  type DealCommitmentDTO,
  type DealDTO,
  type DealStageEventDTO,
  dealRowSchema,
  type FundPipelineSummaryDTO,
  mapDealCommitmentRow,
  mapDealRow,
  mapDealStageEventRow,
  mapFundPipelineSummary,
} from "@/lib/schemas/pipeline";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

export { derivePipelineCapabilities as getPipelineCapabilities } from "@/lib/schemas/pipeline";

/** Hard bounds: pipelines are lists a human reads, never unbounded scans. */
export const PIPELINE_DEALS_LIMIT = 500;
export const PIPELINE_COMMITMENTS_LIMIT = 1000;
export const DEAL_DETAIL_LIST_LIMIT = 200;

/** A deal plus the institution name, fetched in the same bounded query (no per-row lookups). */
export interface PipelineDealDTO extends DealDTO {
  lpInstitutionName: string;
}

export interface DealDetailDTO {
  deal: PipelineDealDTO;
  /** Newest close first; includes voided rows (history is preserved). */
  commitments: DealCommitmentDTO[];
  events: DealStageEventDTO[];
  listsTruncated: boolean;
  droppedRowCount: number;
}

const embeddedInstitutionSchema = z.object({ name: z.string() });

const dealWithInstitutionSchema = dealRowSchema.extend({
  lp_institutions: embeddedInstitutionSchema.nullable(),
});

function mapDealWithInstitution(row: unknown): PipelineDealDTO | null {
  const parsed = dealWithInstitutionSchema.safeParse(row);
  if (!parsed.success) return null;
  const { lp_institutions: institution, ...dealColumns } = parsed.data;
  const deal = mapDealRow(dealColumns);
  if (!deal || !institution) return null;
  return { ...deal, lpInstitutionName: institution.name };
}

const DEAL_WITH_INSTITUTION_SELECT = `${DEAL_COLUMNS}, lp_institutions!deals_lp_institution_fk(name)`;

/**
 * Deals of one fund with institution names. RLS is the authority: `external_lp`, suspended
 * and non-member callers receive an empty list. Throws on a query failure so the route error
 * boundary renders instead of a false empty state.
 */
export async function listFundDeals(
  organizationId: string,
  fundId: string,
): Promise<{ deals: PipelineDealDTO[]; truncated: boolean; droppedRowCount: number }> {
  const org = uuidSchema.safeParse(organizationId);
  const fund = uuidSchema.safeParse(fundId);
  const verified = org.success && fund.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !fund.success || !verified) {
    return { deals: [], truncated: false, droppedRowCount: 0 };
  }

  const { data, error } = await verified.supabase
    .from("deals")
    .select(DEAL_WITH_INSTITUTION_SELECT)
    .eq("organization_id", org.data)
    .eq("fund_id", fund.data)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(PIPELINE_DEALS_LIMIT + 1);
  if (error) {
    throw new Error("Unable to load the pipeline.");
  }

  const rows: unknown[] = data ?? [];
  const deals = rows.slice(0, PIPELINE_DEALS_LIMIT).flatMap((row) => {
    const mapped = mapDealWithInstitution(row);
    return mapped ? [mapped] : [];
  });
  return {
    deals,
    truncated: rows.length > PIPELINE_DEALS_LIMIT,
    droppedRowCount: Math.min(rows.length, PIPELINE_DEALS_LIMIT) - deals.length,
  };
}

/** All ledger rows of a fund (live and voided), bounded, ordered by close number. */
export async function listFundCommitments(
  organizationId: string,
  fundId: string,
): Promise<{ commitments: DealCommitmentDTO[]; truncated: boolean; droppedRowCount: number }> {
  const org = uuidSchema.safeParse(organizationId);
  const fund = uuidSchema.safeParse(fundId);
  const verified = org.success && fund.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !fund.success || !verified) {
    return { commitments: [], truncated: false, droppedRowCount: 0 };
  }

  const { data, error } = await verified.supabase
    .from("deal_commitments")
    .select(DEAL_COMMITMENT_COLUMNS)
    .eq("organization_id", org.data)
    .eq("fund_id", fund.data)
    .order("close_number", { ascending: true })
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(PIPELINE_COMMITMENTS_LIMIT + 1);
  if (error) {
    throw new Error("Unable to load commitments.");
  }

  const rows: unknown[] = data ?? [];
  const commitments = rows.slice(0, PIPELINE_COMMITMENTS_LIMIT).flatMap((row) => {
    const mapped = mapDealCommitmentRow(row);
    return mapped ? [mapped] : [];
  });
  return {
    commitments,
    truncated: rows.length > PIPELINE_COMMITMENTS_LIMIT,
    droppedRowCount: Math.min(rows.length, PIPELINE_COMMITMENTS_LIMIT) - commitments.length,
  };
}

/**
 * One deal with its closes and history: two bounded queries (deal + embedded ledger, then
 * events), never one query per row. Returns `null` only when no row is visible; a row that
 * fails validation throws a generic error.
 */
export async function getDealDetail(
  organizationId: string,
  dealId: string,
): Promise<DealDetailDTO | null> {
  const org = uuidSchema.safeParse(organizationId);
  const id = uuidSchema.safeParse(dealId);
  const verified = org.success && id.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !id.success || !verified) {
    return null;
  }
  const { supabase } = verified;

  const dealResult = await supabase
    .from("deals")
    .select(
      `${DEAL_WITH_INSTITUTION_SELECT}, deal_commitments!deal_commitments_deal_fk(${DEAL_COMMITMENT_COLUMNS})`,
    )
    .eq("organization_id", org.data)
    .eq("id", id.data)
    .order("close_number", { referencedTable: "deal_commitments", ascending: false })
    .limit(DEAL_DETAIL_LIST_LIMIT + 1, { referencedTable: "deal_commitments" })
    .maybeSingle();
  if (dealResult.error) {
    throw new Error("Unable to load this deal.");
  }
  if (!dealResult.data) {
    return null;
  }

  const raw: unknown = dealResult.data;
  const embedded = z.object({ deal_commitments: z.array(z.unknown()) }).safeParse(raw);
  const deal = mapDealWithInstitution(raw);
  if (!embedded.success || !deal) {
    throw new Error("Unable to load this deal.");
  }

  const eventsResult = await supabase
    .from("deal_stage_events")
    .select(DEAL_STAGE_EVENT_COLUMNS)
    .eq("organization_id", org.data)
    .eq("deal_id", id.data)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(DEAL_DETAIL_LIST_LIMIT + 1);
  if (eventsResult.error) {
    throw new Error("Unable to load this deal.");
  }

  const commitmentRows = embedded.data.deal_commitments;
  const eventRows: unknown[] = eventsResult.data ?? [];
  const commitments = commitmentRows.slice(0, DEAL_DETAIL_LIST_LIMIT).flatMap((row) => {
    const mapped = mapDealCommitmentRow(row);
    return mapped ? [mapped] : [];
  });
  const events = eventRows.slice(0, DEAL_DETAIL_LIST_LIMIT).flatMap((row) => {
    const mapped = mapDealStageEventRow(row);
    return mapped ? [mapped] : [];
  });

  return {
    deal,
    commitments,
    events,
    listsTruncated:
      commitmentRows.length > DEAL_DETAIL_LIST_LIMIT || eventRows.length > DEAL_DETAIL_LIST_LIMIT,
    droppedRowCount:
      Math.min(commitmentRows.length, DEAL_DETAIL_LIST_LIMIT) -
      commitments.length +
      (Math.min(eventRows.length, DEAL_DETAIL_LIST_LIMIT) - events.length),
  };
}

/**
 * Closed / hard / soft totals for a fund via `fund_pipeline_summary` (SECURITY INVOKER, so RLS
 * applies). Returns `null` when the fund is not visible to the caller. The three money buckets
 * are disjoint, so adding them never double counts.
 */
export async function getFundPipelineSummary(
  organizationId: string,
  fundId: string,
): Promise<FundPipelineSummaryDTO | null> {
  const org = uuidSchema.safeParse(organizationId);
  const fund = uuidSchema.safeParse(fundId);
  const verified = org.success && fund.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !fund.success || !verified) {
    return null;
  }

  const { data, error } = await verified.supabase.rpc("fund_pipeline_summary", {
    p_org: org.data,
    p_fund: fund.data,
  });
  if (error) {
    throw new Error("Unable to load the fund pipeline summary.");
  }
  if (data === null) {
    return null;
  }

  const summary = mapFundPipelineSummary(data);
  if (!summary) {
    throw new Error("Unable to load the fund pipeline summary.");
  }
  return summary;
}
