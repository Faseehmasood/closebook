/**
 * `sync-ingest` Edge Function entry (Deno / Supabase Edge runtime). Deployed with
 * `verify_jwt = false`: every request is authenticated by HMAC inside the handler.
 *
 * The service-role client is used ONLY for `get_sync_connection_key` (read-only, before
 * verification) and `ingest_sync_event` (after verification). This file is excluded from the
 * root `tsc` (it uses Deno globals).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createSyncIngestHandler, type LogFields, type LogLevel, type RpcResult } from "./handler.ts";

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    // Name only; never the value.
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

const adminClient: SupabaseClient = createClient(
  requireEnv("SUPABASE_URL"),
  requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
  { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
);

function toRpcResult(result: { data: unknown; error: { code?: string; message?: string } | null }): RpcResult {
  return {
    data: result.data,
    error: result.error ? { code: result.error.code, message: result.error.message } : null,
  };
}

const handler = createSyncIngestHandler({
  // A missing key answers 500 (retryable) from the handler rather than failing the boot.
  masterKey: Deno.env.get("SYNC_KEY_ENCRYPTION_KEY"),

  async getConnectionKey(connectionId): Promise<RpcResult> {
    return toRpcResult(await adminClient.rpc("get_sync_connection_key", { p_connection_id: connectionId }));
  },

  async ingestEvent(args): Promise<RpcResult> {
    return toRpcResult(await adminClient.rpc("ingest_sync_event", { ...args }));
  },

  log(event: string, fields: LogFields, level: LogLevel): void {
    const line = JSON.stringify({ fn: "sync-ingest", event, ...fields });
    if (level === "error") console.error(line);
    else console.log(line);
  },
});

Deno.serve(handler);
