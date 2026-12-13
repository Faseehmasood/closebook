import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  communicationKindSchema,
  participantRoleSchema,
  syncEventOutcomeSchema,
  syncEventTypeSchema,
} from "@/lib/schemas/communications";
import {
  computeKekCheck,
  encryptSigningSecret,
  generateSigningSecret,
  importMasterKey,
  type SyncKeyBinding,
} from "../../supabase/functions/_shared/sync-crypto";
import {
  SYNC_EVENT_TYPES,
  SYNC_KINDS,
  SYNC_OUTCOMES,
  SYNC_ROLES,
  syncEventSchema,
} from "../../supabase/functions/_shared/sync-event-schema";
import { createSyncConnectionsHandler } from "../../supabase/functions/sync-connections/handler";
import {
  createSyncIngestHandler,
  type IngestEventArgs,
  type LogFields,
  type LogLevel,
  type RpcResult,
  type SyncIngestDeps,
} from "../../supabase/functions/sync-ingest/handler";
import { createPGliteSupabaseHarness, type PGliteSupabaseHarness } from "../rls/helpers/pglite-supabase-harness";
import { USERS } from "../rls/helpers/pipeline-fixtures";
import { EMAIL, ORG_A, seedSyncWorld } from "../rls/helpers/sync-fixtures";

// -----------------------------------------------------------------------------
// Synthetic fixtures
// -----------------------------------------------------------------------------
const ORG = "6f1c2b9a-4d3e-4a5b-9c8d-7e6f5a4b3c2d";
const CONNECTION = "3c0f9a12-7b4e-4c1d-9e2a-5f6b7c8d9e01";
const OTHER_CONNECTION = "4d1a0b23-8c5f-4d2e-8f3b-6a7c8d9e0f12";
const EVENT_ROW = "e0b5a7f4-1d2c-4b6a-a5f4-d3c2b1a0f9e8";
const COMMUNICATION = "f1c6b8a5-2e3d-4c7b-b6a5-e4d3c2b1a0f9";
const NOW_SECONDS = 1796979900;
const MASTER = randomBytes(32).toString("base64");
const SECRET = generateSigningSecret();
const PREVIOUS_SECRET = generateSigningSecret();
const MAX = 131_072;

const EVENT = {
  schema_version: 1,
  event_id: "evt_kestrel_1001",
  type: "communication.upsert",
  communication: {
    kind: "meeting",
    id: "mtg_kestrel_8842",
    updated_at: "2026-12-11T09:00:00Z",
    subject: "Borealis allocation sync",
    body_text: "Agenda: Kestrel timing.",
    occurred_at: "2026-12-15T14:00:00Z",
    ends_at: "2026-12-15T15:00:00Z",
    participants: [
      { email: "Mira.Halvorsen@alderbrook.example", role: "organizer" },
      { email: "dana.whitfield@beaconendowment.example", name: "Dana Whitfield", role: "attendee" },
    ],
  },
};
const BODY = JSON.stringify(EVENT);

/** Nothing from a request may reach a log line. */
const PRIVATE_VALUES = [
  SECRET,
  PREVIOUS_SECRET,
  MASTER,
  "cbsk_",
  "v1=",
  EVENT.event_id,
  EVENT.communication.id,
  EVENT.communication.subject,
  EVENT.communication.body_text,
  "alderbrook.example",
  "beaconendowment.example",
  "Dana Whitfield",
  String(NOW_SECONDS),
];

async function encrypted(secret: string, keyVersion: number, binding: Partial<SyncKeyBinding> = {}) {
  const key = (await importMasterKey(MASTER))!;
  const material = await encryptSigningSecret(key, secret, {
    organizationId: ORG,
    connectionId: CONNECTION,
    keyVersion,
    ...binding,
  });
  return { version: keyVersion, ...material };
}

async function keyRow(overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return {
    organization_id: ORG,
    kek_version: 1,
    kek_check: await computeKekCheck(MASTER),
    current: await encrypted(SECRET, 2),
    previous: { ...(await encrypted(PREVIOUS_SECRET, 1)), expires_at: "2026-12-12T09:00:00+00:00" },
    ...overrides,
  };
}

function applied(result = "applied"): RpcResult {
  return { data: { result, webhook_event_id: EVENT_ROW, communication_id: COMMUNICATION }, error: null };
}

