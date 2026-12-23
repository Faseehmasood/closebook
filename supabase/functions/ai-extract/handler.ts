/**
 * `ai-extract` Edge Function core (Cycle 7). Pure logic: no Deno globals, no SDK and no URL
 * imports, so it runs under Vitest (node) and typechecks with the root tsconfig. `index.ts`
 * wires the real Supabase and Gemini clients in as `deps`.
 *
 * Trust model:
 *   1. The caller's JWT is cryptographically verified (`verifyCaller`).
 *   2. `authorize_ai_extraction` runs with the caller's own token (permission, eligibility,
 *      quota, source text).
 *   3. The model sees the source as untrusted data; its output is parsed and checked here.
 *   4. Only then does the service role call `record_ai_suggestion`, which creates a `pending`
 *      row. Nothing in this function can change a deal.
 *
 * Never logged or returned: tokens, keys, source text, quotes, amounts, provider error text.
 */
import { z } from "zod";
import { parseQuotedAmount } from "./amount.ts";
import { expandQuote } from "./evidence.ts";
import { buildPrompt, SYSTEM_INSTRUCTION } from "./prompt.ts";
import {
  type AiExtractRequestBody,
  aiExtractRequestSchema,
  authorizeResultSchema,
  MAX_QUOTE_CODE_POINTS,
  MODEL_OUTPUT_JSON_SCHEMA,
  modelOutputSchema,
  recordResultSchema,
  type SuggestionStatus,
} from "./schema.ts";

export const DEFAULT_GEMINI_MODEL = "gemini-helium";
export const AI_EXTRACT_TIMEOUT_MS = 40_000;
const MODEL_ID_PATTERN = /^[a-z0-9.-]{1,100}$/;
const MAX_BODY_BYTES = 4096;
const BEARER_PATTERN = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/;

// -----------------------------------------------------------------------------
// Public types
// -----------------------------------------------------------------------------
export type AiExtractErrorCode =
  | "UNAUTHENTICATED"
  | "VALIDATION_ERROR"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "SANDBOX_LOCKED"
  | "ARCHIVED_RECORD"
  | "FUND_NOT_RAISING"
  | "INVALID_TRANSITION"
  | "NO_SOURCE_TEXT"
  | "INPUT_TOO_LARGE"
  | "RATE_LIMITED"
  | "SOURCE_CHANGED"
  | "CURRENCY_MISMATCH"
  | "AI_BLOCKED"
  | "AI_TRUNCATED"
  | "AI_INVALID_OUTPUT"
  | "AI_TIMEOUT"
  | "AI_BUSY"
  | "AI_UNAVAILABLE"
  | "NOT_CONFIGURED"
  | "METHOD_NOT_ALLOWED"
  | "OPERATION_FAILED";

export type AiExtractSuccessBody =
  | { success: true; outcome: "created" | "existing"; suggestionId: string; status: SuggestionStatus }
  | { success: true; outcome: "no_commitment_found" };

export interface AiExtractErrorBody {
  success: false;
  code: AiExtractErrorCode;
}

export interface RpcError {
  code?: string;
  message?: string;
}

export interface RpcResult {
  data: unknown;
  error: RpcError | null;
}

export interface GenerateRequest {
  model: string;
  systemInstruction: string;
  contents: string;
  responseJsonSchema: unknown;
  signal: AbortSignal;
}

