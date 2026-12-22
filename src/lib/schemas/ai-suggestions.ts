import { z } from "zod";
import { communicationKindSchema, type CommunicationKind } from "@/lib/schemas/communications";
import { supportedCurrencySchema, type SupportedCurrency, uuidSchema } from "@/lib/schemas/common";
import { majorUnitsToCentsSchema } from "@/lib/schemas/crm";
import type { OrgMemberRole } from "@/lib/schemas/organizations";
import { type DealDTO, dealStageSchema, type DealStage, type PipelineErrorCode } from "@/lib/schemas/pipeline";

/**
 * Cycle 7 contracts: human-in-the-loop soft-circle suggestions. Pure module (safe to import
 * from Client Components). PostgreSQL (RPCs, RLS, triggers) is the authority.
 *
 * Money: the edited amount is submitted like every pipeline amount, as a major-units STRING
 * (`amount`, e.g. "2,500,000"), and parsed here to integer cents. DTO amounts are cents in
 * the fund currency.
 */

export const AI_EXTRACT_FUNCTION = "ai-extract";
export const REVIEW_PAGE_SIZE = 25;
export const COMMUNICATION_SUGGESTIONS_LIMIT = 50;
export const ANALYZABLE_DEALS_LIMIT = 100;
export const ANALYZABLE_DEAL_STAGES: readonly DealStage[] = ["prospect", "engaged", "soft_circle"];
export const ANALYZABLE_FUND_STATUSES = ["planning", "raising"] as const;

export const suggestionStatusSchema = z.enum(["pending", "approved", "dismissed", "superseded"]);
export type SuggestionStatus = z.infer<typeof suggestionStatusSchema>;

export const reviewStatusFilterSchema = z.enum(["pending", "resolved"]);
export type ReviewStatusFilter = z.infer<typeof reviewStatusFilterSchema>;
export const RESOLVED_SUGGESTION_STATUSES: readonly SuggestionStatus[] = [
  "approved",
  "dismissed",
  "superseded",
];

/** Kept as the database string: microsecond precision matters for the keyset cursor. */
const dbTimestamp = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/i,
    "Timestamp must include an explicit timezone",
  );

// -----------------------------------------------------------------------------
// Server Action inputs
// -----------------------------------------------------------------------------
export const analyzeCommunicationSchema = z.object({
  organizationId: uuidSchema,
  communicationId: uuidSchema,
  dealId: uuidSchema,
});
export type AnalyzeCommunicationInput = z.input<typeof analyzeCommunicationSchema>;

export const approveAiSuggestionSchema = z.object({
  organizationId: uuidSchema,
  suggestionId: uuidSchema,
  expectedDealVersion: z.number().int().positive().max(2147483647),
  amount: majorUnitsToCentsSchema,
});
export type ApproveAiSuggestionInput = z.input<typeof approveAiSuggestionSchema>;

export const dismissAiSuggestionSchema = z.object({
  organizationId: uuidSchema,
  suggestionId: uuidSchema,
});
export type DismissAiSuggestionInput = z.input<typeof dismissAiSuggestionSchema>;

// -----------------------------------------------------------------------------
// `ai-extract` and RPC results
// -----------------------------------------------------------------------------
export const aiExtractResponseSchema = z.discriminatedUnion("outcome", [
  z.object({ success: z.literal(true), outcome: z.literal("created"), suggestionId: uuidSchema, status: suggestionStatusSchema }),
  z.object({ success: z.literal(true), outcome: z.literal("existing"), suggestionId: uuidSchema, status: suggestionStatusSchema }),
  z.object({ success: z.literal(true), outcome: z.literal("no_commitment_found") }),
]);

export const aiExtractErrorResponseSchema = z.object({
  success: z.literal(false),
  code: z.string().regex(/^[A-Z_]{1,64}$/),
});

