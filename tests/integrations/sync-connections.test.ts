import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createSyncConnectionResponseSchema,
  ROTATION_GRACE_SECONDS as SRC_GRACE_SECONDS,
  rotateSyncConnectionKeyResponseSchema,
  SYNC_INGEST_PATH as SRC_INGEST_PATH,
  syncConnectionsErrorResponseSchema,
  syncConnectionsRequestSchema as srcRequestSchema,
} from "@/lib/schemas/communications";
import { computeKekCheck, decryptSigningSecret, importMasterKey } from "../../supabase/functions/_shared/sync-crypto";
import {
  createSyncConnectionsHandler,
  type LogFields,
  ROTATION_GRACE_SECONDS,
  type RpcResult,
  SYNC_INGEST_PATH,
  type SyncConnectionsDeps,
  syncConnectionsRequestSchema,
  type UserRpcArgs,
  type UserRpcName,
} from "../../supabase/functions/sync-connections/handler";

const ORG = "6f1c2b9a-4d3e-4a5b-9c8d-7e6f5a4b3c2d";
const CONNECTION = "3c0f9a12-7b4e-4c1d-9e2a-5f6b7c8d9e01";
const USER = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const MASTER = randomBytes(32).toString("base64");
const TOKEN = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJib3JlYWxpcyJ9.ZmFrZS1zaWduYXR1cmU";
const LABEL = "Kestrel Heritage mail feed";
const EXPIRES = "2026-12-12T09:00:00.123456+00:00";

interface Harness {
  userRpc: ReturnType<typeof vi.fn<(token: string, fn: UserRpcName, args: UserRpcArgs) => Promise<RpcResult>>>;
  verifyCaller: ReturnType<typeof vi.fn<(authHeader: string) => Promise<{ userId: string } | null>>>;
  logs: [string, LogFields][];
  handle: (req: Request) => Promise<Response>;
}

function makeHarness(overrides: Partial<SyncConnectionsDeps> = {}): Harness {
  const logs: [string, LogFields][] = [];
  const verifyCaller = vi.fn(async (_authHeader: string): Promise<{ userId: string } | null> => ({ userId: USER }));
  const userRpc = vi.fn(async (_token: string, fn: UserRpcName, args: UserRpcArgs): Promise<RpcResult> =>
    fn === "create_sync_connection"
      ? {
          data: { connection_id: args.p_connection_id, key_version: 1, status: "active", created_at: EXPIRES },
          error: null,
        }
      : {
          data: {
            connection_id: args.p_connection,
            key_version: Number(args.p_expected_key_version) + 1,
            previous_key_expires_at: args.p_grace_seconds === 0 ? null : EXPIRES,
          },
          error: null,
        },
  );
  const handle = createSyncConnectionsHandler({
    masterKey: MASTER,
    verifyCaller,
    userRpc,
    log: (event, fields) => logs.push([event, fields]),
    ...overrides,
  });
  return { userRpc, verifyCaller, logs, handle };
}

function request(body: unknown, init: { method?: string; auth?: string | null; raw?: string } = {}): Request {
  const headers = new Headers({ "Content-Type": "application/json" });
  const auth = init.auth === undefined ? `Bearer ${TOKEN}` : init.auth;
  if (auth !== null) headers.set("Authorization", auth);
  const method = init.method ?? "POST";
  return new Request("https://edge.example/functions/v1/sync-connections", {
    method,
    headers,
    body: method === "POST" ? (init.raw ?? JSON.stringify(body)) : undefined,
  });
}

const CREATE = { action: "create", organizationId: ORG, label: `  ${LABEL}  ` };
const ROTATE = { action: "rotate", organizationId: ORG, connectionId: CONNECTION, expectedKeyVersion: 1, grace: "24h" };

async function code(response: Response): Promise<string> {
  return syncConnectionsErrorResponseSchema.parse(await response.json()).error.code;
}

