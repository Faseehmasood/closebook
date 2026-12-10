import { z } from "zod";
import { type SupportedCurrency, supportedCurrencySchema, uuidSchema } from "@/lib/schemas/common";
import { type FundStatus, majorUnitsToCentsSchema } from "@/lib/schemas/crm";
import { explicitTimezoneTimestampSchema, type OrgMemberRole } from "@/lib/schemas/organizations";

/**
 * Cycle 4 contracts: capital formation pipeline, closed-money ledger and fund summary.
 * Pure module (safe to import from Client Components). Enum order mirrors PostgreSQL.
 *
 * Money: amounts carry NO currency of their own; they are in the parent fund's currency.
 * Integer cents, `> 0`, `<= 2^53 - 1`.
 */

// -----------------------------------------------------------------------------
// Enums
// -----------------------------------------------------------------------------
export const dealStageSchema = z.enum([
  "prospect",
  "engaged",
  "soft_circle",
  "hard_circle",
  "closed",
  "declined",
]);
export type DealStage = z.infer<typeof dealStageSchema>;

/** `closed` is never a manual target: a deal closes only by recording a close. */
export const dealMoveTargetStageSchema = z.enum([
  "prospect",
  "engaged",
  "soft_circle",
  "hard_circle",
  "declined",
]);
export type DealMoveTargetStage = z.infer<typeof dealMoveTargetStageSchema>;

export const dealEventTypeSchema = z.enum([
  "created",
  "stage_changed",
  "amount_changed",
  "close_recorded",
  "commitment_voided",
  "released",
]);
export type DealEventType = z.infer<typeof dealEventTypeSchema>;

/** Stages that carry an open (not yet closed) amount. */
export const AMOUNT_STAGES: readonly DealStage[] = ["soft_circle", "hard_circle"];

export const MAX_CLOSE_NUMBER = 20;

// -----------------------------------------------------------------------------
// Field schemas
// -----------------------------------------------------------------------------
const rowVersionSchema = z.number().int().positive().max(2147483647);

const dbCentsSchema = z.number().int().safe().positive();

/** Blank / omitted / null amount means "no amount". */
const optionalAmountSchema = z.preprocess(
  (value) =>
    value === undefined || value === null || (typeof value === "string" && value.trim() === "")
      ? null
      : value,
  majorUnitsToCentsSchema.nullable(),
);

const MIN_CLOSED_ON = "1990-01-01";
const MAX_CLOSED_ON = "2100-12-31";

/** Strict calendar date `YYYY-MM-DD` (rejects 2026-02-30, timestamps and out-of-range years). */
export function isStrictIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  const roundTrips =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return roundTrips && value >= MIN_CLOSED_ON && value <= MAX_CLOSED_ON;
}

const closedOnSchema = z
  .string({ required_error: "Close date is required" })
  .refine(isStrictIsoDate, "Enter a valid date as YYYY-MM-DD");

const closeNumberSchema = z
  .union([z.number(), z.string().trim().regex(/^\d{1,2}$/, "Close number must be 1 to 20")], {
    errorMap: () => ({ message: "Close number must be 1 to 20" }),
  })
  .transform((value) => Number(value))
  .pipe(
    z
      .number()
      .int("Close number must be 1 to 20")
      .min(1, "Close number must be 1 to 20")
      .max(MAX_CLOSE_NUMBER, "Close number must be 1 to 20"),
  );

const voidReasonSchema = z
  .string({ required_error: "A reason is required" })
  .trim()
  .min(3, "Reason must be at least 3 characters")
  .max(300, "Reason must be at most 300 characters");

// -----------------------------------------------------------------------------
// Action input schemas
// -----------------------------------------------------------------------------
export const createDealSchema = z.object({
  organizationId: uuidSchema,
  fundId: uuidSchema,
  lpInstitutionId: uuidSchema,
});
export type CreateDealInput = z.input<typeof createDealSchema>;