interface Harness {
  getConnectionKey: ReturnType<typeof vi.fn<(connectionId: string) => Promise<RpcResult>>>;
  ingestEvent: ReturnType<typeof vi.fn<(args: IngestEventArgs) => Promise<RpcResult>>>;
  logs: LogFields[];
  levels: LogLevel[];
  handle: (req: Request) => Promise<Response>;
}

async function makeHarness(overrides: Partial<SyncIngestDeps> = {}): Promise<Harness> {
  const logs: LogFields[] = [];
  const levels: LogLevel[] = [];
  const row = await keyRow();
  const getConnectionKey = vi.fn(async (connectionId: string): Promise<RpcResult> => ({
    data: connectionId === CONNECTION ? row : null,
    error: null,
  }));
  const ingestEvent = vi.fn(async (_args: IngestEventArgs): Promise<RpcResult> => applied());
  const handle = createSyncIngestHandler({
    masterKey: MASTER,
    getConnectionKey,
    ingestEvent,
    log: (event, fields, level) => {
      logs.push({ event, ...fields });
      levels.push(level);
    },
    now: () => NOW_SECONDS * 1000,
    ...overrides,
  });
  return { getConnectionKey, ingestEvent, logs, levels, handle };
}

interface SendOptions {
  body?: string | Uint8Array | ReadableStream<Uint8Array>;
  /** Bytes covered by the signature (defaults to the body). */
  signedBody?: string | Uint8Array;
  secret?: string;
  connection?: string;
  signedConnection?: string;
  keyVersion?: number | string;
  timestamp?: number | string;
  headers?: Record<string, string | null>;
  method?: string;
}

function request(options: SendOptions = {}): Request {
  const body = options.body ?? BODY;
  const connection = options.connection ?? CONNECTION;
  const keyVersion = options.keyVersion ?? 2;
  const timestamp = String(options.timestamp ?? NOW_SECONDS);
  const signedBody = options.signedBody ?? (body instanceof ReadableStream ? "" : body);
  const signature = createHmac("sha256", options.secret ?? SECRET)
    .update(`v1:${timestamp}:${(options.signedConnection ?? connection).toLowerCase()}:${keyVersion}:`)
    .update(signedBody)
    .digest("hex");
  const headers = new Headers({
    "Content-Type": "application/json",
    "X-Closebook-Connection": connection,
    "X-Closebook-Key-Version": String(keyVersion),
    "X-Closebook-Timestamp": timestamp,
    "X-Closebook-Signature": `v1=${signature}`,
  });
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const method = options.method ?? "POST";
  return new Request("https://edge.example/functions/v1/sync-ingest", {
    method,
    headers,
    body: method === "POST" ? (body as BodyInit) : undefined,
    duplex: "half",
  } as RequestInit);
}

/** A chunked body with no Content-Length that records whether it was cancelled. */
function chunked(bytes: Uint8Array, chunkSize = 8192) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (state.pulled >= bytes.length) return controller.close();
        controller.enqueue(bytes.slice(state.pulled, state.pulled + chunkSize));
        state.pulled += chunkSize;
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

/** Valid event padded with JSON whitespace to exactly `size` bytes. */
function padded(size: number): Uint8Array {
  return new TextEncoder().encode(BODY + " ".repeat(size - Buffer.byteLength(BODY)));
}

function expectNoLeak(logs: LogFields[]): void {
  const text = JSON.stringify(logs);
  for (const value of PRIVATE_VALUES) expect(text).not.toContain(value);
}

async function expectUnauthorized(h: Harness, response: Response): Promise<void> {
  expect(response.status).toBe(401);
  expect(await response.text()).toBe('{"error":{"code":"UNAUTHORIZED"}}');
  expect(h.ingestEvent).not.toHaveBeenCalled();
  expectNoLeak(h.logs);
}

async function expectError(response: Response, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status);
  await expect(response.json()).resolves.toEqual({ error: { code } });
}

