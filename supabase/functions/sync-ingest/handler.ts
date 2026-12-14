/**
 * `sync-ingest` Edge Function core (Cycle 6). Pure logic: no Deno globals and no URL imports,
 * so it runs under Vitest (node). `index.ts` wires the two service_role RPCs in as `deps`.
 *
 * Trust model:
 *   1. The only pre-verification database call is the read-only `get_sync_connection_key`
 *      (ciphertext only).
 *   2. The HMAC is verified over the exact received bytes BEFORE they are decoded or parsed.
 *   3. Only then is `ingest_sync_event` called; the database re-checks the connection, key
 *      version and timestamp, and derives the organization itself.
 *
 * Logs carry codes, sizes and (after verification) internal ids only: never headers,
 * signatures, keys, bodies, subjects, addresses or provider ids.
 */
import { z } from "zod";
import * as syncCrypto from "../_shared/sync-crypto.ts";
import * as wire from "../_shared/sync-event-schema.ts";

export const SIGNATURE_WINDOW_SECONDS = 300;
const MAX_KEY_VERSION = 1_000_000;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_VERSION_PATTERN = /^[1-9][0-9]{0,6}$/;
const TIMESTAMP_HEADER_PATTERN = /^[0-9]{10}$/;
const SIGNATURE_HEADER_PATTERN = /^v1=([0-9a-f]{64})$/;

// -----------------------------------------------------------------------------
// Public types
// -----------------------------------------------------------------------------
export interface RpcResult {
  data: unknown;
  error: { code?: string; message?: string } | null;
}

export interface IngestEventArgs {
  p_connection_id: string;
  p_key_version: number;
  p_signed_at: string;
  p_event: unknown;
}

export type LogFields = Readonly<Record<string, string | number | boolean | null>>;
export type LogLevel = "info" | "error";

/** The service_role surface is exactly these two RPCs. */
export interface SyncIngestDeps {
  /** SYNC_KEY_ENCRYPTION_KEY (base64, 32 bytes). */
  masterKey: string | undefined;
  getConnectionKey(connectionId: string): Promise<RpcResult>;
  ingestEvent(args: IngestEventArgs): Promise<RpcResult>;
  log(event: string, fields: LogFields, level: LogLevel): void;
  /** Clock (ms since epoch); injectable for tests. */
  now?(): number;
}

export type SyncIngestErrorCode =
  | "UNAUTHORIZED"
  | "VALIDATION_ERROR"
  | "INVALID_PAYLOAD"
  | "BODY_TEXT_TOO_LARGE"
  | "PAYLOAD_TOO_LARGE"
  | "EVENT_ID_CONFLICT"
  | "METHOD_NOT_ALLOWED"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "OPERATION_FAILED";

const STATUS_BY_CODE: Readonly<Record<SyncIngestErrorCode, number>> = {
  UNAUTHORIZED: 401,
  VALIDATION_ERROR: 400,
  INVALID_PAYLOAD: 422,
  BODY_TEXT_TOO_LARGE: 422,
  PAYLOAD_TOO_LARGE: 413,
  EVENT_ID_CONFLICT: 409,
  METHOD_NOT_ALLOWED: 405,
  UNSUPPORTED_MEDIA_TYPE: 415,
  OPERATION_FAILED: 500,
};

// -----------------------------------------------------------------------------
// RPC result schemas
// -----------------------------------------------------------------------------
const uuid = z.string().uuid();
const encryptedKey = z.object({ version: z.number().int().min(1), ciphertext: z.string(), iv: z.string() });

const connectionKeySchema = z.object({
  organization_id: uuid,
  kek_version: z.number().int(),
  kek_check: z.string(),
  current: encryptedKey,
  previous: encryptedKey.nullish(),
});

