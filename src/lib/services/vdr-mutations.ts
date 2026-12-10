import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/schemas/common";
import {
  type VdrAccessRequest,
  vdrAccessErrorResponseSchema,
  VDR_EDGE_FUNCTION,
  type VdrErrorCode,
} from "@/lib/schemas/vdr";

/**
 * Shared plumbing for the Cycle 5 VDR Server Actions. Raw database / Edge Function text never
 * leaves this module: errors are mapped by SQLSTATE + stable message prefix (or by a short
 * error code from the Edge Function) and replaced by fixed messages. Signed URLs are never
 * logged and never placed in an error.
 */

export type VdrFailure = Extract<ActionResult<never>, { success: false }>;

export const VDR_ERROR_MESSAGES: Record<VdrErrorCode, string> = {
  VALIDATION_ERROR: "Please review the highlighted fields.",
  ENV_UNCONFIGURED: "Workspace service is not configured in this environment.",
  UNAUTHENTICATED: "Please sign in to continue.",
  FORBIDDEN: "You do not have permission to perform this action.",
  SANDBOX_LOCKED: "Sandbox workspaces are read-only and cannot be modified.",
  NOT_FOUND: "This document no longer exists or is not accessible.",
  STALE_WRITE: "This record was changed by someone else. Refresh and try again.",
  ARCHIVED_RECORD: "Archived records are read-only.",
  INVALID_STATE: "This upload can no longer be changed in its current state.",
  INVALID_MEMBER: "Only an active external LP member can be linked to an institution.",
  ALREADY_LINKED: "This member is already linked to an institution. Revoke that link first.",
  ALREADY_REVOKED: "This access was already revoked.",
  ALREADY_SHARED: "This document is already shared with this institution.",
  INTERNAL_ONLY: "Internal-only documents cannot be shared. Make it shareable first.",
  NOT_PUBLISHED: "Finish uploading this document before sharing it.",
  FOLDER_NOT_EMPTY: "Archive the documents in this folder before archiving it.",
  DUPLICATE_NAME: "A folder with this name already exists in this fund.",
  SIGN_FAILED: "The document link could not be created. Please try again.",
  OPERATION_FAILED: "The operation could not be completed.",
};

export function vdrFailure(code: VdrErrorCode): VdrFailure {
  return { success: false, error: VDR_ERROR_MESSAGES[code], code };
}

/** [message prefix, required SQLSTATE, code]. A prefix is trusted only with its own SQLSTATE. */
const PREFIX_RULES: readonly (readonly [string, string, VdrErrorCode])[] = [
  ["SANDBOX_LOCKED:", "42501", "SANDBOX_LOCKED"],
  ["ARCHIVED_RECORD:", "42501", "ARCHIVED_RECORD"],
  ["FORBIDDEN:", "42501", "FORBIDDEN"],
  ["NOT_FOUND:", "P0002", "NOT_FOUND"],
  ["VALIDATION_ERROR:", "22023", "VALIDATION_ERROR"],
  ["STALE_WRITE:", "P0001", "STALE_WRITE"],
  ["INVALID_STATE:", "P0001", "INVALID_STATE"],
  ["INVALID_MEMBER:", "P0001", "INVALID_MEMBER"],
  ["ALREADY_LINKED:", "P0001", "ALREADY_LINKED"],
  ["ALREADY_REVOKED:", "P0001", "ALREADY_REVOKED"],
  ["ALREADY_SHARED:", "P0001", "ALREADY_SHARED"],
  ["INTERNAL_ONLY:", "P0001", "INTERNAL_ONLY"],
  ["NOT_PUBLISHED:", "P0001", "NOT_PUBLISHED"],
  ["FOLDER_NOT_EMPTY:", "P0001", "FOLDER_NOT_EMPTY"],
];

const UNIQUE_CONSTRAINT_CODES: ReadonlyMap<string, VdrErrorCode> = new Map([
  ["uq_vdr_folders_org_fund_name_active", "DUPLICATE_NAME"],
  ["uq_lp_portal_access_active_user", "ALREADY_LINKED"],
  ["uq_vdr_permissions_active", "ALREADY_SHARED"],
]);

