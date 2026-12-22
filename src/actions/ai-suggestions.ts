"use server";

import {
  aiExtractResponseSchema,
  type AnalyzeCommunicationInput,
  type AnalyzeCommunicationResult,
  analyzeCommunicationSchema,
  type ApproveAiSuggestionInput,
  type ApproveAiSuggestionResult,
  approveAiSuggestionSchema,
  approveSuggestionRpcSchema,
  type DismissAiSuggestionInput,
  type DismissAiSuggestionResult,
  dismissAiSuggestionSchema,
  dismissSuggestionRpcSchema,
} from "@/lib/schemas/ai-suggestions";
import type { ActionResult } from "@/lib/schemas/common";
import { mapDealRow } from "@/lib/schemas/pipeline";
import {
  aiSuggestionFailure,
  invokeAiExtract,
  mapAiSuggestionDatabaseError,
  revalidateAiSuggestions,
} from "@/lib/services/ai-suggestions";
import { crmValidationFailure, requireCrmSession } from "@/lib/services/crm-mutations";

/**
 * Cycle 7 human-in-the-loop Server Actions. Cookie-bound client ONLY. Zod first. Analysis runs
 * in the `ai-extract` Edge Function and only ever creates a pending suggestion; a deal changes
 * only through the approve RPC, which authorizes the caller.
 */

export async function analyzeCommunicationAction(
  input: AnalyzeCommunicationInput,
): Promise<ActionResult<AnalyzeCommunicationResult>> {
  const parsed = analyzeCommunicationSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const result = await invokeAiExtract(session.auth.supabase, parsed.data);
  if (!result.ok) return aiSuggestionFailure(result.code);

  const body = aiExtractResponseSchema.safeParse(result.data);
  if (!body.success) return aiSuggestionFailure("OPERATION_FAILED");
  revalidateAiSuggestions();
  return {
    success: true,
    data: {
      outcome: body.data.outcome,
      suggestionId: body.data.outcome === "no_commitment_found" ? null : body.data.suggestionId,
    },
  };
}

/**
 * Approve (amount equal to the proposal) or edit and approve. On STALE_WRITE, ALREADY_DECIDED
 * or SOURCE_CHANGED nothing was written: reload before trying again.
 */
export async function approveAiSuggestionAction(
  input: ApproveAiSuggestionInput,
): Promise<ActionResult<ApproveAiSuggestionResult>> {
  const parsed = approveAiSuggestionSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase.rpc("approve_ai_suggestion", {
    p_org: parsed.data.organizationId,
    p_suggestion: parsed.data.suggestionId,
    p_expected_deal_version: parsed.data.expectedDealVersion,
    p_amount_cents: parsed.data.amount,
  });
  if (error) return aiSuggestionFailure(mapAiSuggestionDatabaseError(error));

  const body = approveSuggestionRpcSchema.safeParse(data);
  const deal = body.success ? mapDealRow(body.data.deal) : null;
  if (!body.success || !deal) return aiSuggestionFailure("OPERATION_FAILED");
  revalidateAiSuggestions();
  return {
    success: true,
    data: {
      edited: body.data.edited,
      replayed: body.data.replayed,
      finalAmountCents: body.data.suggestion.final_amount_cents,
      deal,
    },
  };
}

export async function dismissAiSuggestionAction(
  input: DismissAiSuggestionInput,
): Promise<ActionResult<DismissAiSuggestionResult>> {
  const parsed = dismissAiSuggestionSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase.rpc("dismiss_ai_suggestion", {
    p_org: parsed.data.organizationId,
    p_suggestion: parsed.data.suggestionId,
  });
  if (error) return aiSuggestionFailure(mapAiSuggestionDatabaseError(error));

  const body = dismissSuggestionRpcSchema.safeParse(data);
  if (!body.success) return aiSuggestionFailure("OPERATION_FAILED");
  revalidateAiSuggestions();
  return { success: true, data: { replayed: body.data.replayed } };
}
