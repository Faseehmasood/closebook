/**
 * `vdr-access` Edge Function core (Cycle 5). Pure logic: no Deno globals and no URL imports,
 * so it runs under Vitest (node) and typechecks with the root tsconfig. `index.ts` wires the
 * real Supabase clients in as `deps`.
 *
 * Trust model (approved blueprint):
 *   1. The caller's JWT is cryptographically verified (`verifyCaller`).
 *   2. Live access is authorized by a USER-SCOPED RPC (`authorize_vdr_access` /
 *      `authorize_vdr_discard`) run with the caller's own token, fresh on every request.
 *   3. Only then does the service role sign / remove the object whose bucket and path came
 *      from that RPC, and record the outcome through a service-role-only RPC.
 *
 * Never logged and never placed in a response other than the sign success body: the
 * Authorization header, tokens, the service key, the signed URL and the storage path.
 */
import { z } from "zod";

// -----------------------------------------------------------------------------
// Constants (must match the migration and src/lib/schemas/vdr.ts)
// -----------------------------------------------------------------------------
export const VDR_BUCKET = "vdr-documents";
export const VDR_SIGNED_URL_TTL_SECONDS = 60;
const MAX_BODY_BYTES = 4096;
const MAX_SIGNED_URL_LENGTH = 4096;

/** Storage path shape produced by the migration: org/<uuid>/doc/<uuid>/v/<uuid>.pdf */
const STORAGE_PATH_PATTERN = /^org\/[0-9a-f-]{36}\/doc\/[0-9a-f-]{36}\/v\/[0-9a-f-]{36}\.pdf$/;
/** Same rule as `explicitTimezoneTimestampSchema` in src/lib/schemas/organizations.ts. */
const EXPLICIT_TZ_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/i;
const BEARER_PATTERN = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/;

// -----------------------------------------------------------------------------
// Public types
// -----------------------------------------------------------------------------
export type VdrAccessErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "SANDBOX_LOCKED"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "INVALID_STATE"
  | "SIGN_FAILED"
  | "METHOD_NOT_ALLOWED"
  | "OPERATION_FAILED";

export interface RpcError {
  code?: string;
  message?: string;
}

export interface RpcResult {
  data: unknown;
  error: RpcError | null;
}

/** RPCs that MUST run with the caller's JWT (user-scoped client). */
export type UserRpcName = "authorize_vdr_access" | "authorize_vdr_discard";
/** RPCs granted to service_role only. */
export type AdminRpcName = "record_vdr_sign_result" | "finalize_vdr_discard";

export type LogFieldValue = string | number | boolean | null;
export type LogFields = Readonly<Record<string, LogFieldValue>>;

export type AdminSignResult = { ok: true; signedUrl: string } | { ok: false };
export type AdminRemoveResult = { ok: true } | { ok: false };

export interface VdrAccessDeps {
  /** Cryptographically verifies the bearer JWT. Returns null for anything not a valid user token. */
  verifyCaller(authHeader: string): Promise<{ userId: string } | null>;
  /** RPC through a client bound to the caller's token (RLS / auth.uid() apply). */
  userRpc(token: string, fn: UserRpcName, args: Readonly<Record<string, string>>): Promise<RpcResult>;
  /** Service-role signed URL for exactly one object. */
  adminSign(bucket: string, path: string, ttlSeconds: number): Promise<AdminSignResult>;
  /** Service-role removal of exactly one object. */
  adminRemove(bucket: string, path: string): Promise<AdminRemoveResult>;
  /** Service-role RPC (record / finalize only). */
  adminRpc(fn: AdminRpcName, args: Readonly<Record<string, string | boolean | null>>): Promise<RpcResult>;
  /** Structured logger. Receives ids and codes only. */
  log(event: string, fields: LogFields): void;
  /** Clock (ms since epoch); injectable for tests. */
  now?(): number;
}

export interface VdrSignSuccessBody {
  signedUrl: string;
  expiresAt: string;
  attemptId: string;
}

export interface VdrDiscardSuccessBody {
  versionId: string;
  status: "discarded" | "failed";
  documentDiscarded: boolean;
}

export interface VdrErrorBody {
  error: { code: VdrAccessErrorCode };
}

// -----------------------------------------------------------------------------
// Zod schemas: request body and every RPC result
// -----------------------------------------------------------------------------
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export const vdrAccessRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sign"), organizationId: uuid, documentId: uuid }).strict(),
  z.object({ action: z.literal("discard"), organizationId: uuid, versionId: uuid }).strict(),
]);
export type VdrAccessRequestBody = z.infer<typeof vdrAccessRequestSchema>;