// -----------------------------------------------------------------------------
describe("request gate", () => {
  it("405 for other methods", async () => {
    const h = await makeHarness();
    const response = await h.handle(request({ method: "GET" }));
    expect(response.headers.get("allow")).toBe("POST");
    await expectError(response, 405, "METHOD_NOT_ALLOWED");
    expect(h.getConnectionKey).not.toHaveBeenCalled();
  });

  it.each([
    [{ "Content-Type": "text/plain" }],
    [{ "Content-Type": null }],
    [{ "Content-Encoding": "gzip" }],
  ])("415 for %o", async (headers) => {
    const h = await makeHarness();
    await expectError(await h.handle(request({ headers })), 415, "UNSUPPORTED_MEDIA_TYPE");
    expect(h.getConnectionKey).not.toHaveBeenCalled();
  });

  it("allows a charset parameter and identity encoding", async () => {
    const h = await makeHarness();
    const headers = { "Content-Type": "Application/JSON; charset=utf-8", "Content-Encoding": "identity" };
    expect((await h.handle(request({ headers }))).status).toBe(200);
  });

  it.each([
    ["X-Closebook-Connection", null],
    ["X-Closebook-Connection", "not-a-uuid"],
    ["X-Closebook-Connection", `${CONNECTION}0`],
    ["X-Closebook-Connection", `{${CONNECTION}}`],
    ["X-Closebook-Connection", `${CONNECTION}' OR '1'='1`],
    ["X-Closebook-Connection", CONNECTION.replace(/-/g, "")],
    ["X-Closebook-Key-Version", null],
    ["X-Closebook-Key-Version", "0"],
    ["X-Closebook-Key-Version", "02"],
    ["X-Closebook-Key-Version", "1000001"],
    ["X-Closebook-Timestamp", null],
    ["X-Closebook-Timestamp", "2026-12-11T09:05:00Z"],
    ["X-Closebook-Timestamp", `${NOW_SECONDS}.5`],
    ["X-Closebook-Signature", null],
    ["X-Closebook-Signature", "v1=abc"],
    ["X-Closebook-Signature", `v2=${"a".repeat(64)}`],
    ["X-Closebook-Signature", `v1=${"A".repeat(64)}`],
  ])("uniform 401 and no database call for header %s = %s", async (name, value) => {
    const h = await makeHarness();
    await expectUnauthorized(h, await h.handle(request({ headers: { [name]: value } })));
    expect(h.getConnectionKey).not.toHaveBeenCalled();
  });

  it("413 on a declared oversize length without reading the stream", async () => {
    const h = await makeHarness();
    const body = chunked(padded(MAX + 1));
    const req = request({ body: body.stream, headers: { "Content-Length": String(MAX + 1) } });
    await expectError(await h.handle(req), 413, "PAYLOAD_TOO_LARGE");
    expect(body.state.pulled).toBe(0);
    expect(h.getConnectionKey).not.toHaveBeenCalled();
  });

  it.each([
    ["no Content-Length", {}],
    ["a false Content-Length", { "Content-Length": "12" }],
    ["a junk Content-Length", { "Content-Length": "abc" }],
  ])("413 with %s: the stream is cancelled once it passes 128 KiB", async (_name, headers) => {
    const h = await makeHarness();
    const body = chunked(new Uint8Array(1_000_000).fill(32));
    await expectError(await h.handle(request({ body: body.stream, headers })), 413, "PAYLOAD_TOO_LARGE");
    expect(body.state.cancelled).toBe(true);
    expect(body.state.pulled).toBeLessThanOrEqual(MAX + 2 * 8192);
    expect(h.getConnectionKey).not.toHaveBeenCalled();
  });

  it("131073 chunked bytes are refused; exactly 131072 pass", async () => {
    const h = await makeHarness();
    const over = chunked(padded(MAX + 1));
    expect((await h.handle(request({ body: over.stream }))).status).toBe(413);

    const exact = padded(MAX);
    const response = await h.handle(request({ body: chunked(exact).stream, signedBody: exact }));
    expect(response.status).toBe(200);
  });

  it("400 for an empty body and for a failing stream", async () => {
    const h = await makeHarness();
    await expectError(await h.handle(request({ body: "" })), 400, "VALIDATION_ERROR");
    const broken = new ReadableStream<Uint8Array>({ pull: (controller) => controller.error(new Error("aborted")) });
    await expectError(await h.handle(request({ body: broken })), 400, "VALIDATION_ERROR");
    expect(h.getConnectionKey).not.toHaveBeenCalled();
  });
});

