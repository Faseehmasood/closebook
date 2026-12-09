import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/schemas/common";
import {
  mapPipelineRpcResult,
  type PipelineErrorCode,
  type PipelineMutationDTO,
} from "@/lib/schemas/pipeline";

/**
 * Shared plumbing for the Cycle 4 pipeline Server Actions. Raw database messages (which could
 * carry row values) never leave this module: errors are mapped by SQLSTATE + stable message
 * prefix, then replaced by a fixed, amount-free message.
 */

type PipelineFailure = Extract<ActionResult<never>, { success: false }>;

export const PIPELINE_ERROR_MESSAGES: Record<PipelineErrorCode, string> = {
  VALIDATION_ERROR: "Please review the highlighted fields.",
  ENV_UNCONFIGURED: "Workspace service is not configured in this environment.",
  UNAUTHENTICATED: "Please sign in to continue.",
  FORBIDDEN: "You do not have permission to perform this action.",
  SANDBOX_LOCKED: "Sandbox workspaces are read-only and cannot be modified.",
  NOT_FOUND: "This record no longer exists or is not accessible.",
  STALE_WRITE: "This deal was changed by someone else. Refresh and try again.",
  DUPLICATE_DEAL: "This institution already has a deal in this fund.",
  INVALID_TRANSITION: "This deal cannot move to that stage from its current state.",
  AMOUNT_REQUIRED: "An amount greater than zero is required for this stage.",
  AMOUNT_EXCEEDS_OPEN: "The close amount exceeds the open hard-circle amount.",
  HARD_CAP_EXCEEDED: "This close would exceed the fund hard cap.",
  ALREADY_RECORDED: "This close number is already recorded for the deal.",
  ALREADY_VOIDED: "This commitment has already been voided.",
  IDEMPOTENCY_CONFLICT: "This request was already used with different values. Reload and try again.",
  FUND_NOT_RAISING: "The fund status does not allow this change. Closes need a raising fund.",
  ARCHIVED_RECORD: "Archived records are read-only. Restore the record first.",
  OPERATION_FAILED: "The operation could not be completed.",
};

export function pipelineFailure(code: PipelineErrorCode): PipelineFailure {
  return { success: false, error: PIPELINE_ERROR_MESSAGES[code], code };
}

/** [message prefix, required SQLSTATE, code]. A prefix is trusted only with its own SQLSTATE. */
const PREFIX_RULES: readonly (readonly [string, string, PipelineErrorCode])[] = [
  ["SANDBOX_LOCKED:", "42501", "SANDBOX_LOCKED"],
  ["ARCHIVED_RECORD:", "42501", "ARCHIVED_RECORD"],
  ["FORBIDDEN:", "42501", "FORBIDDEN"],
  ["NOT_FOUND:", "P0002", "NOT_FOUND"],
  ["VALIDATION_ERROR:", "22023", "VALIDATION_ERROR"],
  ["STALE_WRITE:", "P0001", "STALE_WRITE"],
  ["DUPLICATE_DEAL:", "P0001", "DUPLICATE_DEAL"],
  ["INVALID_TRANSITION:", "P0001", "INVALID_TRANSITION"],
  ["AMOUNT_REQUIRED:", "P0001", "AMOUNT_REQUIRED"],
  ["AMOUNT_EXCEEDS_OPEN:", "P0001", "AMOUNT_EXCEEDS_OPEN"],
  ["HARD_CAP_EXCEEDED:", "P0001", "HARD_CAP_EXCEEDED"],
  ["ALREADY_RECORDED:", "P0001", "ALREADY_RECORDED"],
  ["ALREADY_VOIDED:", "P0001", "ALREADY_VOIDED"],
  ["IDEMPOTENCY_CONFLICT:", "P0001", "IDEMPOTENCY_CONFLICT"],
  ["FUND_NOT_RAISING:", "P0001", "FUND_NOT_RAISING"],
];

const UNIQUE_CONSTRAINT_CODES: ReadonlyMap<string, PipelineErrorCode> = new Map([
  ["deals_org_fund_lp_unique", "DUPLICATE_DEAL"],
  ["uq_deal_commitments_live_close", "ALREADY_RECORDED"],
  ["uq_deal_commitments_request", "ALREADY_RECORDED"],
]);

export function mapPipelineDatabaseError(error: {
  code?: string;
  message?: string;
}): PipelineErrorCode {
  const message = error.message ?? "";
  for (const [prefix, sqlstate, code] of PREFIX_RULES) {
    if (error.code === sqlstate && message.startsWith(prefix)) {
      return code;
    }
  }

  switch (error.code) {
    case "23505": {
      // Parse ONLY the constraint name; the rest of the message may contain row values.
      const name = /unique constraint "([a-z0-9_]+)"/.exec(message)?.[1] ?? "";
      return UNIQUE_CONSTRAINT_CODES.get(name) ?? "OPERATION_FAILED";
    }
    case "23503":
      return "NOT_FOUND";
    case "23502":
    case "23514":
    case "22003":
    case "22007":
    case "22008":
    case "22P02":
      return "VALIDATION_ERROR";
    case "42501":
      // Immutability / unknown authorization failures never reveal which rule fired.
      return "FORBIDDEN";
    default:
      return "OPERATION_FAILED";
  }
}

export type PipelineRpcName =
  | "create_deal"
  | "move_deal_stage"
  | "record_deal_close"
  | "void_deal_commitment"
  | "release_deal_open_amount";

/**
 * Calls one mutation RPC through the cookie-bound client and validates the JSON it returns.
 * The RPC itself authorizes (membership role, sandbox) before touching any row.
 */
export async function callPipelineRpc(
  supabase: SupabaseClient,
  name: PipelineRpcName,
  args: Record<string, string | number | null>,
): Promise<ActionResult<PipelineMutationDTO>> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    return pipelineFailure(mapPipelineDatabaseError(error));
  }

  const result = mapPipelineRpcResult(data);
  if (!result) {
    return pipelineFailure("OPERATION_FAILED");
  }

  revalidatePipeline();
  return { success: true, data: result };
}

export function revalidatePipeline(): void {
  try {
    revalidatePath("/app/[orgSlug]/pipeline", "layout");
    revalidatePath("/app/[orgSlug]/funds", "layout");
  } catch {
    // Safe no-op when invoked outside a Next.js request context (isolated Vitest runs)
  }
}