describe("caller and request gate", () => {
  it("rejects other methods with 405", async () => {
    const h = makeHarness();
    const response = await h.handle(request(CREATE, { method: "GET" }));
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(h.userRpc).not.toHaveBeenCalled();
  });

  it("returns 401 without a valid JWT and never calls the database", async () => {
    const cases: [Harness, string | null][] = [
      [makeHarness(), null],
      [makeHarness(), "Basic abc"],
      [makeHarness({ verifyCaller: async () => null }), `Bearer ${TOKEN}`],
      [makeHarness({ verifyCaller: async () => ({ userId: "not-a-uuid" }) }), `Bearer ${TOKEN}`],
      [
        makeHarness({
          verifyCaller: async () => {
            throw new Error("jwks unreachable");
          },
        }),
        `Bearer ${TOKEN}`,
      ],
    ];
    for (const [h, auth] of cases) {
      const response = await h.handle(request(CREATE, { auth }));
      expect(response.status).toBe(401);
      expect(await code(response)).toBe("UNAUTHENTICATED");
      expect(h.userRpc).not.toHaveBeenCalled();
    }
  });

  it("returns 400 for invalid, oversized or over-specified bodies", async () => {
    const h = makeHarness();
    const bodies = [
      "",
      "{",
      JSON.stringify({ ...CREATE, extra: 1 }),
      JSON.stringify({ ...CREATE, label: "a\u0007b" }),
      JSON.stringify({ ...ROTATE, grace: "7d" }),
      JSON.stringify({ ...ROTATE, expectedKeyVersion: 1_000_000 }),
      JSON.stringify({ ...CREATE, label: "x".repeat(5000) }),
    ];
    for (const raw of bodies) {
      const response = await h.handle(request(null, { raw }));
      expect(response.status).toBe(400);
      expect(await code(response)).toBe("VALIDATION_ERROR");
    }
    expect(h.userRpc).not.toHaveBeenCalled();
  });

  it("returns 500 without a usable master key and writes nothing", async () => {
    for (const masterKey of [undefined, "not-a-key"]) {
      const h = makeHarness({ masterKey });
      const response = await h.handle(request(CREATE));
      expect(response.status).toBe(500);
      expect(await code(response)).toBe("OPERATION_FAILED");
      expect(h.userRpc).not.toHaveBeenCalled();
    }
  });
});

describe("create and rotate", () => {
  async function decryptArgs(args: UserRpcArgs, connectionId: string, keyVersion: number): Promise<string | null> {
    const key = (await importMasterKey(MASTER))!;
    return decryptSigningSecret(
      key,
      { ciphertext: String(args.p_key_ciphertext), iv: String(args.p_key_iv) },
      { organizationId: ORG, connectionId, keyVersion },
    );
  }

  it("create: 201, the database gets ciphertext bound to version 1, with the caller's token", async () => {
    const h = makeHarness();
    const response = await h.handle(request({ ...CREATE, organizationId: ORG.toUpperCase() }));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const body = createSyncConnectionResponseSchema.parse(await response.json());
    expect(body).toMatchObject({ keyVersion: 1, ingestPath: SRC_INGEST_PATH });

    const [token, fn, args] = h.userRpc.mock.calls[0]!;
    expect(token).toBe(TOKEN);
    expect(fn).toBe("create_sync_connection");
    expect(args).toMatchObject({ p_org: ORG, p_connection_id: body.connectionId, p_label: LABEL, p_kek_version: 1 });
    expect(args.p_kek_check).toBe(await computeKekCheck(MASTER));
    expect(JSON.stringify(args)).not.toContain(body.signingSecret);
    await expect(decryptArgs(args, body.connectionId, 1)).resolves.toBe(body.signingSecret);
  });

  it.each([
    ["24h", 86400, EXPIRES],
    ["none", 0, null],
  ])("rotate with grace %s: 200, encrypted under expected+1", async (grace, seconds, expiresAt) => {
    const h = makeHarness();
    const response = await h.handle(request({ ...ROTATE, expectedKeyVersion: 4, grace }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = rotateSyncConnectionKeyResponseSchema.parse(await response.json());
    expect(body).toMatchObject({ connectionId: CONNECTION, keyVersion: 5, previousKeyExpiresAt: expiresAt });

    const [, fn, args] = h.userRpc.mock.calls[0]!;
    expect(fn).toBe("rotate_sync_connection_key");
    expect(args).toMatchObject({
      p_org: ORG,
      p_connection: CONNECTION,
      p_expected_key_version: 4,
      p_grace_seconds: seconds,
      p_kek_check: await computeKekCheck(MASTER),
    });
    await expect(decryptArgs(args, CONNECTION, 5)).resolves.toBe(body.signingSecret);
    await expect(decryptArgs(args, CONNECTION, 4)).resolves.toBeNull();
  });

  it.each([
    ["42501", "FORBIDDEN: You do not have permission", 403, "FORBIDDEN"],
    ["42501", "SANDBOX_LOCKED: Sandbox organizations are read-only", 403, "SANDBOX_LOCKED"],
    ["P0002", "NOT_FOUND: Record not found", 404, "NOT_FOUND"],
    ["22023", "VALIDATION_ERROR: A label is required", 400, "VALIDATION_ERROR"],
    ["P0001", "INVALID_STATE: The key was already rotated", 409, "INVALID_STATE"],
    ["PGRST301", "JWT expired", 401, "UNAUTHENTICATED"],
    ["XX000", "internal detail with a table name", 500, "OPERATION_FAILED"],
  ])("maps RPC error %s %s", async (sqlstate, message, status, expected) => {
    const h = makeHarness({ userRpc: async () => ({ data: null, error: { code: sqlstate, message } }) });
    const response = await h.handle(request(ROTATE));
    expect(response.status).toBe(status);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: { code: expected } });
    expect(text).not.toContain("cbsk_");
  });

  it("answers 500 without a secret for an unexpected result or a thrown error", async () => {
    const results: SyncConnectionsDeps["userRpc"][] = [
      async () => ({ data: null, error: null }),
      async () => ({ data: { connection_id: CONNECTION, key_version: 9, previous_key_expires_at: null }, error: null }),
      async () => {
        throw new Error("network");
      },
    ];
    for (const userRpc of results) {
      const response = await makeHarness({ userRpc }).handle(request(ROTATE));
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("cbsk_");
    }
  });

  it("never logs the secret, token, label or key material", async () => {
    const h = makeHarness();
    const created = createSyncConnectionResponseSchema.parse(await (await h.handle(request(CREATE))).json());
    const rotated = rotateSyncConnectionKeyResponseSchema.parse(await (await h.handle(request(ROTATE))).json());
    await h.handle(request(CREATE, { auth: null }));
    const logged = JSON.stringify(h.logs);
    const forbidden = [created.signingSecret, rotated.signingSecret, TOKEN, LABEL, MASTER, "cbsk_"];
    for (const [, , args] of h.userRpc.mock.calls) {
      forbidden.push(String(args.p_key_ciphertext), String(args.p_key_iv), String(args.p_kek_check));
    }
    for (const value of forbidden) expect(logged).not.toContain(value);
    expect(h.logs.length).toBe(3);
  });
});

