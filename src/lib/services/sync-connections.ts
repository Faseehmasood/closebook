import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  mapSyncConnectionRow,
  mapWebhookEventRow,
  SYNC_CONNECTIONS_FUNCTION,
  type SyncConnectionDTO,
  syncConnectionsErrorResponseSchema,
  type SyncConnectionsRequest,
  type SyncErrorCode,
  WEBHOOK_EVENT_COLUMNS,
  type WebhookEventDTO,
} from "@/lib/schemas/communications";
import { type ActionResult, uuidSchema } from "@/lib/schemas/common";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

/**
 * Cycle 6 sync-connection readers and action plumbing. Cookie-bound client only. Signing
 * secrets pass through `invokeSyncConnections` to the caller and are never logged or cached.
 * Raw database / Edge Function text never leaves this module.
 */

export const WEBHOOK_EVENTS_DEFAULT_LIMIT = 20;
export const WEBHOOK_EVENTS_MAX_LIMIT = 100;

export type SyncFailure = Extract<ActionResult<never>, { success: false }>;

export const SYNC_ERROR_MESSAGES: Record<SyncErrorCode, string> = {
  VALIDATION_ERROR: "Please review the highlighted fields.",
  UNAUTHENTICATED: "Please sign in to continue.",
  FORBIDDEN: "You do not have permission to perform this action.",
  SANDBOX_LOCKED: "Sandbox workspaces are read-only and cannot be modified.",
  NOT_FOUND: "This connection no longer exists or is not accessible.",
  INVALID_STATE:
    "This change is not possible right now. The connection may be disabled or already rotated, another active connection may use this label, or the limit of 10 active connections is reached.",
  OPERATION_FAILED: "The operation could not be completed.",
};

export function syncFailure(code: SyncErrorCode): SyncFailure {
  return { success: false, error: SYNC_ERROR_MESSAGES[code], code };
}

/** [message prefix, required SQLSTATE, code]. A prefix is trusted only with its own SQLSTATE. */
const PREFIX_RULES: readonly (readonly [string, string, SyncErrorCode])[] = [
  ["SANDBOX_LOCKED:", "42501", "SANDBOX_LOCKED"],
  ["FORBIDDEN:", "42501", "FORBIDDEN"],
  ["NOT_FOUND:", "P0002", "NOT_FOUND"],
  ["VALIDATION_ERROR:", "22023", "VALIDATION_ERROR"],
  ["INVALID_STATE:", "P0001", "INVALID_STATE"],
];

export function mapSyncError(error: { code?: string; message?: string }): SyncErrorCode {
  const message = error.message ?? "";
  for (const [prefix, sqlstate, code] of PREFIX_RULES) {
    if (error.code === sqlstate && message.startsWith(prefix)) return code;
  }
  switch (error.code) {
    case "42501":
      return "FORBIDDEN";
    case "22P02":
    case "23514":
      return "VALIDATION_ERROR";
    default:
      return "OPERATION_FAILED";
  }
}

const EDGE_ERROR_CODES: ReadonlyMap<string, SyncErrorCode> = new Map([
  ["UNAUTHENTICATED", "UNAUTHENTICATED"],
  ["FORBIDDEN", "FORBIDDEN"],
  ["SANDBOX_LOCKED", "SANDBOX_LOCKED"],
  ["NOT_FOUND", "NOT_FOUND"],
  ["VALIDATION_ERROR", "VALIDATION_ERROR"],
  ["INVALID_STATE", "INVALID_STATE"],
]);

async function mapEdgeFunctionError(error: unknown): Promise<SyncErrorCode> {
  const context: unknown =
    typeof error === "object" && error !== null && "context" in error
      ? (error as { context: unknown }).context
      : null;
  if (typeof Response === "undefined" || !(context instanceof Response)) return "OPERATION_FAILED";
  let body: unknown;
  try {
    body = await context.clone().json();
  } catch {
    return "OPERATION_FAILED";
  }
  const parsed = syncConnectionsErrorResponseSchema.safeParse(body);
  if (!parsed.success) return "OPERATION_FAILED";
  return EDGE_ERROR_CODES.get(parsed.data.error.code) ?? "OPERATION_FAILED";
}

