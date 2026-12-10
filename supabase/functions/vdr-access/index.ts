/**
 * `vdr-access` Edge Function entry (Deno / Supabase Edge runtime).
 *
 * Builds the real dependencies for `createVdrAccessHandler`. Secrets are read from
 * `Deno.env` and are NEVER logged. The service-role client is used ONLY for:
 *   storage.createSignedUrl, storage.remove, record_vdr_sign_result, finalize_vdr_discard,
 * and only after the handler has verified the caller's JWT and the user-scoped authorize RPC
 * succeeded. This file is excluded from the root `tsc` (it uses Deno globals).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  type AdminRemoveResult,
  type AdminSignResult,
  createVdrAccessHandler,
  extractBearerToken,
  type LogFields,
  type RpcResult,
} from "./handler.ts";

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
const SUPABASE_SERVICE_ROLE_KEY = requireEnv("SUPABASE_SERVICE_ROLE_KEY");

const NO_SESSION = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } as const;

/** Anon client used only for JWT verification (getClaims). */
const verifierClient: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: NO_SESSION });

/** Service-role client. Never handed a user token; never used for authorize RPCs. */
const adminClient: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: NO_SESSION });

function userClient(token: string): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: NO_SESSION,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

function toRpcResult(result: { data: unknown; error: { code?: string; message?: string } | null }): RpcResult {
  return {
    data: result.data,
    error: result.error ? { code: result.error.code, message: result.error.message } : null,
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const handler = createVdrAccessHandler({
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
    return toRpcResult(await userClient(token).rpc(fn, args));
  },

  async adminSign(bucket, path, ttlSeconds): Promise<AdminSignResult> {
    const { data, error } = await adminClient.storage.from(bucket).createSignedUrl(path, ttlSeconds);
    if (error || !data || typeof data.signedUrl !== "string") return { ok: false };
    return { ok: true, signedUrl: data.signedUrl };
  },

  async adminRemove(bucket, path): Promise<AdminRemoveResult> {
    const { error } = await adminClient.storage.from(bucket).remove([path]);
    return error ? { ok: false } : { ok: true };
  },

  async adminRpc(fn, args): Promise<RpcResult> {
    return toRpcResult(await adminClient.rpc(fn, args));
  },

  log(event: string, fields: LogFields): void {
    console.log(JSON.stringify({ fn: "vdr-access", event, ...fields }));
  },
});

Deno.serve(handler);
