/**
 * `sync-connections` Edge Function core (Cycle 6): create a sync connection or rotate its
 * signing key. Pure logic (no Deno globals, no URL imports); `index.ts` wires the clients.
 *
 * There is NO service_role here. The caller's JWT is verified, the secret is generated and
 * encrypted in memory, and the database RPC (run with the caller's own token) authorizes the
 * user and stores ciphertext only. The plaintext secret exists only in the success body.
 */
import { z } from "zod";
import * as syncCrypto from "../_shared/sync-crypto.ts";
import * as wire from "../_shared/sync-event-schema.ts";

export const SYNC_INGEST_PATH = "/functions/v1/sync-ingest";
export const ROTATION_GRACE_SECONDS = { none: 0, "24h": 86400 } as const;
const MAX_BODY_BYTES = 4096;
const MAX_KEY_VERSION = 1_000_000;
const BEARER_PATTERN = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/;
const EXPLICIT_TZ_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/i;

// -----------------------------------------------------------------------------
// Schemas (mirror src/lib/schemas/communications.ts; asserted in tests)
// -----------------------------------------------------------------------------
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value) && value.isWellFormed());

export const syncConnectionsRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), organizationId: uuid, label }).strict(),
  z
    .object({
      action: z.literal("rotate"),
      organizationId: uuid,
      connectionId: uuid,
      expectedKeyVersion: z
        .number()
        .int()
        .min(1)
        .max(MAX_KEY_VERSION - 1),
      grace: z.enum(["none", "24h"]),
    })
    .strict(),
]);
type SyncConnectionsRequest = z.infer<typeof syncConnectionsRequestSchema>;

const createResultSchema = z.object({ connection_id: uuid, key_version: z.literal(1) });
const rotateResultSchema = z.object({
  connection_id: uuid,
  key_version: z.number().int().min(2).max(MAX_KEY_VERSION),
  previous_key_expires_at: z.string().regex(EXPLICIT_TZ_TIMESTAMP).nullable(),
});

// -----------------------------------------------------------------------------
// Public types
// -----------------------------------------------------------------------------
export type SyncConnectionsErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "SANDBOX_LOCKED"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "INVALID_STATE"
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

export type UserRpcName = "create_sync_connection" | "rotate_sync_connection_key";
export type UserRpcArgs = Readonly<Record<string, string | number>>;
export type LogFields = Readonly<Record<string, string | number | boolean | null>>;

export interface SyncConnectionsDeps {
  /** SYNC_KEY_ENCRYPTION_KEY (base64, 32 bytes). */
  masterKey: string | undefined;
  /** Cryptographically verifies the bearer JWT. Returns null for anything not a valid user token. */
  verifyCaller(authHeader: string): Promise<{ userId: string } | null>;
  /** RPC through a client bound to the caller's token (auth.uid() applies). */
  userRpc(token: string, fn: UserRpcName, args: UserRpcArgs): Promise<RpcResult>;
  log(event: string, fields: LogFields): void;
}

const STATUS_BY_CODE: Readonly<Record<SyncConnectionsErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  SANDBOX_LOCKED: 403,
  NOT_FOUND: 404,
  VALIDATION_ERROR: 400,
  INVALID_STATE: 409,
  METHOD_NOT_ALLOWED: 405,
  OPERATION_FAILED: 500,
};

/** [message prefix, required SQLSTATE, code]: a prefix is trusted only with its own SQLSTATE. */
const RPC_PREFIX_RULES: readonly (readonly [string, string, SyncConnectionsErrorCode])[] = [
  ["SANDBOX_LOCKED:", "42501", "SANDBOX_LOCKED"],
  ["FORBIDDEN:", "42501", "FORBIDDEN"],
  ["NOT_FOUND:", "P0002", "NOT_FOUND"],
  ["VALIDATION_ERROR:", "22023", "VALIDATION_ERROR"],
  ["INVALID_STATE:", "P0001", "INVALID_STATE"],
];

/** Maps an RPC error to a short code. Raw database text is never forwarded. */
export function mapRpcError(error: RpcError): SyncConnectionsErrorCode {
  const message = error.message ?? "";
  for (const [prefix, sqlstate, code] of RPC_PREFIX_RULES) {
    if (error.code === sqlstate && message.startsWith(prefix)) return code;
  }
  switch (error.code) {
    case "PGRST301": // JWT invalid / expired at PostgREST
    case "PGRST302":
    case "PGRST303":
      return "UNAUTHENTICATED";
    case "42501":
      return "FORBIDDEN";
    case "22P02":
    case "23514":
      return "VALIDATION_ERROR";
    default:
      return "OPERATION_FAILED";
  }
}