describe("signature, timestamp and key selection", () => {
  it.each([-300, 0, 300])("accepts a timestamp %i s from now", async (offset) => {
    const h = await makeHarness();
    expect((await h.handle(request({ timestamp: NOW_SECONDS + offset }))).status).toBe(200);
    expect(h.ingestEvent.mock.calls[0]![0].p_signed_at).toBe(new Date((NOW_SECONDS + offset) * 1000).toISOString());
  });

  it.each([-301, 301])("uniform 401 for a timestamp %i s from now: body unread, no database call", async (offset) => {
    const h = await makeHarness();
    const body = chunked(padded(MAX + 1));
    const req = request({ body: body.stream, timestamp: NOW_SECONDS + offset });
    await expectUnauthorized(h, await h.handle(req));
    expect(body.state.pulled).toBe(0);
    expect(req.bodyUsed).toBe(false);
    expect(h.logs[0]).toMatchObject({ outcome: "stale_timestamp", bodyBytes: 0 });
    expect(h.getConnectionKey).not.toHaveBeenCalled();
  });

  it("an unknown connection is byte-identical to a bad signature", async () => {
    const h = await makeHarness();
    const unknown = await h.handle(request({ connection: OTHER_CONNECTION }));
    const bad = await h.handle(request({ secret: generateSigningSecret() }));
    expect([...unknown.headers]).toEqual([...bad.headers]);
    await expectUnauthorized(h, unknown);
    await expectUnauthorized(h, bad);
  });

  it.each<[string, SendOptions]>([
    ["a version that is neither current nor previous", { keyVersion: 3 }],
    ["the previous secret under the current version", { secret: PREVIOUS_SECRET }],
    ["one flipped body byte", { body: BODY.replace("timing", "timinG"), signedBody: BODY }],
    ["a signature made for another connection id", { signedConnection: OTHER_CONNECTION }],
  ])("uniform 401 for %s", async (_name, options) => {
    const h = await makeHarness();
    await expectUnauthorized(h, await h.handle(request(options)));
  });

  it("accepts the previous key while the database still returns it, and not after", async () => {
    const options = { keyVersion: 1, secret: PREVIOUS_SECRET };
    const inGrace = await makeHarness();
    expect((await inGrace.handle(request(options))).status).toBe(200);
    expect(inGrace.ingestEvent.mock.calls[0]![0].p_key_version).toBe(1);

    const row = await keyRow({ previous: null });
    const expired = await makeHarness({ getConnectionKey: async () => ({ data: row, error: null }) });
    await expectUnauthorized(expired, await expired.handle(request(options)));
  });

  it.each<[string, () => Promise<Record<string, unknown>>]>([
    ["another tenant's AAD", async () => ({ current: await encrypted(SECRET, 2, { organizationId: COMMUNICATION }) })],
    ["another connection's AAD", async () => ({ current: await encrypted(SECRET, 2, { connectionId: OTHER_CONNECTION }) })],
    ["another version's AAD", async () => ({ current: { ...(await encrypted(SECRET, 3)), version: 2 } })],
  ])("uniform 401 (key_unusable) when the check value matches but decryption fails: %s", async (_name, overrides) => {
    const row = await keyRow(await overrides());
    const h = await makeHarness({ getConnectionKey: async () => ({ data: row, error: null }) });
    await expectUnauthorized(h, await h.handle(request()));
    expect(h.logs[0]!.outcome).toBe("key_unusable");
    expect(h.levels).toEqual(["info"]);
  });

  it.each<[string, () => Promise<Partial<SyncIngestDeps> & { row?: Record<string, unknown> }>]>([
    ["a different configured master key", async () => ({ masterKey: randomBytes(32).toString("base64") })],
    ["a row written under another master key", async () => ({ row: { kek_check: "0".repeat(32) } })],
    ["an unsupported kek_version", async () => ({ row: { kek_version: 2 } })],
  ])("retryable 500 (master_key_mismatch, error level) for %s", async (_name, setup) => {
    const { row: patch, ...overrides } = await setup();
    const row = await keyRow(patch);
    const h = await makeHarness({ getConnectionKey: async () => ({ data: row, error: null }), ...overrides });
    await expectError(await h.handle(request()), 500, "OPERATION_FAILED");
    expect(h.ingestEvent).not.toHaveBeenCalled();
    expect(h.levels).toEqual(["error"]);
    expect(h.logs[0]!.outcome).toBe("master_key_mismatch");
    expect(Object.keys(h.logs[0]!).sort()).toEqual(
      ["event", "requestId", "outcome", "httpStatus", "bodyBytes", "durationMs"].sort(),
    );
    expect(JSON.stringify(h.logs)).not.toContain(await computeKekCheck(MASTER));
    expectNoLeak(h.logs);
  });

  it("500 for a missing master key (before any lookup), a lookup error or a malformed key row", async () => {
    const noKey = await makeHarness({ masterKey: undefined });
    await expectError(await noKey.handle(request()), 500, "OPERATION_FAILED");
    expect(noKey.getConnectionKey).not.toHaveBeenCalled();

    for (const result of [
      { data: null, error: { code: "57014", message: "timeout" } },
      { data: { organization_id: "x" }, error: null },
    ]) {
      const h = await makeHarness({ getConnectionKey: async () => result });
      await expectError(await h.handle(request()), 500, "OPERATION_FAILED");
      expect(h.ingestEvent).not.toHaveBeenCalled();
    }
  });
});