export interface GenerateResult {
  finishReason?: string;
  /** Set by the provider when the prompt itself was refused. */
  blockReason?: string;
  text?: string;
  promptTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

/** The complete log allow-list. */
export interface LogFields {
  organizationId?: string;
  communicationId?: string;
  suggestionId?: string;
  outcome?: string;
  finishReason?: string;
  model?: string;
  latencyMs?: number;
  inputBytes?: number;
  promptTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface AiExtractDeps {
  verifyCaller(authHeader: string): Promise<{ userId: string } | null>;
  /** RPC through a client bound to the caller's token (RLS / auth.uid() apply). */
  userRpc(token: string, fn: "authorize_ai_extraction", args: Readonly<Record<string, string>>): Promise<RpcResult>;
  /** Service-role RPC (record only). */
  adminRpc(fn: "record_ai_suggestion", args: Readonly<Record<string, string | number>>): Promise<RpcResult>;
  /** One model call. Throws on transport / provider errors. */
  generate(request: GenerateRequest): Promise<GenerateResult>;
  /** Whether the Gemini key is present. The key itself never reaches this module. */
  hasApiKey: boolean;
  /** Raw `GEMINI_MODEL` value. */
  modelSetting: string | undefined;
  log(event: string, fields: LogFields): void;
  now?(): number;
  nonce?(): string;
  timeoutMs?: number;
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------
const STATUS_BY_CODE: Readonly<Record<AiExtractErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  VALIDATION_ERROR: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  SANDBOX_LOCKED: 403,
  ARCHIVED_RECORD: 409,
  FUND_NOT_RAISING: 409,
  INVALID_TRANSITION: 409,
  NO_SOURCE_TEXT: 422,
  INPUT_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  SOURCE_CHANGED: 409,
  CURRENCY_MISMATCH: 422,
  AI_BLOCKED: 422,
  AI_TRUNCATED: 502,
  AI_INVALID_OUTPUT: 502,
  AI_TIMEOUT: 504,
  AI_BUSY: 503,
  AI_UNAVAILABLE: 502,
  NOT_CONFIGURED: 503,
  METHOD_NOT_ALLOWED: 405,
  OPERATION_FAILED: 500,
};

/** [message prefix, required SQLSTATE, code]: a prefix is trusted only with its own SQLSTATE. */
const RPC_PREFIX_RULES: readonly (readonly [string, string, AiExtractErrorCode])[] = [
  ["SANDBOX_LOCKED:", "42501", "SANDBOX_LOCKED"],
  ["ARCHIVED_RECORD:", "42501", "ARCHIVED_RECORD"],
  ["FORBIDDEN:", "42501", "FORBIDDEN"],
  ["NOT_FOUND:", "P0002", "NOT_FOUND"],
  ["VALIDATION_ERROR:", "22023", "VALIDATION_ERROR"],
  ["FUND_NOT_RAISING:", "P0001", "FUND_NOT_RAISING"],
  ["INVALID_TRANSITION:", "P0001", "INVALID_TRANSITION"],
  ["NO_SOURCE_TEXT:", "P0001", "NO_SOURCE_TEXT"],
  ["INPUT_TOO_LARGE:", "P0001", "INPUT_TOO_LARGE"],
  ["RATE_LIMITED:", "P0001", "RATE_LIMITED"],
  ["SOURCE_CHANGED:", "P0001", "SOURCE_CHANGED"],
  ["CURRENCY_MISMATCH:", "P0001", "CURRENCY_MISMATCH"],
  ["EVIDENCE_NOT_FOUND:", "P0001", "AI_INVALID_OUTPUT"],
];

/** Maps an RPC error to a short code. Raw database text is never forwarded. */
export function mapRpcError(error: RpcError): AiExtractErrorCode {
  const message = typeof error.message === "string" ? error.message : "";
  for (const [prefix, sqlstate, code] of RPC_PREFIX_RULES) {
    if (error.code === sqlstate && message.startsWith(prefix)) return code;
  }
  switch (error.code) {
    case "PGRST301":
    case "PGRST302":
    case "PGRST303":
      return "UNAUTHENTICATED";
    case "22P02":
      return "VALIDATION_ERROR";
    case "42501":
      return "FORBIDDEN";
    case "P0002":
      return "NOT_FOUND";
    default:
      return "OPERATION_FAILED";
  }
}

/** Extracts a compact-JWS bearer token. Returns null for anything else. */
export function extractBearerToken(authHeader: string | null): string | null {
  if (authHeader === null || authHeader.length > 8192) return null;
  return BEARER_PATTERN.exec(authHeader.trim())?.[1] ?? null;
}

/** Blank -> default; anything that is not a plain model id -> null (not configured). */
export function resolveModel(setting: string | undefined): string | null {
  const model = setting?.trim() || DEFAULT_GEMINI_MODEL;
  return MODEL_ID_PATTERN.test(model) ? model : null;
}

const BLOCKED_REASONS: ReadonlySet<string> = new Set([
  "SAFETY",
  "RECITATION",
  "LANGUAGE",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
]);

function finishFailure(result: GenerateResult): AiExtractErrorCode | null {
  if (result.blockReason) return "AI_BLOCKED";
  if (result.finishReason === "STOP") return null;
  if (result.finishReason === "MAX_TOKENS") return "AI_TRUNCATED";
  if (result.finishReason !== undefined && BLOCKED_REASONS.has(result.finishReason)) return "AI_BLOCKED";
  return "AI_INVALID_OUTPUT";
}

/** Classifies a thrown provider error from its status / name only; the message is never read. */
function providerFailure(error: unknown): AiExtractErrorCode {
  const shape = z.object({ status: z.number().optional(), name: z.string().optional() }).safeParse(error);
  const { status, name } = shape.success ? shape.data : { status: undefined, name: undefined };
  if (status === 429 || status === 503) return "AI_BUSY";
  if (status === 408 || status === 504 || name === "AbortError" || name === "TimeoutError") return "AI_TIMEOUT";
  return "AI_UNAVAILABLE";
}

function safeCount(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function json(status: number, body: AiExtractSuccessBody | AiExtractErrorBody): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (status === 405) headers.Allow = "POST";
  return new Response(JSON.stringify(body), { status, headers });
}

function errorResponse(code: AiExtractErrorCode): Response {
  return json(STATUS_BY_CODE[code], { success: false, code });
}

async function readJsonBody(req: Request): Promise<unknown> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > MAX_BODY_BYTES) return undefined;
  const text = await req.text();
  if (text.length === 0 || text.length > MAX_BODY_BYTES) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Bounds the whole model call, including SDK retries, even if the SDK ignores the signal. */
async function generateWithTimeout(
  deps: AiExtractDeps,
  request: Omit<GenerateRequest, "signal">,
): Promise<GenerateResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
    }, deps.timeoutMs ?? AI_EXTRACT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([deps.generate({ ...request, signal: controller.signal }), expired]);
  } finally {
    clearTimeout(timer);
  }
}

