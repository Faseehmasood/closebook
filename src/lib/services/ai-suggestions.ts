import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AI_EXTRACT_FUNCTION,
  aiExtractErrorResponseSchema,
  type AiSuggestionErrorCode,
  type AnalyzableDealDTO,
  ANALYZABLE_DEAL_SELECT,
  ANALYZABLE_DEAL_STAGES,
  ANALYZABLE_DEALS_LIMIT,
  ANALYZABLE_FUND_STATUSES,
  type AnalyzeCommunicationInput,
  COMMUNICATION_SUGGESTIONS_LIMIT,
  mapAnalyzableDealRow,
  mapReviewSuggestionRow,
  RESOLVED_SUGGESTION_STATUSES,
  REVIEW_PAGE_SIZE,
  REVIEW_SUGGESTION_SELECT,
  type ReviewCursor,
  reviewCursorSchema,
  reviewStatusFilterSchema,
  type ReviewStatusFilter,
  type ReviewSuggestionDTO,
} from "@/lib/schemas/ai-suggestions";
import { type ActionResult, uuidSchema } from "@/lib/schemas/common";
import {
  mapPipelineDatabaseError,
  PIPELINE_ERROR_MESSAGES,
  revalidatePipeline,
} from "@/lib/services/pipeline-mutations";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

/**
 * Cycle 7 suggestion readers and action plumbing. Cookie-bound client only, so RLS and the
 * RPCs are the authority. Raw database / Edge Function text never leaves this module.
 */

export type AiSuggestionFailure = Extract<ActionResult<never>, { success: false }>;

export const AI_SUGGESTION_ERROR_MESSAGES: Record<AiSuggestionErrorCode, string> = {
  ...PIPELINE_ERROR_MESSAGES,
  NOT_FOUND: "This item no longer exists or you no longer have access to it.",
  INVALID_TRANSITION:
    "This change cannot be applied: the deal must be in Prospect, Engaged or Soft circle, or the deal is already at this amount.",
  FUND_NOT_RAISING: "This fund is not open for pipeline changes.",
  ALREADY_DECIDED: "Someone has already reviewed this suggestion. Refresh to see the latest.",
  SOURCE_CHANGED:
    "The email or meeting behind this suggestion has changed. Refresh and analyze it again.",
  NO_SOURCE_TEXT: "There is no text to analyze in this email or meeting.",
  INPUT_TOO_LARGE: "This email or meeting is too long to analyze.",
  RATE_LIMITED: "Your workspace has reached today's analysis limit. Please try again tomorrow.",
  CURRENCY_MISMATCH:
    "The amount mentioned is in a different currency from the fund, so no suggestion was made.",
  AI_BLOCKED: "The AI service declined to analyze this text.",
  AI_TRUNCATED: "The analysis was cut short. Please try again.",
  AI_INVALID_OUTPUT: "The analysis did not produce a reliable result. Please try again.",
  AI_TIMEOUT: "The analysis took too long. Please try again.",
  AI_BUSY: "The AI service is busy. Please try again in a moment.",
  AI_UNAVAILABLE: "The AI service is currently unavailable. Please try again later.",
  NOT_CONFIGURED: "AI analysis has not been set up for this workspace yet.",
};

export function aiSuggestionFailure(code: AiSuggestionErrorCode): AiSuggestionFailure {
  return { success: false, error: AI_SUGGESTION_ERROR_MESSAGES[code], code };
}

/** Maps an approve / dismiss RPC error. A prefix is trusted only with its own SQLSTATE. */
export function mapAiSuggestionDatabaseError(error: {
  code?: string;
  message?: string;
}): AiSuggestionErrorCode {
  if (error.code === "P0001") {
    if (error.message?.startsWith("ALREADY_DECIDED:")) return "ALREADY_DECIDED";
    if (error.message?.startsWith("SOURCE_CHANGED:")) return "SOURCE_CHANGED";
  }
  if (error.code === "PGRST301" || error.code === "PGRST302" || error.code === "PGRST303") {
    return "UNAUTHENTICATED";
  }
  return mapPipelineDatabaseError(error);
}