/**
 * Invokes the `sync-connections` Edge Function through the cookie-bound client, so the
 * caller's JWT is forwarded (no admin key). The function's RPCs authorize the caller.
 */
export async function invokeSyncConnections(
  supabase: SupabaseClient,
  body: SyncConnectionsRequest,
): Promise<{ ok: true; data: unknown } | { ok: false; code: SyncErrorCode }> {
  let result: { data: unknown; error: unknown };
  try {
    result = await supabase.functions.invoke(SYNC_CONNECTIONS_FUNCTION, { body });
  } catch {
    return { ok: false, code: "OPERATION_FAILED" };
  }
  if (result.error) return { ok: false, code: await mapEdgeFunctionError(result.error) };
  return { ok: true, data: result.data };
}

export interface SyncConnectionListResult {
  connections: SyncConnectionDTO[];
  /** Rows that failed validation and were left out. */
  droppedRowCount: number;
}

export interface WebhookEventListResult {
  events: WebhookEventDTO[];
  /** Rows that failed validation and were left out. */
  droppedRowCount: number;
}

const CONNECTIONS_LOAD_ERROR = "Unable to load sync connections.";
const EVENTS_LOAD_ERROR = "Unable to load recent deliveries.";

function mapRows<T>(
  data: unknown,
  map: (row: unknown) => T | null,
  errorMessage: string,
): { items: T[]; droppedRowCount: number } {
  if (!Array.isArray(data)) throw new Error(errorMessage);
  const rows: unknown[] = data;
  const items = rows.flatMap((row) => {
    const mapped = map(row);
    return mapped ? [mapped] : [];
  });
  return { items, droppedRowCount: rows.length - items.length };
}

/**
 * Owner/admin only (the RPC enforces it). Never answers "no connections" for a request it
 * could not verify or was refused: every such case throws a fixed, PII-free message.
 */
export async function listSyncConnections(organizationId: string): Promise<SyncConnectionListResult> {
  const org = uuidSchema.safeParse(organizationId);
  const verified = org.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !verified) throw new Error(CONNECTIONS_LOAD_ERROR);

  const { data, error } = await verified.supabase.rpc("list_sync_connections", { p_org: org.data });
  if (error) throw new Error(CONNECTIONS_LOAD_ERROR);

  const { items, droppedRowCount } = mapRows(data, mapSyncConnectionRow, CONNECTIONS_LOAD_ERROR);
  return { connections: items, droppedRowCount };
}

/**
 * Newest deliveries of one connection. RLS limits rows to owner/admin (other roles read zero
 * rows, not an error). Unverifiable requests and query errors throw.
 */
export async function listRecentWebhookEvents(
  organizationId: string,
  connectionId: string,
  limit: number = WEBHOOK_EVENTS_DEFAULT_LIMIT,
): Promise<WebhookEventListResult> {
  const org = uuidSchema.safeParse(organizationId);
  const connection = uuidSchema.safeParse(connectionId);
  const verified = org.success && connection.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !connection.success || !verified) throw new Error(EVENTS_LOAD_ERROR);

  const safeLimit =
    Number.isInteger(limit) && limit >= 1
      ? Math.min(limit, WEBHOOK_EVENTS_MAX_LIMIT)
      : WEBHOOK_EVENTS_DEFAULT_LIMIT;

  const { data, error } = await verified.supabase
    .from("webhook_events")
    .select(WEBHOOK_EVENT_COLUMNS)
    .eq("organization_id", org.data)
    .eq("connection_id", connection.data)
    .order("received_at", { ascending: false })
    .limit(safeLimit);
  if (error) throw new Error(EVENTS_LOAD_ERROR);

  const { items, droppedRowCount } = mapRows(data, mapWebhookEventRow, EVENTS_LOAD_ERROR);
  return { events: items, droppedRowCount };
}