describe("payload (only after the signature)", () => {
  it("400 for invalid UTF-8 and invalid JSON", async () => {
    const h = await makeHarness();
    for (const body of [new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), "{not json"]) {
      await expectError(await h.handle(request({ body })), 400, "VALIDATION_ERROR");
    }
    expect(h.ingestEvent).not.toHaveBeenCalled();
    expectNoLeak(h.logs);
  });

  it("does not parse an unsigned payload: junk with a bad signature is 401", async () => {
    const h = await makeHarness();
    await expectUnauthorized(h, await h.handle(request({ body: "{not json", secret: generateSigningSecret() })));
  });

  const comm = (patch: Record<string, unknown>): unknown => ({
    ...EVENT,
    communication: { ...EVENT.communication, ...patch },
  });
  const people = (count: number): unknown[] => [
    { email: "host@alderbrook.example", role: "organizer" },
    ...Array.from({ length: count - 1 }, (_, i) => ({ email: `guest${i}@kestrel.example`, role: "attendee" })),
  ];

  it.each<[string, unknown]>([
    ["organization_id at the top", { ...EVENT, organization_id: ORG }],
    ["organization_id in the communication", comm({ organization_id: ORG })],
    ["a NUL character", comm({ body_text: "a\u0000b" })],
    ["a lone surrogate", comm({ body_text: "a\ud800b" })],
    ["a control character in the subject", comm({ subject: "line\nbreak" })],
    ["a control character in a name", comm({ participants: [{ email: "a@b.example", role: "organizer", name: "a\tb" }] })],
    ["51 participants", comm({ participants: people(51) })],
    ["a null optional field", comm({ subject: null })],
    ["a timestamp without a timezone", comm({ occurred_at: "2026-12-15T14:00:00" })],
    ["an impossible date", comm({ occurred_at: "2026-02-30T14:00:00Z" })],
    ["ends_at before occurred_at", comm({ ends_at: "2026-12-15T13:59:59Z" })],
    ["no organizer", comm({ participants: [{ email: "a@b.example", role: "attendee" }] })],
    ["a duplicate (role,email)", comm({ participants: [...people(2), { email: " GUEST0@kestrel.example ", role: "attendee" }] })],
    ["an email with ends_at", comm({ kind: "email" })],
    ["a provider id containing @", comm({ id: "a@b.example" })],
    ["a delete carrying content", { ...EVENT, type: "communication.deleted" }],
    ["an unknown schema version", { ...EVENT, schema_version: 2 }],
  ])("422 INVALID_PAYLOAD for %s", async (_name, payload) => {
    const h = await makeHarness();
    await expectError(await h.handle(request({ body: JSON.stringify(payload) })), 422, "INVALID_PAYLOAD");
    expect(h.ingestEvent).not.toHaveBeenCalled();
    expectNoLeak(h.logs);
  });

  it("422 BODY_TEXT_TOO_LARGE at 65537 bytes (multibyte counted as bytes); 65536 passes", async () => {
    const h = await makeHarness();
    for (const text of ["x".repeat(65537), "é".repeat(32768) + "x"]) {
      const response = await h.handle(request({ body: JSON.stringify(comm({ body_text: text })) }));
      await expectError(response, 422, "BODY_TEXT_TOO_LARGE");
    }
    const ok = await h.handle(request({ body: JSON.stringify(comm({ body_text: "é".repeat(32768) })) }));
    expect(ok.status).toBe(200);
  });

  it("hands the database the provider's JSON unchanged", async () => {
    const h = await makeHarness();
    await h.handle(request({ connection: CONNECTION.toUpperCase() }));
    expect(h.ingestEvent).toHaveBeenCalledExactlyOnceWith({
      p_connection_id: CONNECTION,
      p_key_version: 2,
      p_signed_at: "2026-12-11T09:05:00.000Z",
      p_event: EVENT,
    });
  });
});