const EDGE_ERROR_CODES: ReadonlySet<string> = new Set<AiSuggestionErrorCode>([
  "UNAUTHENTICATED",
  "VALIDATION_ERROR",
  "FORBIDDEN",
  "NOT_FOUND",
  "SANDBOX_LOCKED",
  "ARCHIVED_RECORD",
  "FUND_NOT_RAISING",
  "INVALID_TRANSITION",
  "NO_SOURCE_TEXT",
  "INPUT_TOO_LARGE",
  "RATE_LIMITED",
  "SOURCE_CHANGED",
  "CURRENCY_MISMATCH",
  "AI_BLOCKED",
  "AI_TRUNCATED",
  "AI_INVALID_OUTPUT",
  "AI_TIMEOUT",
  "AI_BUSY",
  "AI_UNAVAILABLE",
  "NOT_CONFIGURED",
  "OPERATION_FAILED",
]);

function isEdgeErrorCode(code: string): code is AiSuggestionErrorCode {
  return EDGE_ERROR_CODES.has(code);
}

async function mapEdgeFunctionError(error: unknown): Promise<AiSuggestionErrorCode> {
  const context = z.object({ context: z.instanceof(Response) }).safeParse(error);
  if (!context.success) return "OPERATION_FAILED";
  let body: unknown;
  try {
    body = await context.data.context.clone().json();
  } catch {
    return "OPERATION_FAILED";
  }
  const parsed = aiExtractErrorResponseSchema.safeParse(body);
  return parsed.success && isEdgeErrorCode(parsed.data.code) ? parsed.data.code : "OPERATION_FAILED";
}

/** Invokes `ai-extract` with the caller's own JWT. Only the three ids are sent. */
export async function invokeAiExtract(
  supabase: SupabaseClient,
  { organizationId, communicationId, dealId }: AnalyzeCommunicationInput,
): Promise<{ ok: true; data: unknown } | { ok: false; code: AiSuggestionErrorCode }> {
  let result: { data: unknown; error: unknown };
  try {
    result = await supabase.functions.invoke(AI_EXTRACT_FUNCTION, {
      body: { organizationId, communicationId, dealId },
    });
  } catch {
    return { ok: false, code: "OPERATION_FAILED" };
  }
  if (result.error) return { ok: false, code: await mapEdgeFunctionError(result.error) };
  return { ok: true, data: result.data };
}

export function revalidateAiSuggestions(): void {
  revalidatePipeline();
  try {
    revalidatePath("/app/[orgSlug]/review", "layout");
    revalidatePath("/app/[orgSlug]/communications", "layout");
    revalidatePath("/app/[orgSlug]/lps", "layout");
    revalidatePath("/app/[orgSlug]", "page");
  } catch {
    // Safe no-op when invoked outside a Next.js request context (isolated Vitest runs)
  }
}

// -----------------------------------------------------------------------------
// Readers
// -----------------------------------------------------------------------------
const SUGGESTIONS_LOAD_ERROR = "Unable to load suggestions.";
const DEALS_LOAD_ERROR = "Unable to load the deals for this communication.";

export interface ReviewSuggestionPage {
  items: ReviewSuggestionDTO[];
  /** Pass back as `cursor` for older items; `null` on the last page. */
  nextCursor: ReviewCursor | null;
  /** Rows that failed validation and were left out. */
  droppedRowCount: number;
}

export interface CommunicationSuggestionList {
  items: ReviewSuggestionDTO[];
  droppedRowCount: number;
  /** More rows exist than were returned. */
  truncated: boolean;
}

export interface AnalyzableDealList {
  deals: AnalyzableDealDTO[];
  droppedRowCount: number;
  truncated: boolean;
}