const ingestResultSchema = z.union([
  z.object({ result: z.enum(wire.SYNC_OUTCOMES), webhook_event_id: uuid, communication_id: uuid }),
  z.object({
    result: z.literal("duplicate"),
    original_result: z.enum(wire.SYNC_OUTCOMES),
    webhook_event_id: uuid,
    communication_id: uuid,
  }),
  z.object({ result: z.literal("conflict") }),
]);

/** Database rejections that must look exactly like a bad signature from outside. */
const UNAUTHORIZED_PREFIXES = [
  "CONNECTION_INACTIVE:",
  "SANDBOX_LOCKED:",
  "KEY_VERSION_REJECTED:",
  "SIGNATURE_EXPIRED:",
] as const;

// -----------------------------------------------------------------------------
// Handler
// -----------------------------------------------------------------------------
interface Reply {
  status: number;
  body: unknown;
  outcome: string;
  /** Operator action needed. */
  level?: LogLevel;
}

function fail(code: SyncIngestErrorCode, outcome: string): Reply {
  return { status: STATUS_BY_CODE[code], body: { error: { code } }, outcome };
}

const unauthorized = (outcome: string): Reply => fail("UNAUTHORIZED", outcome);

type LogContext = Record<string, string | number>;

export function createSyncIngestHandler(deps: SyncIngestDeps): (req: Request) => Promise<Response> {
  const now = (): number => (deps.now ? deps.now() : Date.now());

  function rpcFailure(error: NonNullable<RpcResult["error"]>): Reply {
    const message = error.message ?? "";
    if (error.code === "42501") {
      const prefix = UNAUTHORIZED_PREFIXES.find((candidate) => message.startsWith(candidate));
      if (prefix) return unauthorized(prefix.slice(0, -1).toLowerCase());
    }
    if (error.code === "22023" && message.startsWith("VALIDATION_ERROR:")) {
      return fail("INVALID_PAYLOAD", "rpc_validation_error");
    }
    return fail("OPERATION_FAILED", "database_error");
  }

  async function process(req: Request, context: LogContext): Promise<Reply> {
    if (req.method !== "POST") return fail("METHOD_NOT_ALLOWED", "method_not_allowed");

    const mediaType = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const encoding = req.headers.get("content-encoding")?.trim().toLowerCase();
    if (mediaType !== "application/json" || (encoding !== undefined && encoding !== "identity")) {
      return fail("UNSUPPORTED_MEDIA_TYPE", "unsupported_media_type");
    }

    const rawConnection = req.headers.get("x-closebook-connection") ?? "";
    const rawKeyVersion = req.headers.get("x-closebook-key-version") ?? "";
    const timestamp = req.headers.get("x-closebook-timestamp") ?? "";
    const signature = SIGNATURE_HEADER_PATTERN.exec(req.headers.get("x-closebook-signature") ?? "")?.[1];
    const keyVersion = Number(rawKeyVersion);
    if (
      !UUID_PATTERN.test(rawConnection) ||
      !KEY_VERSION_PATTERN.test(rawKeyVersion) ||
      keyVersion > MAX_KEY_VERSION ||
      !TIMESTAMP_HEADER_PATTERN.test(timestamp) ||
      signature === undefined
    ) {
      return unauthorized("malformed_headers");
    }
    const connectionId = rawConnection.toLowerCase();

    // Header-only: a stale delivery is refused before its body is read.
    const signedAtMs = Number(timestamp) * 1000;
    if (Math.abs(now() - signedAtMs) > SIGNATURE_WINDOW_SECONDS * 1000) return unauthorized("stale_timestamp");

    const read = await wire.readBoundedBody(req, wire.SYNC_MAX_REQUEST_BYTES);
    if (!read.ok) {
      context.bodyBytes = read.bytesSeen;
      return read.reason === "too_large"
        ? fail("PAYLOAD_TOO_LARGE", "payload_too_large")
        : fail("VALIDATION_ERROR", "read_failed");
    }
    context.bodyBytes = read.bytes.length;
    if (read.bytes.length === 0) return fail("VALIDATION_ERROR", "empty_body");

    // Checked before the lookup so a missing key answers the same for every connection.
    const masterKey = await syncCrypto.importMasterKey(deps.masterKey);
    const kekCheck = await syncCrypto.computeKekCheck(deps.masterKey);
    if (masterKey === null || kekCheck === null) return fail("OPERATION_FAILED", "master_key_unavailable");

    const lookup = await deps.getConnectionKey(connectionId);
    if (lookup.error) return fail("OPERATION_FAILED", "database_error");
    if (lookup.data === null) return unauthorized("unknown_connection");
    const connection = connectionKeySchema.safeParse(lookup.data);
    if (!connection.success) return fail("OPERATION_FAILED", "invalid_rpc_result");

    const { current, previous, organization_id: organizationId } = connection.data;
    // A wrong master key is our fault: answer retryably so that no delivery is lost.
    if (connection.data.kek_version !== syncCrypto.SYNC_KEK_VERSION || connection.data.kek_check !== kekCheck) {
      return { ...fail("OPERATION_FAILED", "master_key_mismatch"), level: "error" };
    }
    const key = current.version === keyVersion ? current : previous?.version === keyVersion ? previous : null;
    if (!key) return unauthorized("key_version_rejected");

    const secret = await syncCrypto.decryptSigningSecret(masterKey, key, { organizationId, connectionId, keyVersion });
    if (secret === null) return unauthorized("key_unusable");

    const signed = syncCrypto.buildSignedBytes(timestamp, connectionId, keyVersion, read.bytes);
    if (!(await syncCrypto.verifySignature(secret, signature, signed))) return unauthorized("bad_signature");

    // ---- Verified. Only now are the bytes decoded and parsed. ----
    context.connectionId = connectionId;
    context.organizationId = organizationId.toLowerCase();
    context.keyVersion = keyVersion;

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(read.bytes));
    } catch {
      return fail("VALIDATION_ERROR", "invalid_encoding_or_json");
    }
    const event = wire.syncEventSchema.safeParse(payload);
    if (!event.success) {
      return event.error.issues.some((issue) => issue.message === wire.BODY_TEXT_TOO_LARGE)
        ? fail("BODY_TEXT_TOO_LARGE", "body_text_too_large")
        : fail("INVALID_PAYLOAD", "invalid_payload");
    }
    context.eventType = event.data.type;
    context.communicationKind = event.data.communication.kind;

    const ingested = await deps.ingestEvent({
      p_connection_id: connectionId,
      p_key_version: keyVersion,
      p_signed_at: new Date(signedAtMs).toISOString(),
      p_event: event.data,
    });
    if (ingested.error) return rpcFailure(ingested.error);

    const parsed = ingestResultSchema.safeParse(ingested.data);
    if (!parsed.success) return fail("OPERATION_FAILED", "invalid_rpc_result");
    const result = parsed.data;
    context.result = result.result;
    if (result.result === "conflict") return fail("EVENT_ID_CONFLICT", "event_id_conflict");

    context.webhookEventId = result.webhook_event_id;
    context.communicationId = result.communication_id;
    return {
      status: 200,
      outcome: "accepted",
      body: {
        status: "accepted",
        result: result.result,
        ...("original_result" in result ? { originalResult: result.original_result } : {}),
        webhookEventId: result.webhook_event_id,
      },
    };
  }

  return async function handle(req: Request): Promise<Response> {
    const startedAt = now();
    const context: LogContext = { requestId: crypto.randomUUID(), bodyBytes: 0 };
    let reply: Reply;
    try {
      reply = await process(req, context);
    } catch {
      // Never log or echo the error: it could carry payload or key material.
      reply = fail("OPERATION_FAILED", "operation_failed");
    }
    deps.log(
      "sync_ingest.request",
      { ...context, outcome: reply.outcome, httpStatus: reply.status, durationMs: Math.max(0, now() - startedAt) },
      reply.level ?? "info",
    );
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (reply.status === 405) headers.Allow = "POST";
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers });
  };
}
