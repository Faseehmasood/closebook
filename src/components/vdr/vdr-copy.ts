import { formatInstitutionalUtcDate, formatInstitutionalUtcDateTime } from "@/lib/schemas/common";
import type { OrgMemberRole } from "@/lib/schemas/organizations";
import type { VdrEffectiveVersionStatus } from "@/lib/schemas/vdr";

/**
 * Pure VDR copy and formatting (no React, no server-only imports), shared by Server and
 * Client Components and asserted verbatim in tests. Wording rules:
 * - an access row proves a link was issued, never that anyone looked at or saved the file;
 * - v1 checks the DECLARED type and size, not the file's contents;
 * - the external LP view never claims to know which institution the account is linked to.
 */

export const VDR_UPLOAD_HONEST_NOTE =
  "v1 checks the declared file type and size, not the file's contents.";
export const VDR_DEAL_LEAD_VISIBILITY_NOTE =
  "Only an Owner or Admin can share documents with LPs.";
export const VDR_INTERNAL_ONLY_WARNING =
  "Turning this on revokes every active LP grant. Turning it off later will NOT restore them — you must share again.";
export const VDR_REPLACEMENT_NOTE =
  "If the replacement fails, the last available version stays current.";
export const VDR_PORTAL_LINK_NOTE = "Linking is explicit; a matching email does not grant access.";
/**
 * LP portal copy. The LP cannot read whether (or to which institution) their account is linked,
 * so nothing here may assume a link exists or name an institution.
 */
export const VDR_PORTAL_HEADING = "Shared documents";
export const VDR_PORTAL_SUBTITLE = "Documents a fund team has shared with you.";
export const VDR_PORTAL_EMPTY_TITLE = "No documents are available to you yet.";
export const VDR_PORTAL_EMPTY_BODY =
  "This can mean either of two things, and this page cannot tell which: an Owner or Admin has not yet linked your account to an LP institution, or your account is linked but no documents have been shared yet. If you expected documents, contact the fund's Owner or Admin.";
export const VDR_POPUP_HINT =
  "The PDF opens in a new tab. If nothing opens, allow pop-ups for this site and try again.";
export const VDR_DISCARD_INCOMPLETE_MESSAGE =
  "The draft was not fully removed: its file needs another cleanup pass. Nothing is shared and nothing became current. Use Retry discard.";

/** Plain-words explanation of a finalize `failure_reason` (unknown codes get a safe fallback). */
const FAILURE_REASON_COPY: Record<string, string> = {
  object_missing: "The file never reached storage. The upload may have been interrupted.",
  too_large: "Storage reports the file is larger than 25 MB.",
  wrong_mime: "Storage reports the file was not sent as a PDF.",
  empty: "Storage reports the file is empty.",
  expired: "The upload window closed before the file was confirmed.",
  invalid_metadata: "Storage did not report a usable size for the file.",
  object_reappeared:
    "A cleanup found the file was still being written. The draft needs another discard.",
};

export function describeVdrFailureReason(reason: string | null): string {
  if (reason === null) return "The upload was rejected.";
  return FAILURE_REASON_COPY[reason] ?? "The upload was rejected.";
}

/** Readable copy for VDR action error codes; falls back to the server's fixed message. */
const ACTION_ERROR_COPY: Record<string, string> = {
  VALIDATION_ERROR: "Please review the highlighted fields.",
  UNAUTHENTICATED: "Your session has ended. Sign in again, then retry.",
  FORBIDDEN: "Your role does not allow this action. Ask a GP Owner or GP Admin.",
  SANDBOX_LOCKED: "This is a read-only sandbox workspace, so nothing was changed.",
  NOT_FOUND: "This item no longer exists or you no longer have access to it.",
  STALE_WRITE:
    "Someone else changed this item after you opened it, so nothing was saved. The latest version has been loaded; review it and try again.",
  ARCHIVED_RECORD: "This fund, folder or document is archived and read-only.",
  INVALID_STATE:
    "This upload is not in a state that allows this step (it may already be finished, discarded, or still in progress for another member). The page has been refreshed.",
  INVALID_MEMBER: "Only an active External LP member can be linked to an institution.",
  ALREADY_LINKED:
    "This member is already linked to an institution in this workspace. Revoke that link first.",
  ALREADY_REVOKED: "This access was already revoked.",
  ALREADY_SHARED: "This document is already shared with that institution.",
  INTERNAL_ONLY: "Internal-only documents cannot be shared. Turn off Internal only first.",
  NOT_PUBLISHED: "This document has no available version yet, so it cannot be shared.",
  FOLDER_NOT_EMPTY:
    "This folder still holds active documents or drafts. Archive or discard them first, then archive the folder.",
  DUPLICATE_NAME: "A folder with this name already exists in this fund. Choose another name.",
  SIGN_FAILED: "The document link could not be created. Please try again.",
  ENV_UNCONFIGURED: "The workspace service is not configured in this environment.",
  OPERATION_FAILED: "The operation could not be completed. Please try again.",
};

export function vdrActionMessage(code: string | undefined, fallback: string): string {
  return (code ? ACTION_ERROR_COPY[code] : undefined) ?? fallback;
}

export const VDR_STATUS_LABELS: Record<VdrEffectiveVersionStatus, string> = {
  pending: "Upload in progress",
  expired: "Upload window closed",
  available: "Available",
  failed: "Upload failed",
  discarding: "Cleanup in progress",
  discarded: "Discarded",
};

export const VDR_ROLE_LABELS: Record<OrgMemberRole, string> = {
  owner: "Owner",
  admin: "Admin",
  deal_lead: "Deal Lead",
  external_lp: "External LP",
};

/** Deterministic byte size, e.g. `2.4 MB` (decimal places fixed, no locale). */
export function formatVdrBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return "Unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function safeVdrDate(iso: string | null): string {
  if (iso === null) return "Not set";
  try {
    return formatInstitutionalUtcDate(iso);
  } catch {
    return "Date unavailable";
  }
}

export function safeVdrDateTime(iso: string | null): string {
  if (iso === null) return "Not set";
  try {
    return formatInstitutionalUtcDateTime(iso);
  } catch {
    return "Date unavailable";
  }
}

/**
 * LP visibility label for a shareable document: "Not shared", "Shared with 1 LP",
 * "Shared with 3 LPs". When the count is a lower bound: "Shared with at least 3 LPs" (or
 * "Share count incomplete" when no grant was counted).
 */
export function sharedWithLabel(count: number, isLowerBound = false): string {
  if (isLowerBound) {
    return count === 0 ? "Share count incomplete" : `Shared with at least ${count} ${count === 1 ? "LP" : "LPs"}`;
  }
  if (count === 0) return "Not shared";
  return `Shared with ${count} ${count === 1 ? "LP" : "LPs"}`;
}

export const DRAFT_ACTION_LABELS = {
  retry_finalize: "Retry upload check",
  discard: "Discard",
  retry_discard: "Retry discard",
} as const;

/** Words that would claim an access row proves use of the file. Never used in VDR copy. */
export const VDR_FORBIDDEN_ACCESS_WORDS: readonly string[] = ["Viewed", "Downloaded", "Opened"];