export function mapVdrDatabaseError(error: { code?: string; message?: string }): VdrErrorCode {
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
    case "22P02":
      return "VALIDATION_ERROR";
    case "42501":
      return "FORBIDDEN";
    default:
      return "OPERATION_FAILED";
  }
}

export type VdrRpcName =
  | "grant_lp_portal_access"
  | "revoke_lp_portal_access"
  | "create_vdr_folder"
  | "rename_vdr_folder"
  | "archive_vdr_folder"
  | "begin_vdr_upload"
  | "begin_vdr_replacement"
  | "finalize_vdr_upload"
  | "share_vdr_document"
  | "revoke_vdr_permission"
  | "set_vdr_document_internal_only"
  | "archive_vdr_document";

/**
 * Calls one VDR RPC through the cookie-bound client and maps its JSON with `map`.
 * The RPC itself authorizes (membership role, sandbox) before touching any row.
 */
export async function callVdrRpc<T>(
  supabase: SupabaseClient,
  name: VdrRpcName,
  args: Record<string, string | number | boolean | null>,
  map: (raw: unknown) => T | null,
): Promise<ActionResult<T>> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    return vdrFailure(mapVdrDatabaseError(error));
  }
  const mapped = map(data);
  if (mapped === null) {
    return vdrFailure("OPERATION_FAILED");
  }
  revalidateVdr();
  return { success: true, data: mapped };
}

const EDGE_ERROR_CODES: ReadonlyMap<string, VdrErrorCode> = new Map([
  ["UNAUTHENTICATED", "UNAUTHENTICATED"],
  ["FORBIDDEN", "FORBIDDEN"],
  ["SANDBOX_LOCKED", "SANDBOX_LOCKED"],
  ["NOT_FOUND", "NOT_FOUND"],
  ["VALIDATION_ERROR", "VALIDATION_ERROR"],
  ["INVALID_STATE", "INVALID_STATE"],
  ["SIGN_FAILED", "SIGN_FAILED"],
]);

/** Reads ONLY a short `{ error: { code } }` body from a failed invoke; anything else -> OPERATION_FAILED. */
async function mapEdgeFunctionError(error: unknown): Promise<VdrErrorCode> {
  const context: unknown =
    typeof error === "object" && error !== null && "context" in error
      ? (error as { context: unknown }).context
      : null;
  if (typeof Response === "undefined" || !(context instanceof Response)) {
    return "OPERATION_FAILED";
  }
  let body: unknown = null;
  try {
    body = await context.clone().json();
  } catch {
    return "OPERATION_FAILED";
  }
  const parsed = vdrAccessErrorResponseSchema.safeParse(body);
  if (!parsed.success) return "OPERATION_FAILED";
  return EDGE_ERROR_CODES.get(parsed.data.error.code) ?? "OPERATION_FAILED";
}

/**
 * Invokes the `vdr-access` Edge Function through the COOKIE-BOUND server client, so the
 * caller's JWT is forwarded (no service key here). The function re-runs the authorize RPC
 * with that JWT before it signs or removes anything.
 */
export async function invokeVdrAccess(
  supabase: SupabaseClient,
  body: VdrAccessRequest,
): Promise<{ ok: true; data: unknown } | { ok: false; code: VdrErrorCode }> {
  let result: { data: unknown; error: unknown };
  try {
    result = await supabase.functions.invoke(VDR_EDGE_FUNCTION, { body });
  } catch {
    return { ok: false, code: "OPERATION_FAILED" };
  }
  if (result.error) {
    return { ok: false, code: await mapEdgeFunctionError(result.error) };
  }
  return { ok: true, data: result.data };
}

export function revalidateVdr(): void {
  try {
    revalidatePath("/app/[orgSlug]/vdr", "layout");
    revalidatePath("/app/[orgSlug]/funds", "layout");
    revalidatePath("/app/[orgSlug]/lps", "layout");
  } catch {
    // Safe no-op when invoked outside a Next.js request context (isolated Vitest runs)
  }
}