const deciderSchema = z.object({ decided_by: uuidSchema });
const memberNameSchema = z.object({ user_id: uuidSchema, display_name: z.string().min(1) });

/** Maps rows and resolves decider names with ONE batched membership query. */
async function mapSuggestionRows(
  supabase: SupabaseClient,
  organizationId: string,
  rows: unknown[],
): Promise<{ items: ReviewSuggestionDTO[]; droppedRowCount: number }> {
  const deciderIds = [
    ...new Set(
      rows.flatMap((row) => {
        const parsed = deciderSchema.safeParse(row);
        return parsed.success ? [parsed.data.decided_by] : [];
      }),
    ),
  ];

  const names = new Map<string, string>();
  if (deciderIds.length > 0) {
    const members = await supabase
      .from("organization_members")
      .select("user_id, display_name")
      .eq("organization_id", organizationId)
      .in("user_id", deciderIds)
      .limit(deciderIds.length);
    if (members.error) throw new Error(SUGGESTIONS_LOAD_ERROR);
    for (const row of (members.data ?? []) as unknown[]) {
      const parsed = memberNameSchema.safeParse(row);
      if (parsed.success) names.set(parsed.data.user_id, parsed.data.display_name);
    }
  }

  const items = rows.flatMap((row) => {
    const mapped = mapReviewSuggestionRow(row, names);
    return mapped ? [mapped] : [];
  });
  return { items, droppedRowCount: rows.length - items.length };
}

/** One page of the review queue, newest first. Unverifiable requests and query errors throw. */
export async function listReviewSuggestions(input: {
  organizationId: string;
  status: ReviewStatusFilter;
  cursor?: ReviewCursor | null;
}): Promise<ReviewSuggestionPage> {
  const org = uuidSchema.safeParse(input.organizationId);
  const status = reviewStatusFilterSchema.safeParse(input.status);
  const verified = org.success && status.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !status.success || !verified) throw new Error(SUGGESTIONS_LOAD_ERROR);

  let query = verified.supabase
    .from("ai_suggestions")
    .select(REVIEW_SUGGESTION_SELECT)
    .eq("organization_id", org.data);
  query =
    status.data === "pending"
      ? query.eq("status", "pending")
      : query.in("status", [...RESOLVED_SUGGESTION_STATUSES]);

  // Both values are schema-validated (timestamp / UUID) before they enter the filter string.
  const before = reviewCursorSchema.safeParse(input.cursor);
  if (before.success) {
    const { createdAt, id } = before.data;
    query = query.or(`created_at.lt."${createdAt}",and(created_at.eq."${createdAt}",id.lt.${id})`);
  }

  const { data, error } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(REVIEW_PAGE_SIZE + 1);
  if (error || !Array.isArray(data)) throw new Error(SUGGESTIONS_LOAD_ERROR);

  const rows: unknown[] = data;
  const page = rows.slice(0, REVIEW_PAGE_SIZE);
  let nextCursor: ReviewCursor | null = null;
  if (rows.length > REVIEW_PAGE_SIZE) {
    // Taken from the raw row, so a row dropped by validation cannot stall pagination.
    const last = z.object({ id: z.unknown(), created_at: z.unknown() }).safeParse(page[page.length - 1]);
    const parsed = reviewCursorSchema.safeParse(
      last.success ? { id: last.data.id, createdAt: last.data.created_at } : null,
    );
    nextCursor = parsed.success ? parsed.data : null;
  }
  return { ...(await mapSuggestionRows(verified.supabase, org.data, page)), nextCursor };
}

/**
 * Pending count for the navigation badge. `null` means unknown (render no number), never a
 * stand-in zero.
 */
