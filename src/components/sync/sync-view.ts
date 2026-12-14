import type { SyncEventOutcome, SyncEventType } from "@/lib/schemas/communications";
import type { OrgMemberRole } from "@/lib/schemas/organizations";

/** UI gating only; the database is the authority for every read and write. */
export function canManageSync(role: OrgMemberRole): boolean {
  return role === "owner" || role === "admin";
}

export function syncSettingsHref(orgSlug: string, connectionId?: string): string {
  const base = `/app/${encodeURIComponent(orgSlug)}/settings/sync`;
  return connectionId ? `${base}?${new URLSearchParams({ connection: connectionId }).toString()}` : base;
}

export const SYNC_EVENT_TYPE_LABELS: Record<SyncEventType, string> = {
  "communication.upsert": "Created or updated",
  "communication.deleted": "Deleted",
};

export const SYNC_OUTCOME_LABELS: Record<SyncEventOutcome, string> = {
  applied: "Applied",
  stale_ignored: "Ignored: older than the stored version",
  ignored_after_delete: "Ignored: item was already deleted",
  deleted: "Item deleted",
  tombstoned: "Deletion recorded before the item arrived",
  already_deleted: "No change: already deleted",
};

export const SECRET_ONCE_COPY = "This secret will not be shown again.";

export const DISABLE_PERMANENT_COPY =
  "Disabling is permanent. This connection cannot be re-enabled and its deliveries will be rejected. Communications already synced are kept.";

const INVALID_STATE_COPY = {
  create:
    "Nothing was created. An active connection with this label already exists, or the limit of 10 active connections has been reached.",
  rotate:
    "No new secret was issued. The connection was already updated by someone else, or it has been disabled. Close this dialog, check the current key version, then try again.",
} as const;

export function secretFailureMessage(
  operation: keyof typeof INVALID_STATE_COPY,
  failure: { code?: string; message: string },
): string {
  return failure.code === "INVALID_STATE" ? INVALID_STATE_COPY[operation] : failure.message;
}
