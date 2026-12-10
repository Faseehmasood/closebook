import "server-only";

import { z } from "zod";
import {
  type SupportedCurrency,
  supportedCurrencySchema,
  uuidSchema,
} from "@/lib/schemas/common";
import { type FundStatus, fundStatusSchema } from "@/lib/schemas/crm";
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
  /** More ledger rows exist than were returned. */
  commitmentsTruncated: boolean;
  /** More history rows exist than were returned. */
  eventsTruncated: boolean;
  /**
   * `true` only when every ledger row of the deal was returned AND validated, so sums over
   * `commitments` are the deal's real closed total.
   */
  ledgerComplete: boolean;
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

  const commitmentsTruncated = commitmentRows.length > DEAL_DETAIL_LIST_LIMIT;
  const droppedCommitments =
    Math.min(commitmentRows.length, DEAL_DETAIL_LIST_LIMIT) - commitments.length;
  return {
    deal,
    commitments,
    events,
    commitmentsTruncated,
    eventsTruncated: eventRows.length > DEAL_DETAIL_LIST_LIMIT,
    ledgerComplete: !commitmentsTruncated && droppedCommitments === 0,
    droppedRowCount:
      droppedCommitments + (Math.min(eventRows.length, DEAL_DETAIL_LIST_LIMIT) - events.length),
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

// -----------------------------------------------------------------------------
// Cycle 4 Phase 2 readers: LP deals tab and create-deal pickers
// -----------------------------------------------------------------------------
export const LP_DEALS_LIMIT = 200;
export const PICKER_LIMIT = 200;

/** A deal of one LP with its fund identity and ledger rows (live and voided, newest close first). */
export interface LpDealDTO extends DealDTO {
  fundName: string;
  fundCurrency: SupportedCurrency;
  commitments: DealCommitmentDTO[];
  /**
   * `true` only when every ledger row of this deal was returned AND validated (not truncated,
   * none dropped). When `false`, a sum over `commitments` is a partial subtotal.
   */
  ledgerComplete: boolean;
}

export interface LpDealsResult {
  deals: LpDealDTO[];
  /** More deals exist than were returned. */
  truncated: boolean;
  /** Deal rows that failed validation and are not shown. */
  droppedRowCount: number;
}

const lpDealRowSchema = dealRowSchema.extend({
  funds: z.object({ name: z.string(), currency: supportedCurrencySchema }).nullable(),
  deal_commitments: z.array(z.unknown()),
});

const LP_DEAL_SELECT = `${DEAL_COLUMNS}, funds!deals_fund_fk(name, currency), deal_commitments!deal_commitments_deal_fk(${DEAL_COMMITMENT_COLUMNS})`;

/**
 * Deals of one LP institution with the fund name/currency and ledger rows, in ONE bounded
 * query (embedded fund and commitments; no per-row lookups). RLS is the authority: `external_lp`,
 * suspended and non-member callers receive no deals. Both lists are fetched one row past their
 * bound so truncation is DETECTED (deals and each deal's ledger), never silent. Throws a generic
 * error on a query failure; the LP page catches it and keeps the rest of the page usable.
 */
export async function listLpDeals(
  organizationId: string,
  lpInstitutionId: string,
): Promise<LpDealsResult> {
  const empty: LpDealsResult = { deals: [], truncated: false, droppedRowCount: 0 };
  const org = uuidSchema.safeParse(organizationId);
  const lp = uuidSchema.safeParse(lpInstitutionId);
  const verified = org.success && lp.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !lp.success || !verified) {
    return empty;
  }

  const { data, error } = await verified.supabase
    .from("deals")
    .select(LP_DEAL_SELECT)
    .eq("organization_id", org.data)
    .eq("lp_institution_id", lp.data)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(LP_DEALS_LIMIT + 1)
    .order("close_number", { referencedTable: "deal_commitments", ascending: false })
    .limit(DEAL_DETAIL_LIST_LIMIT + 1, { referencedTable: "deal_commitments" });
  if (error) {
    throw new Error("Unable to load this institution's deals.");
  }

  const rows: unknown[] = data ?? [];
  const visibleRows = rows.slice(0, LP_DEALS_LIMIT);
  const deals = visibleRows.flatMap((row): LpDealDTO[] => {
    const parsed = lpDealRowSchema.safeParse(row);
    if (!parsed.success || !parsed.data.funds) return [];
    const { funds, deal_commitments: commitmentRows, ...dealColumns } = parsed.data;
    const deal = mapDealRow(dealColumns);
    if (!deal) return [];
    const shownRows = commitmentRows.slice(0, DEAL_DETAIL_LIST_LIMIT);
    const commitments = shownRows.flatMap((c) => {
      const mapped = mapDealCommitmentRow(c);
      return mapped ? [mapped] : [];
    });
    const ledgerComplete =
      commitmentRows.length <= DEAL_DETAIL_LIST_LIMIT && commitments.length === shownRows.length;
    return [
      { ...deal, fundName: funds.name, fundCurrency: funds.currency, commitments, ledgerComplete },
    ];
  });
  return {
    deals,
    truncated: rows.length > LP_DEALS_LIMIT,
    droppedRowCount: visibleRows.length - deals.length,
  };
}

