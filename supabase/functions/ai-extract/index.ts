/**
 * `ai-extract` Edge Function entry (Deno / Supabase Edge runtime).
 *
 * Builds the real dependencies for `createAiExtractHandler`. Secrets are read from `Deno.env`
 * and are NEVER logged. The service-role client is used ONLY for `record_ai_suggestion`, after
 * the handler has verified the caller's JWT and the user-scoped authorize RPC succeeded.
 * The only module that imports the Gemini SDK. Excluded from the root `tsc` (Deno globals).
 */
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  createAiExtractHandler,
  extractBearerToken,
  type GenerateRequest,
  type GenerateResult,
  type LogFields,
  type RpcResult,
} from "./handler.ts";

const PROVIDER_ATTEMPT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_TOKENS = 2048;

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
// Optional at boot: without it the handler answers NOT_CONFIGURED.
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY")?.trim();

const NO_SESSION = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } as const;

/** Anon client used only for JWT verification (getClaims). */
const verifierClient: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: NO_SESSION });

/** Service-role client. Never handed a user token; never used for authorize RPCs. */
const adminClient: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: NO_SESSION });

const gemini = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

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

async function generate(request: GenerateRequest): Promise<GenerateResult> {
  if (gemini === null) throw new Error("Gemini is not configured");
  // No tools: the model can only return text.
  const response = await gemini.models.generateContent({
    model: request.model,
    contents: request.contents,
    config: {
      systemInstruction: request.systemInstruction,
      responseMimeType: "application/json",
      responseJsonSchema: request.responseJsonSchema,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      abortSignal: request.signal,
      httpOptions: { timeout: PROVIDER_ATTEMPT_TIMEOUT_MS, retryOptions: { attempts: 2 } },
    },
  });
  return {
    finishReason: response.candidates?.[0]?.finishReason,
    blockReason: response.promptFeedback?.blockReason,
    text: response.text,
    promptTokens: response.usageMetadata?.promptTokenCount,
    outputTokens: response.usageMetadata?.candidatesTokenCount,
    totalTokens: response.usageMetadata?.totalTokenCount,
  };
}

const handler = createAiExtractHandler({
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

  async adminRpc(fn, args): Promise<RpcResult> {
    return toRpcResult(await adminClient.rpc(fn, args));
  },

  generate,
  hasApiKey: gemini !== null,
  modelSetting: Deno.env.get("GEMINI_MODEL"),

  log(event: string, fields: LogFields): void {
    console.log(JSON.stringify({ fn: "ai-extract", event, ...fields }));
  },
});

Deno.serve(handler);