export const approveSuggestionRpcSchema = z.object({
  suggestion: z.object({
    id: uuidSchema,
    status: z.literal("approved"),
    final_amount_cents: z.number().int().safe().positive(),
  }),
  deal: z.unknown(),
  edited: z.boolean(),
  replayed: z.boolean(),
});

export const dismissSuggestionRpcSchema = z.object({
  suggestion: z.object({ id: uuidSchema, status: z.literal("dismissed") }),
  replayed: z.boolean(),
});

export interface AnalyzeCommunicationResult {
  outcome: "created" | "existing" | "no_commitment_found";
  suggestionId: string | null;
}

export interface ApproveAiSuggestionResult {
  edited: boolean;
  replayed: boolean;
  finalAmountCents: number;
  deal: DealDTO;
}

export interface DismissAiSuggestionResult {
  replayed: boolean;
}

export type AiSuggestionErrorCode =
  | PipelineErrorCode
  | "ALREADY_DECIDED"
  | "SOURCE_CHANGED"
  | "NO_SOURCE_TEXT"
  | "INPUT_TOO_LARGE"
  | "RATE_LIMITED"
  | "CURRENCY_MISMATCH"
  | "AI_BLOCKED"
  | "AI_TRUNCATED"
  | "AI_INVALID_OUTPUT"
  | "AI_TIMEOUT"
  | "AI_BUSY"
  | "AI_UNAVAILABLE"
  | "NOT_CONFIGURED";

// -----------------------------------------------------------------------------
// Database row schemas
// -----------------------------------------------------------------------------
const centsRow = z.number().int().safe().positive();

export const reviewSuggestionRowSchema = z.object({
  id: uuidSchema,
  status: suggestionStatusSchema,
  proposed_amount_cents: centsRow,
  final_amount_cents: centsRow.nullable(),
  currency: supportedCurrencySchema,
  evidence_quote: z.string().nullable(),
  model: z.string(),
  created_at: dbTimestamp,
  decided_at: dbTimestamp.nullable(),
  decided_by: uuidSchema.nullable(),
  communications: z.object({
    id: uuidSchema,
    kind: communicationKindSchema,
    subject: z.string().nullable(),
    occurred_at: dbTimestamp.nullable(),
  }),
  deals: z.object({
    id: uuidSchema,
    stage: dealStageSchema,
    open_amount_cents: centsRow.nullable(),
    row_version: z.number().int().positive(),
    fund_id: uuidSchema,
    lp_institution_id: uuidSchema,
    funds: z.object({ name: z.string() }),
    lp_institutions: z.object({ name: z.string() }),
  }),
});

/** Constraint names are the composite foreign keys declared in the migrations. */
export const REVIEW_SUGGESTION_SELECT =
  "id, status, proposed_amount_cents, final_amount_cents, currency, evidence_quote, model, created_at, decided_at, decided_by, " +
  "communications!ai_suggestions_communication_fk(id, kind, subject, occurred_at), " +
  "deals!ai_suggestions_deal_fk(id, stage, open_amount_cents, row_version, fund_id, lp_institution_id, " +
  "funds!deals_fund_fk(name), lp_institutions!deals_lp_institution_fk(name))";

export const analyzableDealRowSchema = z.object({
  id: uuidSchema,
  stage: dealStageSchema,
  open_amount_cents: centsRow.nullable(),
  funds: z.object({ name: z.string(), currency: supportedCurrencySchema }),
  lp_institutions: z.object({ name: z.string() }),
});

export const ANALYZABLE_DEAL_SELECT =
  "id, stage, open_amount_cents, funds!deals_fund_fk!inner(name, currency, status), " +
  "lp_institutions!deals_lp_institution_fk!inner(name, archived_at)";