export function extractBearerToken(authHeader: string | null): string | null {
  if (authHeader === null || authHeader.length > 8192) return null;
  return BEARER_PATTERN.exec(authHeader.trim())?.[1] ?? null;
}

// -----------------------------------------------------------------------------
// Handler
// -----------------------------------------------------------------------------
function json(status: number, body: unknown): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (status === 405) headers.Allow = "POST";
  return new Response(JSON.stringify(body), { status, headers });
}

async function readRequest(req: Request): Promise<SyncConnectionsRequest | null> {
  const read = await wire.readBoundedBody(req, MAX_BODY_BYTES);
  if (!read.ok || read.bytes.length === 0) return null;
  try {
    const parsed = syncConnectionsRequestSchema.safeParse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(read.bytes)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function createSyncConnectionsHandler(deps: SyncConnectionsDeps): (req: Request) => Promise<Response> {
  function errorResponse(code: SyncConnectionsErrorCode, action: string | null): Response {
    deps.log("sync_connections.rejected", { action, outcome: code });
    return json(STATUS_BY_CODE[code], { error: { code } });
  }

  async function handleAction(
    token: string,
    body: SyncConnectionsRequest,
    masterKey: CryptoKey,
    kekCheck: string,
  ): Promise<Response> {
    const { action, organizationId } = body;
    const connectionId = body.action === "create" ? crypto.randomUUID() : body.connectionId;
    const keyVersion = body.action === "create" ? 1 : body.expectedKeyVersion + 1;

    const signingSecret = syncCrypto.generateSigningSecret();
    const encrypted = await syncCrypto.encryptSigningSecret(masterKey, signingSecret, {
      organizationId,
      connectionId,
      keyVersion,
    });
    const keyArgs = {
      p_kek_version: syncCrypto.SYNC_KEK_VERSION,
      p_kek_check: kekCheck,
      p_key_ciphertext: encrypted.ciphertext,
      p_key_iv: encrypted.iv,
    };

    const result =
      body.action === "create"
        ? await deps.userRpc(token, "create_sync_connection", {
            p_org: organizationId,
            p_connection_id: connectionId,
            p_label: body.label,
            ...keyArgs,
          })
        : await deps.userRpc(token, "rotate_sync_connection_key", {
            p_org: organizationId,
            p_connection: connectionId,
            p_expected_key_version: body.expectedKeyVersion,
            p_grace_seconds: ROTATION_GRACE_SECONDS[body.grace],
            ...keyArgs,
          });
    if (result.error) return errorResponse(mapRpcError(result.error), action);

    const stored = (body.action === "create" ? createResultSchema : rotateResultSchema).safeParse(result.data);
    if (!stored.success || stored.data.connection_id !== connectionId || stored.data.key_version !== keyVersion) {
      return errorResponse("OPERATION_FAILED", action);
    }

    deps.log("sync_connections.completed", { action, organizationId, connectionId, keyVersion });
    return body.action === "create"
      ? json(201, { connectionId, keyVersion, signingSecret, ingestPath: SYNC_INGEST_PATH })
      : json(200, {
          connectionId,
          keyVersion,
          signingSecret,
          previousKeyExpiresAt: "previous_key_expires_at" in stored.data ? stored.data.previous_key_expires_at : null,
        });
  }

  return async function handle(req: Request): Promise<Response> {
    try {
      if (req.method !== "POST") return errorResponse("METHOD_NOT_ALLOWED", null);

      const authHeader = req.headers.get("authorization");
      const token = extractBearerToken(authHeader);
      if (token === null || authHeader === null) return errorResponse("UNAUTHENTICATED", null);
      let caller: { userId: string } | null;
      try {
        caller = await deps.verifyCaller(authHeader);
      } catch {
        caller = null;
      }
      if (caller === null || !uuid.safeParse(caller.userId).success) return errorResponse("UNAUTHENTICATED", null);

      const body = await readRequest(req);
      if (body === null) return errorResponse("VALIDATION_ERROR", null);

      const masterKey = await syncCrypto.importMasterKey(deps.masterKey);
      const kekCheck = await syncCrypto.computeKekCheck(deps.masterKey);
      if (masterKey === null || kekCheck === null) return errorResponse("OPERATION_FAILED", body.action);

      return await handleAction(token, body, masterKey, kekCheck);
    } catch {
      // Never echo or log the error: it could carry the secret or key material.
      return errorResponse("OPERATION_FAILED", null);
    }
  };
}