export async function countPendingSuggestions(organizationId: string): Promise<number | null> {
  const org = uuidSchema.safeParse(organizationId);
  if (!org.success) return null;
  try {
    const verified = await getVerifiedRequestAuth();
    if (!verified) return null;
    const { count, error } = await verified.supabase
      .from("ai_suggestions")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org.data)
      .eq("status", "pending");
    return error ? null : count;
  } catch {
    return null;
  }
}

/** Every suggestion of one communication (any status), newest first. */
export async function listSuggestionsForCommunication(
  organizationId: string,
  communicationId: string,
): Promise<CommunicationSuggestionList> {
  const org = uuidSchema.safeParse(organizationId);
  const communication = uuidSchema.safeParse(communicationId);
  const verified = org.success && communication.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !communication.success || !verified) throw new Error(SUGGESTIONS_LOAD_ERROR);

  const { data, error } = await verified.supabase
    .from("ai_suggestions")
    .select(REVIEW_SUGGESTION_SELECT)
    .eq("organization_id", org.data)
    .eq("communication_id", communication.data)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(COMMUNICATION_SUGGESTIONS_LIMIT + 1);
  if (error || !Array.isArray(data)) throw new Error(SUGGESTIONS_LOAD_ERROR);

  const rows: unknown[] = data;
  return {
    ...(await mapSuggestionRows(verified.supabase, org.data, rows.slice(0, COMMUNICATION_SUGGESTIONS_LIMIT))),
    truncated: rows.length > COMMUNICATION_SUGGESTIONS_LIMIT,
  };
}

const participantInstitutionsSchema = z.object({
  communication_participants: z.array(z.object({ lp_institution_id: uuidSchema.nullable() })),
});

/**
 * Deals the user may pick when analyzing a communication. A communication the caller cannot
 * see yields an empty list; unverifiable requests and query errors throw.
 */
export async function listAnalyzableDeals(
  organizationId: string,
  communicationId: string,
): Promise<AnalyzableDealList> {
  const org = uuidSchema.safeParse(organizationId);
  const communication = uuidSchema.safeParse(communicationId);
  const verified = org.success && communication.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !communication.success || !verified) throw new Error(DEALS_LOAD_ERROR);
  const empty: AnalyzableDealList = { deals: [], droppedRowCount: 0, truncated: false };

  const source = await verified.supabase
    .from("communications")
    .select("id, communication_participants!communication_participants_communication_fk(lp_institution_id)")
    .eq("organization_id", org.data)
    .eq("id", communication.data)
    .is("deleted_at", null)
    .maybeSingle();
  if (source.error) throw new Error(DEALS_LOAD_ERROR);
  if (!source.data) return empty;
  const participants = participantInstitutionsSchema.safeParse(source.data);
  if (!participants.success) throw new Error(DEALS_LOAD_ERROR);

  const institutionIds = [
    ...new Set(
      participants.data.communication_participants.flatMap((p) =>
        p.lp_institution_id ? [p.lp_institution_id] : [],
      ),
    ),
  ];
  if (institutionIds.length === 0) return empty;

  const { data, error } = await verified.supabase
    .from("deals")
    .select(ANALYZABLE_DEAL_SELECT)
    .eq("organization_id", org.data)
    .in("lp_institution_id", institutionIds)
    .in("stage", [...ANALYZABLE_DEAL_STAGES])
    .in("funds.status", [...ANALYZABLE_FUND_STATUSES])
    .is("lp_institutions.archived_at", null)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(ANALYZABLE_DEALS_LIMIT + 1);
  if (error || !Array.isArray(data)) throw new Error(DEALS_LOAD_ERROR);

  const rows: unknown[] = data;
  const visible = rows.slice(0, ANALYZABLE_DEALS_LIMIT);
  const deals = visible.flatMap((row) => {
    const mapped = mapAnalyzableDealRow(row);
    return mapped ? [mapped] : [];
  });
  return {
    deals,
    droppedRowCount: visible.length - deals.length,
    truncated: rows.length > ANALYZABLE_DEALS_LIMIT,
  };
}