// -----------------------------------------------------------------------------
// DTOs
// -----------------------------------------------------------------------------
export interface ReviewSuggestionDTO {
  id: string;
  status: SuggestionStatus;
  proposedAmountCents: number;
  finalAmountCents: number | null;
  currency: SupportedCurrency;
  /** `null` once the source communication changed or was deleted. */
  evidenceQuote: string | null;
  model: string;
  createdAt: string;
  decidedAt: string | null;
  /** `null` while undecided, or when the decider has no display name / left the workspace. */
  decidedByName: string | null;
  communication: {
    id: string;
    kind: CommunicationKind;
    subject: string | null;
    occurredAt: string | null;
  };
  deal: {
    id: string;
    stage: DealStage;
    openAmountCents: number | null;
    rowVersion: number;
    fundId: string;
    fundName: string;
    institutionId: string;
    institutionName: string;
  };
}

export interface AnalyzableDealDTO {
  id: string;
  fundName: string;
  institutionName: string;
  stage: DealStage;
  openAmountCents: number | null;
  currency: SupportedCurrency;
}

export function mapReviewSuggestionRow(
  row: unknown,
  decidedByNames: ReadonlyMap<string, string> = new Map(),
): ReviewSuggestionDTO | null {
  const parsed = reviewSuggestionRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    status: r.status,
    proposedAmountCents: r.proposed_amount_cents,
    finalAmountCents: r.final_amount_cents,
    currency: r.currency,
    evidenceQuote: r.evidence_quote,
    model: r.model,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    decidedByName: r.decided_by ? (decidedByNames.get(r.decided_by) ?? null) : null,
    communication: {
      id: r.communications.id,
      kind: r.communications.kind,
      subject: r.communications.subject,
      occurredAt: r.communications.occurred_at,
    },
    deal: {
      id: r.deals.id,
      stage: r.deals.stage,
      openAmountCents: r.deals.open_amount_cents,
      rowVersion: r.deals.row_version,
      fundId: r.deals.fund_id,
      fundName: r.deals.funds.name,
      institutionId: r.deals.lp_institution_id,
      institutionName: r.deals.lp_institutions.name,
    },
  };
}

export function mapAnalyzableDealRow(row: unknown): AnalyzableDealDTO | null {
  const parsed = analyzableDealRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    fundName: r.funds.name,
    institutionName: r.lp_institutions.name,
    stage: r.stage,
    openAmountCents: r.open_amount_cents,
    currency: r.funds.currency,
  };
}

// -----------------------------------------------------------------------------
// Keyset cursor (newest first)
// -----------------------------------------------------------------------------
export const reviewCursorSchema = z.object({
  createdAt: dbTimestamp,
  id: uuidSchema,
});
export type ReviewCursor = z.infer<typeof reviewCursorSchema>;

export function formatReviewCursor(cursor: ReviewCursor): string {
  return `${cursor.createdAt}_${cursor.id}`;
}

/** `null` for a missing or malformed value (the caller then shows the first page). */
export function parseReviewCursor(value: unknown): ReviewCursor | null {
  if (typeof value !== "string" || value.length > 100) return null;
  const separator = value.lastIndexOf("_");
  if (separator < 0) return null;
  // A query string may turn the "+" of an offset into a space.
  const createdAt = value.slice(0, separator).replace(/ (?=\d{2}(:?\d{2})?$)/, "+");
  const parsed = reviewCursorSchema.safeParse({ createdAt, id: value.slice(separator + 1) });
  return parsed.success ? parsed.data : null;
}

// -----------------------------------------------------------------------------
// Capabilities (UI affordances only; the database remains the authority)
// -----------------------------------------------------------------------------
export interface ReviewCapabilitiesDTO {
  canView: boolean;
  canDecide: boolean;
  canAnalyze: boolean;
  isReadOnlySandbox: boolean;
}

export function deriveReviewCapabilities(input: {
  role: OrgMemberRole | null;
  isSandbox: boolean;
}): ReviewCapabilitiesDTO {
  const isInternal = input.role === "owner" || input.role === "admin" || input.role === "deal_lead";
  const writable = isInternal && !input.isSandbox;
  return {
    canView: isInternal,
    canDecide: writable,
    canAnalyze: writable,
    isReadOnlySandbox: input.isSandbox,
  };
}