/** Stage 1: only the attempt id, so a malformed remainder can still be recorded as sign_failed. */
const authorizeAccessAttemptSchema = z.object({ attempt_id: uuid });

const authorizeAccessResultSchema = z.object({
  attempt_id: uuid,
  organization_id: uuid,
  document_id: uuid,
  version_id: uuid,
  bucket: z.string(),
  storage_path: z.string(),
  ttl_seconds: z.number().int(),
});

const recordSignResultSchema = z.object({
  log_id: uuid,
  attempt_id: uuid,
  event: z.literal("signed"),
  expires_at: z.string().regex(EXPLICIT_TZ_TIMESTAMP).nullable(),
});

const authorizeDiscardResultSchema = z.object({
  version_id: uuid,
  document_id: uuid,
  organization_id: uuid,
  bucket: z.string(),
  storage_path: z.string(),
});

/**
 * `failed` is a valid outcome (e.g. `object_reappeared`: an in-flight upload landed after the
 * removal); it is passed through so the caller can retry. A failed version never discards
 * its document.
 */
const finalizeDiscardResultSchema = z
  .object({
    version_id: uuid,
    status: z.enum(["discarded", "failed"]),
    document_discarded: z.boolean(),
  })
  .refine((value) => value.status === "discarded" || !value.document_discarded);

const signedUrlSchema = z
  .string()
  .max(MAX_SIGNED_URL_LENGTH)
  .url()
  .refine((value) => {
    try {
      return new URL(value).protocol === "https:" && value.startsWith("https://");
    } catch {
      return false;
    }
  });

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------
const STATUS_BY_CODE: Readonly<Record<VdrAccessErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  SANDBOX_LOCKED: 403,
  NOT_FOUND: 404,
  VALIDATION_ERROR: 400,
  INVALID_STATE: 409,
  SIGN_FAILED: 502,
  METHOD_NOT_ALLOWED: 405,
  OPERATION_FAILED: 500,
};

/** [message prefix, required SQLSTATE, code]: a prefix is trusted only with its own SQLSTATE. */
const RPC_PREFIX_RULES: readonly (readonly [string, string, VdrAccessErrorCode])[] = [
  ["SANDBOX_LOCKED:", "42501", "SANDBOX_LOCKED"],
  ["ARCHIVED_RECORD:", "42501", "FORBIDDEN"],
  ["FORBIDDEN:", "42501", "FORBIDDEN"],
  ["NOT_FOUND:", "P0002", "NOT_FOUND"],
  ["VALIDATION_ERROR:", "22023", "VALIDATION_ERROR"],
  ["INVALID_STATE:", "P0001", "INVALID_STATE"],
];