export interface PipelineFundOptionDTO {
  id: string;
  name: string;
  currency: SupportedCurrency;
  status: FundStatus;
  targetSizeCents: number;
  hardCapCents: number | null;
}

export interface PipelineLpOptionDTO {
  id: string;
  name: string;
}

const dbCents = z.number().int().safe().positive();
const fundOptionRowSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  currency: supportedCurrencySchema,
  status: fundStatusSchema,
  target_size_cents: dbCents,
  hard_cap_cents: dbCents.nullable(),
});
const lpOptionRowSchema = z.object({ id: uuidSchema, name: z.string() });

const FUND_OPTION_COLUMNS = "id, name, currency, status, target_size_cents, hard_cap_cents";

function mapFundOptionRow(row: unknown): PipelineFundOptionDTO | null {
  const parsed = fundOptionRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    name: r.name,
    currency: r.currency,
    status: r.status,
    targetSizeCents: r.target_size_cents,
    hardCapCents: r.hard_cap_cents,
  };
}

/**
 * Fund picker for the create-deal dialog: first 200 funds by name (the paginated `listFunds`
 * is not suited to a picker). Callers filter by `status`. Empty for non-internal callers (RLS).
 */
export async function listPipelineFunds(organizationId: string): Promise<PipelineFundOptionDTO[]> {
  const org = uuidSchema.safeParse(organizationId);
  const verified = org.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !verified) return [];

  const { data, error } = await verified.supabase
    .from("funds")
    .select(FUND_OPTION_COLUMNS)
    .eq("organization_id", org.data)
    .order("name_key", { ascending: true })
    .order("id", { ascending: true })
    .limit(PICKER_LIMIT);
  if (error) {
    throw new Error("Unable to load funds.");
  }
  const rows: unknown[] = data ?? [];
  return rows.flatMap((row): PipelineFundOptionDTO[] => {
    const mapped = mapFundOptionRow(row);
    return mapped ? [mapped] : [];
  });
}

/**
 * One fund by organization and id (the deal detail page; not limited by the picker cap). Same
 * cookie-bound client and RLS as every reader: returns `null` when the id is invalid or no row
 * is visible (other tenant, `external_lp`, suspended); throws a generic error on a query failure
 * or a row that fails validation, so a broken row never renders as a guessed fund.
 */
export async function getPipelineFund(
  organizationId: string,
  fundId: string,
): Promise<PipelineFundOptionDTO | null> {
  const org = uuidSchema.safeParse(organizationId);
  const fund = uuidSchema.safeParse(fundId);
  const verified = org.success && fund.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !fund.success || !verified) return null;

  const { data, error } = await verified.supabase
    .from("funds")
    .select(FUND_OPTION_COLUMNS)
    .eq("organization_id", org.data)
    .eq("id", fund.data)
    .maybeSingle();
  if (error) {
    throw new Error("Unable to load the fund.");
  }
  if (data === null) return null;
  const mapped = mapFundOptionRow(data);
  if (!mapped) {
    throw new Error("Unable to load the fund.");
  }
  return mapped;
}

/** LP picker for the create-deal dialog: first 200 NON-archived institutions by name. */
export async function listPipelineLpOptions(organizationId: string): Promise<PipelineLpOptionDTO[]> {
  const org = uuidSchema.safeParse(organizationId);
  const verified = org.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !verified) return [];

  const { data, error } = await verified.supabase
    .from("lp_institutions")
    .select("id, name")
    .eq("organization_id", org.data)
    .is("archived_at", null)
    .order("name_key", { ascending: true })
    .order("id", { ascending: true })
    .limit(PICKER_LIMIT);
  if (error) {
    throw new Error("Unable to load institutions.");
  }
  const rows: unknown[] = data ?? [];
  return rows.flatMap((row): PipelineLpOptionDTO[] => {
    const parsed = lpOptionRowSchema.safeParse(row);
    return parsed.success ? [{ id: parsed.data.id, name: parsed.data.name }] : [];
  });
}