// -----------------------------------------------------------------------------
// Handler
// -----------------------------------------------------------------------------
export function createAiExtractHandler(deps: AiExtractDeps): (req: Request) => Promise<Response> {
  const now = (): number => (deps.now ? deps.now() : Date.now());

  async function extract(token: string, userId: string, body: AiExtractRequestBody): Promise<Response> {
    const { organizationId, communicationId, dealId } = body;
    const ids = { organizationId, communicationId };
    const fail = (code: AiExtractErrorCode, extra: LogFields = {}): Response => {
      deps.log("ai_extract.failed", { ...ids, ...extra, outcome: code });
      return errorResponse(code);
    };

    // Checked before authorize so a misconfigured deployment consumes no quota.
    const model = resolveModel(deps.modelSetting);
    if (!deps.hasApiKey || model === null) return fail("NOT_CONFIGURED");

    const authorized = await deps.userRpc(token, "authorize_ai_extraction", {
      p_org: organizationId,
      p_communication: communicationId,
      p_deal: dealId,
    });
    if (authorized.error) return fail(mapRpcError(authorized.error));
    const grant = authorizeResultSchema.safeParse(authorized.data);
    if (!grant.success) return fail("OPERATION_FAILED");

    if (grant.data.existing !== null) {
      const { suggestion_id: suggestionId, status } = grant.data.existing;
      deps.log("ai_extract.completed", { ...ids, suggestionId, outcome: "existing" });
      return json(200, { success: true, outcome: "existing", suggestionId, status });
    }

    const { source, currency, requested_by: requestedBy } = grant.data;
    if (requestedBy !== userId) return fail("OPERATION_FAILED");

    const contents = buildPrompt(source, deps.nonce ? deps.nonce() : crypto.randomUUID());
    const inputBytes = new TextEncoder().encode(contents).length;
    const startedAt = now();
    let result: GenerateResult;
    try {
      result = await generateWithTimeout(deps, {
        model,
        systemInstruction: SYSTEM_INSTRUCTION,
        contents,
        responseJsonSchema: MODEL_OUTPUT_JSON_SCHEMA,
      });
    } catch (error) {
      return fail(providerFailure(error), { model, inputBytes, latencyMs: now() - startedAt });
    }

    const { finishReason } = result;
    const meta: LogFields = {
      model,
      inputBytes,
      latencyMs: now() - startedAt,
      finishReason:
        finishReason === undefined ? undefined : /^[A-Z_]{1,40}$/.test(finishReason) ? finishReason : "UNKNOWN",
      promptTokens: safeCount(result.promptTokens),
      outputTokens: safeCount(result.outputTokens),
      totalTokens: safeCount(result.totalTokens),
    };

    const unfinished = finishFailure(result);
    if (unfinished !== null) return fail(unfinished, meta);

    let raw: unknown;
    try {
      raw = JSON.parse(result.text ?? "");
    } catch {
      return fail("AI_INVALID_OUTPUT", meta);
    }
    const output = modelOutputSchema.safeParse(raw);
    if (!output.success) return fail("AI_INVALID_OUTPUT", meta);

    const nothingFound = (): Response => {
      deps.log("ai_extract.completed", { ...ids, ...meta, outcome: "no_commitment_found" });
      return json(200, { success: true, outcome: "no_commitment_found" });
    };
    const { commitment } = output.data;
    if (commitment === null) return nothingFound();

    const { evidence_quote: quote, amount_text: amountText } = commitment;
    if (!source.body_text.includes(quote) || !quote.includes(amountText)) {
      return fail("AI_INVALID_OUTPUT", meta);
    }
    // The recorded evidence is the whole sentence, never the model's own clipping of it.
    const evidence = expandQuote(source.body_text, quote, MAX_QUOTE_CODE_POINTS);
    if (evidence === null) return fail("AI_INVALID_OUTPUT", meta);
    const amount = parseQuotedAmount(evidence, amountText);
    if (amount === null) return nothingFound();
    if (amount.currency !== currency) return fail("CURRENCY_MISMATCH", meta);

    const recorded = await deps.adminRpc("record_ai_suggestion", {
      p_org: organizationId,
      p_communication: communicationId,
      p_deal: dealId,
      p_requested_by: requestedBy,
      p_source_event_id: source.source_event_id,
      p_proposed_amount_cents: amount.cents,
      p_currency: amount.currency,
      p_evidence_quote: evidence,
      p_model: model,
    });
    if (recorded.error) return fail(mapRpcError(recorded.error), meta);
    const record = recordResultSchema.safeParse(recorded.data);
    if (!record.success) return fail("OPERATION_FAILED", meta);

    const { suggestion_id: suggestionId, status, created } = record.data;
    const outcome = created ? "created" : "existing";
    deps.log("ai_extract.completed", { ...ids, ...meta, suggestionId, outcome });
    return json(200, { success: true, outcome, suggestionId, status });
  }

  return async function handle(req: Request): Promise<Response> {
    const reject = (code: AiExtractErrorCode): Response => {
      deps.log("ai_extract.rejected", { outcome: code });
      return errorResponse(code);
    };
    try {
      if (req.method !== "POST") return reject("METHOD_NOT_ALLOWED");

      const authHeader = req.headers.get("authorization");
      const token = extractBearerToken(authHeader);
      if (token === null || authHeader === null) return reject("UNAUTHENTICATED");
      let caller: { userId: string } | null;
      try {
        caller = await deps.verifyCaller(authHeader);
      } catch {
        caller = null;
      }
      if (caller === null || !z.string().uuid().safeParse(caller.userId).success) {
        return reject("UNAUTHENTICATED");
      }

      const parsed = aiExtractRequestSchema.safeParse(await readJsonBody(req));
      if (!parsed.success) return reject("VALIDATION_ERROR");

      return await extract(token, caller.userId.toLowerCase(), parsed.data);
    } catch {
      // Never echo the error: it could carry source text or a token.
      return reject("OPERATION_FAILED");
    }
  };
}