describe("outcome mapping and logging", () => {
  async function run(result: RpcResult): Promise<{ response: Response; h: Harness }> {
    const h = await makeHarness({ ingestEvent: async () => result });
    return { response: await h.handle(request()), h };
  }

  it.each(SYNC_OUTCOMES)("200 accepted for %s", async (outcome) => {
    const { response } = await run(applied(outcome));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await expect(response.json()).resolves.toEqual({ status: "accepted", result: outcome, webhookEventId: EVENT_ROW });
  });

  it("200 duplicate with the original result; 409 conflict", async () => {
    const duplicate = await run({
      data: {
        result: "duplicate",
        original_result: "applied",
        webhook_event_id: EVENT_ROW,
        communication_id: COMMUNICATION,
      },
      error: null,
    });
    await expect(duplicate.response.json()).resolves.toEqual({
      status: "accepted",
      result: "duplicate",
      originalResult: "applied",
      webhookEventId: EVENT_ROW,
    });
    const conflict = await run({ data: { result: "conflict" }, error: null });
    await expectError(conflict.response, 409, "EVENT_ID_CONFLICT");
  });

  it.each([
    ["42501", "CONNECTION_INACTIVE: x", 401, "UNAUTHORIZED"],
    ["42501", "SANDBOX_LOCKED: x", 401, "UNAUTHORIZED"],
    ["42501", "KEY_VERSION_REJECTED: x", 401, "UNAUTHORIZED"],
    ["42501", "SIGNATURE_EXPIRED: x", 401, "UNAUTHORIZED"],
    ["22023", "VALIDATION_ERROR: subject", 422, "INVALID_PAYLOAD"],
    ["42501", "permission denied for function ingest_sync_event", 500, "OPERATION_FAILED"],
    ["42501", "FORBIDDEN: Ingest is not a user operation", 500, "OPERATION_FAILED"],
    ["40P01", "deadlock detected", 500, "OPERATION_FAILED"],
  ])("maps %s %s to %i", async (sqlstate, message, status, code) => {
    const { response, h } = await run({ data: null, error: { code: sqlstate, message } });
    await expectError(response, status, code);
    expectNoLeak(h.logs);
  });

  it("500 for an unexpected result or a thrown error, without echoing it", async () => {
    await expectError((await run({ data: { result: "exploded" }, error: null })).response, 500, "OPERATION_FAILED");
    const h = await makeHarness({
      ingestEvent: async () => {
        throw new Error(`boom ${SECRET} ${BODY}`);
      },
    });
    await expectError(await h.handle(request()), 500, "OPERATION_FAILED");
    expectNoLeak(h.logs);
  });

  it("writes one log line per request with only the allowed fields", async () => {
    const h = await makeHarness();
    await h.handle(request());
    await h.handle(request({ secret: generateSigningSecret() }));
    expect(h.logs).toHaveLength(2);
    const before = ["event", "requestId", "outcome", "httpStatus", "bodyBytes", "durationMs"];
    const after = [
      "connectionId",
      "organizationId",
      "keyVersion",
      "eventType",
      "communicationKind",
      "webhookEventId",
      "communicationId",
      "result",
    ];
    expect(Object.keys(h.logs[0]!).sort()).toEqual([...before, ...after].sort());
    expect(Object.keys(h.logs[1]!).sort()).toEqual([...before].sort());
    expectNoLeak(h.logs);
  });
});