/** Maps an RPC error to a short code. Raw database text is never forwarded. */
export function mapRpcError(error: RpcError): VdrAccessErrorCode {
  const message = typeof error.message === "string" ? error.message : "";
  for (const [prefix, sqlstate, code] of RPC_PREFIX_RULES) {
    if (error.code === sqlstate && message.startsWith(prefix)) return code;
  }
  switch (error.code) {
    case "PGRST301": // JWT invalid / expired at PostgREST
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
  const match = BEARER_PATTERN.exec(authHeader.trim());
  return match?.[1] ?? null;
}

const JSON_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function json(status: number, body: VdrSignSuccessBody | VdrDiscardSuccessBody | VdrErrorBody): Response {
  const headers: Record<string, string> = { ...JSON_HEADERS };
  if (status === 405) headers.Allow = "POST";
  return new Response(JSON.stringify(body), { status, headers });
}

function errorResponse(code: VdrAccessErrorCode): Response {
  return json(STATUS_BY_CODE[code], { error: { code } });
}

function toIsoTimestamp(value: string): string | null {
  const normalised = value
    .replace(" ", "T")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
    .replace(/([+-]\d{2})$/, "$1:00");
  const parsed = new Date(normalised);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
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

// -----------------------------------------------------------------------------
// Handler
// -----------------------------------------------------------------------------
export function createVdrAccessHandler(deps: VdrAccessDeps): (req: Request) => Promise<Response> {
  const now = (): number => (deps.now ? deps.now() : Date.now());

  async function recordSignFailed(attemptId: string, organizationId: string, reason: string): Promise<void> {
    try {
      const result = await deps.adminRpc("record_vdr_sign_result", {
        p_attempt_id: attemptId,
        p_outcome: "sign_failed",
        p_error_code: reason,
      });
      deps.log("vdr_access.sign_failed_recorded", {
        action: "sign",
        organizationId,
        attemptId,
        outcome: result.error ? "record_failed" : reason,
      });
    } catch {
      deps.log("vdr_access.sign_failed_recorded", {
        action: "sign",
        organizationId,
        attemptId,
        outcome: "record_failed",
      });
    }
  }

  async function handleSign(
    token: string,
    body: Extract<VdrAccessRequestBody, { action: "sign" }>,
  ): Promise<Response> {
    const { organizationId, documentId } = body;

    // Fresh live check on EVERY request (including retries). Never cached.
    const authorized = await deps.userRpc(token, "authorize_vdr_access", {
      p_org: organizationId,
      p_document: documentId,
    });
    if (authorized.error) {
      const code = mapRpcError(authorized.error);
      deps.log("vdr_access.denied", { action: "sign", organizationId, outcome: code });
      return errorResponse(code);
    }

    const attempt = authorizeAccessAttemptSchema.safeParse(authorized.data);
    if (!attempt.success) {
      deps.log("vdr_access.sign_failed", { action: "sign", organizationId, outcome: "invalid_authorize_result" });
      return errorResponse("SIGN_FAILED");
    }
    const attemptId = attempt.data.attempt_id;

    // Bucket, path, version and TTL come ONLY from the RPC result, and must match the request.
    const grant = authorizeAccessResultSchema.safeParse(authorized.data);
    const pathPrefix = `org/${organizationId}/doc/${documentId}/`;
    if (
      !grant.success ||
      grant.data.organization_id !== organizationId ||
      grant.data.document_id !== documentId ||
      grant.data.bucket !== VDR_BUCKET ||
      grant.data.ttl_seconds !== VDR_SIGNED_URL_TTL_SECONDS ||
      !grant.data.storage_path.startsWith(pathPrefix) ||
      !grant.data.storage_path.endsWith(`/v/${grant.data.version_id}.pdf`) ||
      !STORAGE_PATH_PATTERN.test(grant.data.storage_path)
    ) {
      await recordSignFailed(attemptId, organizationId, "path_mismatch");
      deps.log("vdr_access.sign_failed", { action: "sign", organizationId, attemptId, outcome: "path_mismatch" });
      return errorResponse("SIGN_FAILED");
    }

    let signed: AdminSignResult;
    try {
      signed = await deps.adminSign(grant.data.bucket, grant.data.storage_path, grant.data.ttl_seconds);
    } catch {
      signed = { ok: false };
    }
    if (!signed.ok) {
      await recordSignFailed(attemptId, organizationId, "storage_sign_error");
      deps.log("vdr_access.sign_failed", { action: "sign", organizationId, attemptId, outcome: "storage_sign_error" });
      return errorResponse("SIGN_FAILED");
    }

    const url = signedUrlSchema.safeParse(signed.signedUrl);
    if (!url.success) {
      await recordSignFailed(attemptId, organizationId, "invalid_signed_url");
      deps.log("vdr_access.sign_failed", { action: "sign", organizationId, attemptId, outcome: "invalid_signed_url" });
      return errorResponse("SIGN_FAILED");
    }

    // The URL is released ONLY after the `signed` audit row is durably recorded.
    let recorded: RpcResult;
    try {
      recorded = await deps.adminRpc("record_vdr_sign_result", {
        p_attempt_id: attemptId,
        p_outcome: "signed",
        p_error_code: null,
      });
    } catch {
      recorded = { data: null, error: { code: "THROWN" } };
    }
    const record = recorded.error ? null : recordSignResultSchema.safeParse(recorded.data);
    if (!record || !record.success || record.data.attempt_id !== attemptId) {
      // Drop the URL. Best effort: if the `signed` row was NOT written, record the failure;
      // if it was, the database rejects this second outcome (ALREADY_RECORDED).
      await recordSignFailed(attemptId, organizationId, "record_failed");
      deps.log("vdr_access.sign_failed", { action: "sign", organizationId, attemptId, outcome: "record_failed" });
      return errorResponse("SIGN_FAILED");
    }

    const expiresAt =
      (record.data.expires_at !== null ? toIsoTimestamp(record.data.expires_at) : null) ??
      new Date(now() + VDR_SIGNED_URL_TTL_SECONDS * 1000).toISOString();

    deps.log("vdr_access.signed", { action: "sign", organizationId, attemptId, outcome: "signed" });
    return json(200, { signedUrl: url.data, expiresAt, attemptId });
  }

  async function finalizeDiscardFailure(versionId: string, organizationId: string): Promise<void> {
    try {
      const result = await deps.adminRpc("finalize_vdr_discard", { p_version: versionId, p_success: false });
      deps.log("vdr_access.discard_reverted", {
        action: "discard",
        organizationId,
        versionId,
        outcome: result.error ? "finalize_failed" : "reverted_to_failed",
      });
    } catch {
      deps.log("vdr_access.discard_reverted", {
        action: "discard",
        organizationId,
        versionId,
        outcome: "finalize_failed",
      });
    }
  }

  async function handleDiscard(
    token: string,
    body: Extract<VdrAccessRequestBody, { action: "discard" }>,
  ): Promise<Response> {
    const { organizationId, versionId } = body;

    const authorized = await deps.userRpc(token, "authorize_vdr_discard", {
      p_org: organizationId,
      p_version: versionId,
    });
    if (authorized.error) {
      const code = mapRpcError(authorized.error);
      deps.log("vdr_access.denied", { action: "discard", organizationId, versionId, outcome: code });
      return errorResponse(code);
    }

    // The version is now `discarding`; any failure below must revert it (finalize false).
    const grant = authorizeDiscardResultSchema.safeParse(authorized.data);
    if (
      !grant.success ||
      grant.data.organization_id !== organizationId ||
      grant.data.version_id !== versionId ||
      grant.data.bucket !== VDR_BUCKET ||
      !grant.data.storage_path.startsWith(`org/${organizationId}/doc/${grant.data.document_id}/`) ||
      !grant.data.storage_path.endsWith(`/v/${grant.data.version_id}.pdf`) ||
      !STORAGE_PATH_PATTERN.test(grant.data.storage_path)
    ) {
      await finalizeDiscardFailure(versionId, organizationId);
      deps.log("vdr_access.discard_failed", { action: "discard", organizationId, versionId, outcome: "path_mismatch" });
      return errorResponse("OPERATION_FAILED");
    }

    let removed: AdminRemoveResult;
    try {
      removed = await deps.adminRemove(grant.data.bucket, grant.data.storage_path);
    } catch {
      removed = { ok: false };
    }
    if (!removed.ok) {
      await finalizeDiscardFailure(versionId, organizationId);
      deps.log("vdr_access.discard_failed", { action: "discard", organizationId, versionId, outcome: "remove_failed" });
      return json(502, { error: { code: "OPERATION_FAILED" } });
    }

    let finalized: RpcResult;
    try {
      finalized = await deps.adminRpc("finalize_vdr_discard", { p_version: versionId, p_success: true });
    } catch {
      finalized = { data: null, error: { code: "THROWN" } };
    }
    if (finalized.error) {
      const code = mapRpcError(finalized.error);
      deps.log("vdr_access.discard_failed", { action: "discard", organizationId, versionId, outcome: "finalize_failed" });
      return errorResponse(code);
    }
    const result = finalizeDiscardResultSchema.safeParse(finalized.data);
    if (!result.success || result.data.version_id !== versionId) {
      deps.log("vdr_access.discard_failed", {
        action: "discard",
        organizationId,
        versionId,
        outcome: "invalid_finalize_result",
      });
      return errorResponse("OPERATION_FAILED");
    }

    deps.log("vdr_access.discarded", {
      action: "discard",
      organizationId,
      versionId,
      outcome: result.data.status,
    });
    return json(200, {
      versionId: result.data.version_id,
      status: result.data.status,
      documentDiscarded: result.data.document_discarded,
    });
  }

  return async function handle(req: Request): Promise<Response> {
    try {
      if (req.method !== "POST") {
        deps.log("vdr_access.rejected", { outcome: "METHOD_NOT_ALLOWED" });
        return errorResponse("METHOD_NOT_ALLOWED");
      }

      const authHeader = req.headers.get("authorization");
      const token = extractBearerToken(authHeader);
      if (token === null || authHeader === null) {
        deps.log("vdr_access.rejected", { outcome: "UNAUTHENTICATED" });
        return errorResponse("UNAUTHENTICATED");
      }
      let caller: { userId: string } | null;
      try {
        caller = await deps.verifyCaller(authHeader);
      } catch {
        caller = null;
      }
      if (caller === null || !z.string().uuid().safeParse(caller.userId).success) {
        deps.log("vdr_access.rejected", { outcome: "UNAUTHENTICATED" });
        return errorResponse("UNAUTHENTICATED");
      }

      const parsed = vdrAccessRequestSchema.safeParse(await readJsonBody(req));
      if (!parsed.success) {
        deps.log("vdr_access.rejected", { outcome: "VALIDATION_ERROR" });
        return errorResponse("VALIDATION_ERROR");
      }

      return parsed.data.action === "sign"
        ? await handleSign(token, parsed.data)
        : await handleDiscard(token, parsed.data);
    } catch {
      // Never echo the error: it could carry a URL, path or token.
      deps.log("vdr_access.unhandled", { outcome: "OPERATION_FAILED" });
      return errorResponse("OPERATION_FAILED");
    }
  };
}
