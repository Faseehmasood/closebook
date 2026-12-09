"use server";

import type { ActionResult } from "@/lib/schemas/common";
import {
  type CreateDealInput,
  createDealSchema,
  type MoveDealStageInput,
  moveDealStageSchema,
  type PipelineMutationDTO,
  type RecordDealCloseInput,
  recordDealCloseSchema,
  type ReleaseDealOpenAmountInput,
  releaseDealOpenAmountSchema,
  type VoidDealCommitmentInput,
  voidDealCommitmentSchema,
} from "@/lib/schemas/pipeline";
import { crmValidationFailure, requireCrmSession } from "@/lib/services/crm-mutations";
import { callPipelineRpc } from "@/lib/services/pipeline-mutations";

/**
 * Cycle 4 pipeline Server Actions. Cookie-bound client ONLY (never service_role): every
 * mutation is a SECURITY DEFINER RPC that authorizes the caller's membership role in the
 * organization before it reads or locks any row. Zod runs first.
 *
 * Money rules live in PostgreSQL (see `docs/BACKEND.md`); these actions only validate,
 * translate and map errors.
 */

/** Owner / admin / deal lead. New deals start as `prospect`. */
export async function createDealAction(
  input: CreateDealInput,
): Promise<ActionResult<PipelineMutationDTO>> {
  const parsed = createDealSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  return callPipelineRpc(session.auth.supabase, "create_deal", {
    p_org: parsed.data.organizationId,
    p_fund: parsed.data.fundId,
    p_lp: parsed.data.lpInstitutionId,
  });
}

/**
 * Owner / admin / deal lead. Never to `closed` (that only happens by recording a close).
 * Reopening a `closed` deal (closed -> hard_circle) is owner / admin only: a deal lead gets
 * FORBIDDEN (see `canReopenClosedDeal`).
 */
export async function moveDealStageAction(
  input: MoveDealStageInput,
): Promise<ActionResult<PipelineMutationDTO>> {
  const parsed = moveDealStageSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  return callPipelineRpc(session.auth.supabase, "move_deal_stage", {
    p_org: parsed.data.organizationId,
    p_deal: parsed.data.dealId,
    p_expected_version: parsed.data.expectedRowVersion,
    p_to_stage: parsed.data.toStage,
    // `null` is a valid JSON argument for a nullable bigint parameter.
    p_open_amount_cents: parsed.data.openAmount,
  });
}

/**
 * Owner / admin only. Phase 2 UI: reuse the SAME clientRequestId for retries of ONE close
 * submission (double click / network retry); generate a FRESH clientRequestId for every new
 * close; on replayed=true check commitment.voidedAt and show the voided state, never "closed".
 * A repeat returns the stored commitment (even if voided since) with `replayed: true` and
 * changes nothing.
 */
export async function recordDealCloseAction(
  input: RecordDealCloseInput,
): Promise<ActionResult<PipelineMutationDTO>> {
  const parsed = recordDealCloseSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  return callPipelineRpc(session.auth.supabase, "record_deal_close", {
    p_org: parsed.data.organizationId,
    p_deal: parsed.data.dealId,
    p_expected_version: parsed.data.expectedRowVersion,
    p_amount_cents: parsed.data.amount,
    p_close_number: parsed.data.closeNumber,
    p_closed_on: parsed.data.closedOn,
    p_client_request_id: parsed.data.clientRequestId,
  });
}

/** Owner / admin only; the fund must be `raising`. History is preserved, never deleted. */
export async function voidDealCommitmentAction(
  input: VoidDealCommitmentInput,
): Promise<ActionResult<PipelineMutationDTO>> {
  const parsed = voidDealCommitmentSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  return callPipelineRpc(session.auth.supabase, "void_deal_commitment", {
    p_org: parsed.data.organizationId,
    p_commitment: parsed.data.commitmentId,
    p_reason: parsed.data.reason,
  });
}

/** Owner / admin only: clears the remaining open amount of a hard-circle deal that has closes. */
export async function releaseDealOpenAmountAction(
  input: ReleaseDealOpenAmountInput,
): Promise<ActionResult<PipelineMutationDTO>> {
  const parsed = releaseDealOpenAmountSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  return callPipelineRpc(session.auth.supabase, "release_deal_open_amount", {
    p_org: parsed.data.organizationId,
    p_deal: parsed.data.dealId,
    p_expected_version: parsed.data.expectedRowVersion,
  });
}