describe("static contract checks", () => {
  it("enums stay compatible with src/lib/schemas/communications.ts", () => {
    expect([...SYNC_KINDS]).toEqual(communicationKindSchema.options);
    expect([...SYNC_ROLES]).toEqual(participantRoleSchema.options);
    expect([...SYNC_EVENT_TYPES]).toEqual(syncEventTypeSchema.options);
    expect([...SYNC_OUTCOMES]).toEqual(syncEventOutcomeSchema.options);
  });

  it("uses service_role for exactly the two ingest RPCs", () => {
    const source = readFileSync(path.resolve("supabase/functions/sync-ingest/index.ts"), "utf8");
    expect([...source.matchAll(/adminClient\.(\w+)(?:\("(\w+)")?/g)].map((m) => [m[1], m[2]])).toEqual([
      ["rpc", "get_sync_connection_key"],
      ["rpc", "ingest_sync_event"],
    ]);
  });
});

// -----------------------------------------------------------------------------
// Both handlers against the real migration (PGlite): replay, mirrored validation, lifecycle.
// -----------------------------------------------------------------------------
describe("end to end against the real RPCs", () => {
  let db: PGliteSupabaseHarness;
  const logs: LogFields[] = [];
  let ingestHandler: (req: Request) => Promise<Response>;

  async function call(run: () => Promise<{ rows: { r: unknown }[] }>): Promise<RpcResult> {
    try {
      return { data: (await run()).rows[0]!.r, error: null };
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      return { data: null, error: { code, message } };
    }
  }

  const ingestEvent = (args: IngestEventArgs): Promise<RpcResult> =>
    call(() =>
      db.queryAsServiceRole<{ r: unknown }>(
        "SELECT public.ingest_sync_event($1::uuid, $2::int, $3::timestamptz, $4::text::jsonb) AS r",
        [args.p_connection_id, args.p_key_version, args.p_signed_at, JSON.stringify(args.p_event)],
      ),
    );

  const manage = createSyncConnectionsHandler({
    masterKey: MASTER,
    verifyCaller: async () => ({ userId: USERS.owner }),
    userRpc: (_token, fn, args) => {
      const names = Object.keys(args);
      const params = names.map((name, i) => `${name} => $${i + 1}`).join(", ");
      return call(() => db.queryAsUser<{ r: unknown }>(USERS.owner, `SELECT public.${fn}(${params}) AS r`, Object.values(args)));
    },
    log: () => undefined,
  });

  async function managed(body: Record<string, unknown>): Promise<{ connectionId: string; signingSecret: string }> {
    const response = await manage(
      new Request("https://edge.example/functions/v1/sync-connections", {
        method: "POST",
        headers: { Authorization: "Bearer aaa.bbb.ccc" },
        body: JSON.stringify({ organizationId: ORG_A, ...body }),
      }),
    );
    expect(response.status).toBeLessThan(300);
    return (await response.json()) as { connectionId: string; signingSecret: string };
  }

  let connection: { connectionId: string; signingSecret: string };

  async function send(event: unknown, options: SendOptions = {}): Promise<{ status: number; body: unknown }> {
    const response = await ingestHandler(
      request({
        body: typeof event === "string" ? event : JSON.stringify(event),
        connection: connection.connectionId,
        secret: connection.signingSecret,
        keyVersion: 1,
        timestamp: Math.floor(Date.now() / 1000),
        ...options,
      }),
    );
    return { status: response.status, body: await response.json() };
  }

  async function count(table: string): Promise<number> {
    const r = await db.queryAsAdmin<{ n: number }>(`SELECT count(*)::int AS n FROM public.${table}`);
    return r.rows[0]!.n;
  }

  const meeting = (eventId: string, id: string, patch: Record<string, unknown> = {}) => ({
    schema_version: 1,
    event_id: eventId,
    type: "communication.upsert",
    communication: {
      ...EVENT.communication,
      id,
      participants: [
        { email: EMAIL.internal, role: "organizer" },
        { email: EMAIL.dana, name: "Dana Whitfield", role: "attendee" },
      ],
      ...patch,
    },
  });

  beforeAll(async () => {
    db = await createPGliteSupabaseHarness();
    await seedSyncWorld(db);
    ingestHandler = createSyncIngestHandler({
      masterKey: MASTER,
      getConnectionKey: (id) =>
        call(() => db.queryAsServiceRole<{ r: unknown }>("SELECT public.get_sync_connection_key($1::uuid) AS r", [id])),
      ingestEvent,
      log: (event, fields) => logs.push({ event, ...fields }),
    });
    connection = await managed({ action: "create", label: "Synthetic end-to-end feed" });
  }, 120_000);

  afterAll(async () => {
    await db.close();
  });

  it("a wrong master key on the server is retryable and writes nothing", async () => {
    const misconfigured = createSyncIngestHandler({
      masterKey: randomBytes(32).toString("base64"),
      getConnectionKey: (id) =>
        call(() => db.queryAsServiceRole<{ r: unknown }>("SELECT public.get_sync_connection_key($1::uuid) AS r", [id])),
      ingestEvent,
      log: () => undefined,
    });
    const response = await misconfigured(
      request({
        connection: connection.connectionId,
        secret: connection.signingSecret,
        keyVersion: 1,
        timestamp: Math.floor(Date.now() / 1000),
      }),
    );
    await expectError(response, 500, "OPERATION_FAILED");
    expect(await count("webhook_events")).toBe(0);
  });

  it("a tampered or unsigned delivery writes nothing", async () => {
    const event = meeting("evt_e2e_0", "mtg_e2e_0");
    expect((await send(event, { secret: generateSigningSecret() })).status).toBe(401);
    expect((await send(event, { headers: { "X-Closebook-Signature": null } })).status).toBe(401);
    expect(await count("communications")).toBe(0);
    expect(await count("webhook_events")).toBe(0);
  });

  it("replaying one event creates exactly one record; changed content conflicts", async () => {
    const event = meeting("evt_e2e_1", "mtg_e2e_1");
    const first = await send(event);
    expect(first).toMatchObject({ status: 200, body: { status: "accepted", result: "applied" } });
    const { webhookEventId } = first.body as { webhookEventId: string };
    expect(await send(event)).toEqual({
      status: 200,
      body: { status: "accepted", result: "duplicate", originalResult: "applied", webhookEventId },
    });
    expect((await send(JSON.stringify(event, null, 2))).body).toMatchObject({ result: "duplicate" });
    expect(await send(meeting("evt_e2e_1", "mtg_e2e_1", { subject: "Changed" }))).toEqual({
      status: 409,
      body: { error: { code: "EVENT_ID_CONFLICT" } },
    });
    expect(await count("communications")).toBe(1);
    expect(await count("communication_participants")).toBe(2);
    expect(await count("webhook_events")).toBe(1);
  });

  it("whatever the Zod mirror accepts, the database accepts too", async () => {
    const people = [
      { email: "  Sender@Kestrel.example ", name: "   ", role: "from" },
      ...Array.from({ length: 49 }, (_, i) => ({ email: `to${i}@kestrel.example`, role: "to" })),
    ];
    const edges = [
      meeting("evt_edge_1", "mtg_edge_1", { subject: "𝔅".repeat(500), body_text: "é".repeat(32768) }),
      meeting("evt_edge_2", "mtg_edge_2", {
        updated_at: "2026-12-11 09:00:00.123456789+05:30",
        occurred_at: "2028-02-29t23:59-0800",
        ends_at: "2028-02-29t23:59-0800",
        subject: "",
        body_text: "line one\nline two\ttabbed",
      }),
      {
        schema_version: 1,
        event_id: "evt_edge_3",
        type: "communication.upsert",
        communication: {
          kind: "email",
          id: "msg.edge:3",
          updated_at: "2026-12-11T09:00:00z",
          occurred_at: "2026-12-11T08:00:00+00",
          participants: people,
        },
      },
    ];
    for (const event of edges) {
      expect(syncEventSchema.safeParse(event).success).toBe(true);
      expect(await send(event)).toMatchObject({ status: 200, body: { result: "applied" } });
    }
    expect(logs.some((line) => line.outcome === "rpc_validation_error")).toBe(false);
  });

  it("delete wins, stays final, and a late create is ignored", async () => {
    const deletion = {
      schema_version: 1,
      event_id: "evt_e2e_del",
      type: "communication.deleted",
      communication: { kind: "meeting", id: "mtg_e2e_1", updated_at: "2026-12-11T08:00:00Z" },
    };
    expect(await send(deletion)).toMatchObject({ body: { result: "deleted" } });
    expect(await send(meeting("evt_e2e_late", "mtg_e2e_1"))).toMatchObject({
      body: { result: "ignored_after_delete" },
    });
  });

  it("rotation keeps the old key for its grace period only; 'none' and disable cut it off", async () => {
    const old = connection.signingSecret;
    const rotate = { action: "rotate", connectionId: connection.connectionId };
    const second = await managed({ ...rotate, expectedKeyVersion: 1, grace: "24h" });
    const event = meeting("evt_rot_1", "mtg_rot_1");
    expect((await send(event, { secret: old })).status).toBe(200);
    expect((await send(event, { secret: second.signingSecret, keyVersion: 2 })).body).toMatchObject({
      result: "duplicate",
    });

    const third = await managed({ ...rotate, expectedKeyVersion: 2, grace: "none" });
    expect((await send(event, { secret: second.signingSecret, keyVersion: 2 })).status).toBe(401);
    expect((await send(event, { secret: third.signingSecret, keyVersion: 3 })).status).toBe(200);

    await db.queryAsUser(USERS.owner, "SELECT public.disable_sync_connection($1::uuid, $2::uuid)", [
      ORG_A,
      connection.connectionId,
    ]);
    expect((await send(event, { secret: third.signingSecret, keyVersion: 3 })).status).toBe(401);
  });
});
