import "server-only";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { ActionResult } from "@/lib/schemas/common";
import type { CrmErrorCode } from "@/lib/schemas/crm";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import type { OrgMemberRole } from "@/lib/schemas/organizations";
import {
  getVerifiedRequestAuth,
  type VerifiedRequestAuth,
} from "@/lib/services/request-auth";

/** Shared plumbing for the CRM Server Actions. Raw database messages never leave this module. */

type CrmFailure = Extract<ActionResult<never>, { success: false }>;

const CRM_ERROR_MESSAGES: Record<CrmErrorCode, string> = {
  VALIDATION_ERROR: "Please review the highlighted fields.",
  ENV_UNCONFIGURED: "Workspace service is not configured in this environment.",
  UNAUTHENTICATED: "Please sign in to continue.",
  FORBIDDEN: "You do not have permission to perform this action.",
  SANDBOX_LOCKED: "Sandbox workspaces are read-only and cannot be modified.",
  NOT_FOUND: "This record no longer exists or is not accessible.",
  STALE_WRITE: "This record was changed by someone else. Refresh and try again.",
  DUPLICATE_NAME: "A record with this name already exists.",
  DUPLICATE_EMAIL: "Another active contact at this institution already uses this email.",
  ARCHIVED_RECORD: "Archived records are read-only. Restore the record first.",
  CONFLICT_RETRY: "This change collided with another update. Please try again.",
  CONSTRAINT_VIOLATION: "One or more values are not allowed.",
  FUND_HAS_OPEN_PIPELINE:
    "This fund still has deals with an open amount. Release or decline them before closing or archiving the fund.",
  LP_HAS_OPEN_PIPELINE:
    "This institution still has deals with an open amount. Release or decline them before archiving it.",
  HARD_CAP_BELOW_CLOSED: "The hard cap cannot be lower than the money already closed in this fund.",
  OPERATION_FAILED: "The operation could not be completed.",
};

export interface CrmErrorFields {
  /** Form field that receives a DUPLICATE_NAME message. */
  nameField?: string;
  /** Form field that receives a DUPLICATE_EMAIL message. */
  emailField?: string;
}

export function crmFailure(code: CrmErrorCode, fields: CrmErrorFields = {}): CrmFailure {
  const failure: CrmFailure = { success: false, error: CRM_ERROR_MESSAGES[code], code };
  const field =
    code === "DUPLICATE_NAME"
      ? fields.nameField
      : code === "DUPLICATE_EMAIL"
        ? fields.emailField
        : undefined;
  if (field !== undefined) {
    failure.fieldErrors = { [field]: [CRM_ERROR_MESSAGES[code]] };
  }
  return failure;
}

export function crmValidationFailure(error: z.ZodError): CrmFailure {
  const fieldErrors: Record<string, string[]> = {};
  for (const [key, messages] of Object.entries(error.flatten().fieldErrors)) {
    if (Array.isArray(messages) && messages.length > 0) {
      fieldErrors[key] = messages as string[];
    }
  }
  return { ...crmFailure("VALIDATION_ERROR"), fieldErrors };
}

const UNIQUE_CONSTRAINT_CODES: ReadonlyMap<string, CrmErrorCode> = new Map([
  ["funds_org_name_key", "DUPLICATE_NAME"],
  ["uq_lp_institutions_org_name_active", "DUPLICATE_NAME"],
  ["uq_lp_contacts_org_institution_email_active", "DUPLICATE_EMAIL"],
  ["uq_lp_contacts_one_primary", "CONFLICT_RETRY"],
]);

export function mapCrmDatabaseError(error: {
  code?: string;
  message?: string;
}): CrmErrorCode {
  const message = error.message ?? "";
  switch (error.code) {
    case "23505": {
      // Parse ONLY the constraint name; the rest of the message may contain row values.
      const name = /unique constraint "([a-z0-9_]+)"/.exec(message)?.[1] ?? "";
      return UNIQUE_CONSTRAINT_CODES.get(name) ?? "CONSTRAINT_VIOLATION";
    }
    case "27000":
    case "40P01":
      return "CONFLICT_RETRY";
    case "23503":
      return "NOT_FOUND";
    case "23502":
    case "23514":
    case "22003":
    case "22P02":
      return "CONSTRAINT_VIOLATION";
    case "42501":
      if (message.startsWith("SANDBOX_LOCKED:")) return "SANDBOX_LOCKED";
      if (message.startsWith("ARCHIVED_RECORD:")) return "ARCHIVED_RECORD";
      return "FORBIDDEN";
    case "P0001":
      // Cycle 4 pipeline guards on funds / lp_institutions: stable message prefixes only.
      if (message.startsWith("OPEN_PIPELINE: fund")) return "FUND_HAS_OPEN_PIPELINE";
      if (message.startsWith("OPEN_PIPELINE: institution")) return "LP_HAS_OPEN_PIPELINE";
      if (message.startsWith("HARD_CAP_BELOW_CLOSED:")) return "HARD_CAP_BELOW_CLOSED";
      return "OPERATION_FAILED";
    default:
      return "OPERATION_FAILED";
  }
}

/** Environment + session gate. Returns the cookie-bound, user-scoped client only. */
export async function requireCrmSession(): Promise<
  { ok: true; auth: VerifiedRequestAuth } | { ok: false; failure: CrmFailure }
> {
  if (!getPublicEnvStatus().configured) {
    return { ok: false, failure: crmFailure("ENV_UNCONFIGURED") };
  }
  const auth = await getVerifiedRequestAuth();
  if (!auth) {
    return { ok: false, failure: crmFailure("UNAUTHENTICATED") };
  }
  return { ok: true, auth };
}

/**
 * Explains an UPDATE/DELETE that matched zero rows (RLS hides rather than errors):
 * invisible row -> NOT_FOUND; role not allowed -> FORBIDDEN; sandbox -> SANDBOX_LOCKED;
 * otherwise the row moved on -> STALE_WRITE.
 */
export async function explainZeroRows(
  auth: VerifiedRequestAuth,
  target: {
    table: "funds" | "lp_institutions" | "lp_contacts";
    organizationId: string;
    id: string;
    allowedRoles: readonly OrgMemberRole[];
  },
): Promise<CrmFailure> {
  const { supabase, user } = auth;

  const existing = await supabase
    .from(target.table)
    .select("id")
    .eq("organization_id", target.organizationId)
    .eq("id", target.id)
    .maybeSingle();
  if (existing.error) return crmFailure("OPERATION_FAILED");
  if (!existing.data) return crmFailure("NOT_FOUND");

  const membership = await supabase
    .from("organization_members")
    .select("role")
    .eq("organization_id", target.organizationId)
    .eq("user_id", user.id)
    .eq("status", "active")
    .maybeSingle();
  const role = (membership.data as { role?: unknown } | null)?.role;
  if (!target.allowedRoles.some((allowed) => allowed === role)) {
    return crmFailure("FORBIDDEN");
  }

  const organization = await supabase
    .from("organizations")
    .select("is_sandbox")
    .eq("id", target.organizationId)
    .maybeSingle();
  if ((organization.data as { is_sandbox?: unknown } | null)?.is_sandbox === true) {
    return crmFailure("SANDBOX_LOCKED");
  }

  return crmFailure("STALE_WRITE");
}

export function revalidateCrm(section: "funds" | "lps"): void {
  try {
    revalidatePath(`/app/[orgSlug]/${section}`, "layout");
  } catch {
    // Safe no-op when invoked outside a Next.js request context (isolated Vitest runs)
  }
}