describe("stays compatible with src/lib/schemas/communications.ts", () => {
  it("accepts and rejects the same requests, with the same parsed data", () => {
    const samples: unknown[] = [
      CREATE,
      ROTATE,
      { ...ROTATE, grace: "none" },
      { ...CREATE, label: "" },
      { ...CREATE, label: "   " },
      { ...CREATE, label: "x".repeat(80) },
      { ...CREATE, label: "x".repeat(81) },
      { ...CREATE, label: "tab\there" },
      { ...CREATE, label: "\nsurrounding\n" },
      { ...CREATE, organizationId: "nope" },
      { ...CREATE, extra: true },
      { ...ROTATE, expectedKeyVersion: 0 },
      { ...ROTATE, expectedKeyVersion: 1.5 },
      { ...ROTATE, expectedKeyVersion: 999_999 },
      { ...ROTATE, expectedKeyVersion: 1_000_000 },
      { ...ROTATE, grace: undefined },
      { ...ROTATE, connectionId: undefined },
      { action: "disable", organizationId: ORG, connectionId: CONNECTION },
    ];
    for (const sample of samples) {
      const mine = syncConnectionsRequestSchema.safeParse(sample);
      const theirs = srcRequestSchema.safeParse(sample);
      expect([sample, mine.success]).toEqual([sample, theirs.success]);
      if (mine.success && theirs.success) expect(mine.data).toEqual(theirs.data);
    }
    expect(SYNC_INGEST_PATH).toBe(SRC_INGEST_PATH);
    expect(ROTATION_GRACE_SECONDS).toEqual(SRC_GRACE_SECONDS);
  });

  it("uses no service_role key", () => {
    for (const file of ["index.ts", "handler.ts"]) {
      const source = readFileSync(path.resolve("supabase/functions/sync-connections", file), "utf8");
      expect(source).not.toMatch(/SERVICE_ROLE|SECRET_KEY|adminClient/);
    }
  });
});