export const moveDealStageSchema = z
  .object({
    organizationId: uuidSchema,
    dealId: uuidSchema,
    expectedRowVersion: rowVersionSchema,
    toStage: dealMoveTargetStageSchema,
    openAmount: optionalAmountSchema,
  })
  .superRefine((value, ctx) => {
    const needsAmount = value.toStage === "soft_circle" || value.toStage === "hard_circle";
    if (needsAmount && value.openAmount === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["openAmount"],
        message: "An amount is required for soft-circle and hard-circle",
      });
    }
    if (!needsAmount && value.openAmount !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["openAmount"],
        message: "Only soft-circle and hard-circle deals carry an amount",
      });
    }
  });
export type MoveDealStageInput = z.input<typeof moveDealStageSchema>;

export const recordDealCloseSchema = z.object({
  organizationId: uuidSchema,
  dealId: uuidSchema,
  expectedRowVersion: rowVersionSchema,
  amount: majorUnitsToCentsSchema,
  closeNumber: closeNumberSchema,
  closedOn: closedOnSchema,
  /**
   * Phase 2 UI: reuse the SAME clientRequestId for retries of ONE close submission (double
   * click / network retry); generate a FRESH clientRequestId for every new close; on
   * replayed=true check commitment.voidedAt and show the voided state, never "closed".
   */
  clientRequestId: uuidSchema,
});
export type RecordDealCloseInput = z.input<typeof recordDealCloseSchema>;

export const voidDealCommitmentSchema = z.object({
  organizationId: uuidSchema,
  commitmentId: uuidSchema,
  reason: voidReasonSchema,
});
export type VoidDealCommitmentInput = z.input<typeof voidDealCommitmentSchema>;

export const releaseDealOpenAmountSchema = z.object({
  organizationId: uuidSchema,
  dealId: uuidSchema,
  expectedRowVersion: rowVersionSchema,
});
export type ReleaseDealOpenAmountInput = z.input<typeof releaseDealOpenAmountSchema>;

// -----------------------------------------------------------------------------
// Database row schemas
// -----------------------------------------------------------------------------
export const dealRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  fund_id: uuidSchema,
  lp_institution_id: uuidSchema,
  stage: dealStageSchema,
  open_amount_cents: dbCentsSchema.nullable(),
  row_version: rowVersionSchema,
  created_at: explicitTimezoneTimestampSchema,
  updated_at: explicitTimezoneTimestampSchema,
});

export const dealCommitmentRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  deal_id: uuidSchema,
  fund_id: uuidSchema,
  amount_cents: dbCentsSchema,
  close_number: z.number().int().min(1).max(MAX_CLOSE_NUMBER),
  closed_on: z.string().refine(isStrictIsoDate),
  voided_at: explicitTimezoneTimestampSchema.nullable(),
  void_reason: z.string().nullable(),
  created_at: explicitTimezoneTimestampSchema,
});

export const dealStageEventRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  deal_id: uuidSchema,
  event_type: dealEventTypeSchema,
  from_stage: dealStageSchema.nullable(),
  to_stage: dealStageSchema.nullable(),
  from_open_cents: dbCentsSchema.nullable(),
  to_open_cents: dbCentsSchema.nullable(),
  commitment_id: uuidSchema.nullable(),
  actor_user_id: uuidSchema.nullable(),
  created_at: explicitTimezoneTimestampSchema,
});

export const DEAL_COLUMNS =
  "id, organization_id, fund_id, lp_institution_id, stage, open_amount_cents, row_version, created_at, updated_at";
export const DEAL_COMMITMENT_COLUMNS =
  "id, organization_id, deal_id, fund_id, amount_cents, close_number, closed_on, voided_at, void_reason, created_at";
export const DEAL_STAGE_EVENT_COLUMNS =
  "id, organization_id, deal_id, event_type, from_stage, to_stage, from_open_cents, to_open_cents, commitment_id, actor_user_id, created_at";

/** Shape returned by every mutation RPC. */
export const pipelineRpcResultSchema = z.object({
  deal: dealRowSchema,
  commitment: dealCommitmentRowSchema.nullable(),
  replayed: z.boolean(),
});

