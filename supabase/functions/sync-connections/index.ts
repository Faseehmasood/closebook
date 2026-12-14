/**
 * `sync-connections` Edge Function entry (Deno / Supabase Edge runtime). `verify_jwt = true`
 * at the gateway, and the handler verifies the caller again with `getClaims()`.
 *
 * No service-role key is read here: RPCs run with the caller's own token. This file is
 * excluded from the root `tsc` (it uses Deno globals).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createSyncConnectionsHandler, extractBearerToken, type LogFields, type RpcResult } from "./handler.ts";

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    // Name only; never the value.
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

const SUPABASE_URL = requireEnv("SUPABASE_URL");
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? requireEnv("SUPABASE_PUBLISHABLE_KEY");
const NO_SESSION = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } as const;

/** Anon client used only for JWT verification (getClaims). */
const verifierClient: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: NO_SESSION });

function userClient(token: string): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: NO_SESSION,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const handler = createSyncConnectionsHandler({
  masterKey: Deno.env.get("SYNC_KEY_ENCRYPTION_KEY"),

  async verifyCaller(authHeader: string): Promise<{ userId: string } | null> {
    const token = extractBearerToken(authHeader);
    if (token === null) return null;
    try {
      // Signature-verified (JWKS for asymmetric keys; Auth server round trip for HS256).
      const { data, error } = await verifierClient.auth.getClaims(token);
      if (error || !data) return null;
      const { sub, role } = data.claims;
      if (typeof sub !== "string" || !UUID_PATTERN.test(sub) || role !== "authenticated") return null;
      return { userId: sub };
    } catch {
      return null;
    }
  },

  async userRpc(token, fn, args): Promise<RpcResult> {
    const { data, error } = await userClient(token).rpc(fn, args);
    return { data, error: error ? { code: error.code, message: error.message } : null };
  },

  log(event: string, fields: LogFields): void {
    console.log(JSON.stringify({ fn: "sync-connections", event, ...fields }));
  },
});

Deno.serve(handler);