const nonNegativeCentsSchema = z.number().int().safe().nonnegative();

export const fundPipelineSummaryRowSchema = z.object({
  currency: supportedCurrencySchema,
  target_size_cents: dbCentsSchema,
  hard_cap_cents: dbCentsSchema.nullable(),
  soft_total_cents: nonNegativeCentsSchema,
  hard_total_cents: nonNegativeCentsSchema,
  closed_total_cents: nonNegativeCentsSchema,
  closes: z.array(
    z.object({
      close_number: z.number().int().min(1).max(MAX_CLOSE_NUMBER),
      total_cents: dbCentsSchema,
      commitment_count: z.number().int().positive(),
    }),
  ),
  deal_counts: z.object({
    prospect: z.number().int().nonnegative(),
    engaged: z.number().int().nonnegative(),
    soft_circle: z.number().int().nonnegative(),
    hard_circle: z.number().int().nonnegative(),
    closed: z.number().int().nonnegative(),
    declined: z.number().int().nonnegative(),
  }),
});

// -----------------------------------------------------------------------------
// DTOs
// -----------------------------------------------------------------------------
export interface DealDTO {
  id: string;
  organizationId: string;
  fundId: string;
  lpInstitutionId: string;
  stage: DealStage;
  /** Not-yet-closed amount in the fund currency; `null` outside soft/hard circle. */
  openAmountCents: number | null;
  rowVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface DealCommitmentDTO {
  id: string;
  organizationId: string;
  dealId: string;
  fundId: string;
  amountCents: number;
  closeNumber: number;
  /** `YYYY-MM-DD`. */
  closedOn: string;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export interface DealStageEventDTO {
  id: string;
  organizationId: string;
  dealId: string;
  eventType: DealEventType;
  fromStage: DealStage | null;
  toStage: DealStage | null;
  fromOpenCents: number | null;
  toOpenCents: number | null;
  commitmentId: string | null;
  actorUserId: string | null;
  createdAt: string;
}

export interface PipelineMutationDTO {
  deal: DealDTO;
  commitment: DealCommitmentDTO | null;
  /**
   * `true` when a retried close returned the stored result instead of writing again.
   * A replay can return a commitment that was voided since: check `commitment.voidedAt`
   * and show the voided state, never "closed". A replay never changes anything.
   */
  replayed: boolean;
}

export interface FundPipelineSummaryDTO {
  currency: SupportedCurrency;
  targetSizeCents: number;
  hardCapCents: number | null;
  /** Soft-circle open amounts. Disjoint from `hardTotalCents` and `closedTotalCents`. */
  softTotalCents: number;
  /** REMAINING open amounts of hard-circle deals (closed money is not counted here). */
  hardTotalCents: number;
  /** Live (non-voided) ledger money. */
  closedTotalCents: number;
  closes: { closeNumber: number; totalCents: number; commitmentCount: number }[];
  dealCounts: Record<DealStage, number>;
}

export function mapDealRow(row: unknown): DealDTO | null {
  const parsed = dealRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    fundId: r.fund_id,
    lpInstitutionId: r.lp_institution_id,
    stage: r.stage,
    openAmountCents: r.open_amount_cents,
    rowVersion: r.row_version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function mapDealCommitmentRow(row: unknown): DealCommitmentDTO | null {
  const parsed = dealCommitmentRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    dealId: r.deal_id,
    fundId: r.fund_id,
    amountCents: r.amount_cents,
    closeNumber: r.close_number,
    closedOn: r.closed_on,
    voidedAt: r.voided_at,
    voidReason: r.void_reason,
    createdAt: r.created_at,
  };
}

export function mapDealStageEventRow(row: unknown): DealStageEventDTO | null {
  const parsed = dealStageEventRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    dealId: r.deal_id,
    eventType: r.event_type,
    fromStage: r.from_stage,
    toStage: r.to_stage,
    fromOpenCents: r.from_open_cents,
    toOpenCents: r.to_open_cents,
    commitmentId: r.commitment_id,
    actorUserId: r.actor_user_id,
    createdAt: r.created_at,
  };
}

export function mapPipelineRpcResult(raw: unknown): PipelineMutationDTO | null {
  const parsed = pipelineRpcResultSchema.safeParse(raw);
  if (!parsed.success) return null;
  const deal = mapDealRow(parsed.data.deal);
  const commitment = parsed.data.commitment ? mapDealCommitmentRow(parsed.data.commitment) : null;
  if (!deal || (parsed.data.commitment && !commitment)) return null;
  return { deal, commitment, replayed: parsed.data.replayed };
}

export function mapFundPipelineSummary(raw: unknown): FundPipelineSummaryDTO | null {
  const parsed = fundPipelineSummaryRowSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    currency: r.currency,
    targetSizeCents: r.target_size_cents,
    hardCapCents: r.hard_cap_cents,
    softTotalCents: r.soft_total_cents,
    hardTotalCents: r.hard_total_cents,
    closedTotalCents: r.closed_total_cents,
    closes: r.closes.map((c) => ({
      closeNumber: c.close_number,
      totalCents: c.total_cents,
      commitmentCount: c.commitment_count,
    })),
    dealCounts: r.deal_counts,
  };
}

// -----------------------------------------------------------------------------
// Capabilities & error codes
// -----------------------------------------------------------------------------
export interface PipelineCapabilitiesDTO {
  /** false for `external_lp`: render the access-restricted state. */
  canViewPipeline: boolean;
  canCreateDeal: boolean;
  canMoveDeal: boolean;
  /**
   * Owner/admin only, while the fund is `planning` or `raising`: moving a `closed` deal
   * back to `hard_circle`. A deal lead can move every OTHER deal but gets FORBIDDEN here
   * (the UI should hide the reopen action on closed deals when this is false).
   */
  canReopenClosedDeal: boolean;
  /** Owner/admin only, and only while the fund is `raising`. */
  canRecordClose: boolean;
  /** Owner/admin only, and only while the fund is `raising`. */
  canVoidCommitment: boolean;
  /** Owner/admin only, while the fund is `planning` or `raising`. */
  canReleaseOpenAmount: boolean;
  isReadOnlySandbox: boolean;
}

/** UI affordances only; the RPCs, grants, RLS and triggers remain the authority. */
export function derivePipelineCapabilities(input: {
  role: OrgMemberRole;
  isSandbox: boolean;
  fundStatus: FundStatus;
}): PipelineCapabilitiesDTO {
  const isManager = input.role === "owner" || input.role === "admin";
  const isInternal = isManager || input.role === "deal_lead";
  const writable = !input.isSandbox;
  const open = input.fundStatus === "planning" || input.fundStatus === "raising";
  const raising = input.fundStatus === "raising";
  return {
    canViewPipeline: isInternal,
    canCreateDeal: writable && isInternal && open,
    canMoveDeal: writable && isInternal && open,
    canReopenClosedDeal: writable && isManager && open,
    canRecordClose: writable && isManager && raising,
    canVoidCommitment: writable && isManager && raising,
    canReleaseOpenAmount: writable && isManager && open,
    isReadOnlySandbox: input.isSandbox,
  };
}

export type PipelineErrorCode =
  | "VALIDATION_ERROR"
  | "ENV_UNCONFIGURED"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "SANDBOX_LOCKED"
  | "NOT_FOUND"
  | "STALE_WRITE"
  | "DUPLICATE_DEAL"
  | "INVALID_TRANSITION"
  | "AMOUNT_REQUIRED"
  | "AMOUNT_EXCEEDS_OPEN"
  | "HARD_CAP_EXCEEDED"
  | "ALREADY_RECORDED"
  | "ALREADY_VOIDED"
  | "IDEMPOTENCY_CONFLICT"
  | "FUND_NOT_RAISING"
  | "ARCHIVED_RECORD"
  | "OPERATION_FAILED";
