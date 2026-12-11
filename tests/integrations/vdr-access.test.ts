import { describe, expect, it, vi } from "vitest";
import {
  vdrAccessDiscardResponseSchema,
  vdrAccessErrorResponseSchema,
  vdrAccessSignResponseSchema,
} from "@/lib/schemas/vdr";
import {
  type AdminRemoveResult,
  type AdminRpcName,
  type AdminSignResult,
  createVdrAccessHandler,
  type LogFields,
  type RpcResult,
  type UserRpcName,
  type VdrAccessDeps,
} from "../../supabase/functions/vdr-access/handler";

// -----------------------------------------------------------------------------
// Synthetic fixtures (fictitious tenant "Borealis University Endowment" workspace)
// -----------------------------------------------------------------------------
const ORG = "6f1c2b9a-4d3e-4a5b-9c8d-7e6f5a4b3c2d";
const OTHER_ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DOC = "b7e2d4c1-8a9f-4e3d-b2c1-a0f9e8d7c6b5";
const OTHER_DOC = "c8f3e5d2-9b0a-4f4e-83d2-b1a0f9e8d7c6";
const VER = "d9a4f6e3-0c1b-4a5f-94e3-c2b1a0f9e8d7";
const ATTEMPT = "e0b5a7f4-1d2c-4b6a-a5f4-d3c2b1a0f9e8";
const LOG_ID = "f1c6b8a5-2e3d-4c7b-b6a5-e4d3c2b1a0f9";
const USER = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

const TOKEN = "eyJhbGciOiJFUzI1NiIsImtpZCI6ImZha2UifQ.eyJzdWIiOiJib3JlYWxpcyJ9.ZmFrZS1zaWduYXR1cmUtYm9yZWFsaXM";
const AUTH_HEADER = `Bearer ${TOKEN}`;
const SERVICE_KEY = "sb_secret_FAKE_kestrel_service_key_for_tests_only";
const STORAGE_PATH = `org/${ORG}/doc/${DOC}/v/${VER}.pdf`;
const SIGNED_TOKEN = "signed-url-token-kestrel-heritage-0001";
const SIGNED_URL = `https://borealis-demo.supabase.example/storage/v1/object/sign/vdr-documents/${STORAGE_PATH}?token=${SIGNED_TOKEN}`;
const RECORDED_EXPIRES_AT = "2026-12-10T12:01:00.123456+00:00";

const SECRETS = [TOKEN, SERVICE_KEY, STORAGE_PATH, SIGNED_URL, SIGNED_TOKEN];

/** Codes the `vdr-access` caller (src/lib/services/vdr-mutations.ts) understands. */
const KNOWN_CODES = new Set([
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "SANDBOX_LOCKED",
  "NOT_FOUND",
  "VALIDATION_ERROR",
  "INVALID_STATE",
  "SIGN_FAILED",
  "METHOD_NOT_ALLOWED",
  "OPERATION_FAILED",
]);

function authorizeAccessData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    attempt_id: ATTEMPT,
    organization_id: ORG,
    document_id: DOC,
    version_id: VER,
    bucket: "vdr-documents",
    storage_path: STORAGE_PATH,
    ttl_seconds: 60,
    watermark: { attempt_id: ATTEMPT, actor_user_id: USER, document_id: DOC, version_id: VER },
    ...overrides,
  };
}

function authorizeDiscardData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version_id: VER,
    document_id: DOC,
    organization_id: ORG,
    bucket: "vdr-documents",
    storage_path: STORAGE_PATH,
    ...overrides,
  };
}

function ok(data: unknown): RpcResult {
  return { data, error: null };
}

function rpcError(code: string, message: string): RpcResult {
  return { data: null, error: { code, message } };
}

interface Harness {
  deps: VdrAccessDeps;
  verifyCaller: ReturnType<typeof vi.fn<(authHeader: string) => Promise<{ userId: string } | null>>>;
  userRpc: ReturnType<
    typeof vi.fn<(token: string, fn: UserRpcName, args: Readonly<Record<string, string>>) => Promise<RpcResult>>
  >;
  adminSign: ReturnType<typeof vi.fn<(bucket: string, path: string, ttl: number) => Promise<AdminSignResult>>>;
  adminRemove: ReturnType<typeof vi.fn<(bucket: string, path: string) => Promise<AdminRemoveResult>>>;
  adminRpc: ReturnType<
    typeof vi.fn<
      (fn: AdminRpcName, args: Readonly<Record<string, string | boolean | null>>) => Promise<RpcResult>
    >
  >;
  log: ReturnType<typeof vi.fn<(event: string, fields: LogFields) => void>>;
  handle: (req: Request) => Promise<Response>;
}

function makeHarness(): Harness {
  const verifyCaller = vi.fn(async (_authHeader: string): Promise<{ userId: string } | null> => ({ userId: USER }));
  const userRpc = vi.fn(
    async (_token: string, fn: UserRpcName, _args: Readonly<Record<string, string>>): Promise<RpcResult> =>
      fn === "authorize_vdr_access" ? ok(authorizeAccessData()) : ok(authorizeDiscardData()),
  );
  const adminSign = vi.fn(
    async (_bucket: string, _path: string, _ttl: number): Promise<AdminSignResult> => ({
      ok: true,
      signedUrl: SIGNED_URL,
    }),
  );
  const adminRemove = vi.fn(async (_bucket: string, _path: string): Promise<AdminRemoveResult> => ({ ok: true }));
  const adminRpc = vi.fn(
    async (fn: AdminRpcName, args: Readonly<Record<string, string | boolean | null>>): Promise<RpcResult> => {
      if (fn === "record_vdr_sign_result") {
        return ok({
          log_id: LOG_ID,
          attempt_id: args.p_attempt_id,
          event: args.p_outcome,
          expires_at: args.p_outcome === "signed" ? RECORDED_EXPIRES_AT : null,
        });
      }
      return ok({
        version_id: args.p_version,
        status: args.p_success ? "discarded" : "failed",
        document_discarded: args.p_success === true,
      });
    },
  );
  const log = vi.fn((_event: string, _fields: LogFields): void => undefined);
  const deps: VdrAccessDeps = {
    verifyCaller,
    userRpc,
    adminSign,
    adminRemove,
    adminRpc,
    log,
    now: () => Date.parse("2026-12-10T12:00:00.000Z"),
  };
  return { deps, verifyCaller, userRpc, adminSign, adminRemove, adminRpc, log, handle: createVdrAccessHandler(deps) };
}

function request(body: unknown, init: { method?: string; auth?: string | null; raw?: string } = {}): Request {
  const headers = new Headers({ "Content-Type": "application/json" });
  const auth = init.auth === undefined ? AUTH_HEADER : init.auth;
  if (auth !== null) headers.set("Authorization", auth);
  const method = init.method ?? "POST";
  return new Request("https://functions.example/vdr-access", {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : (init.raw ?? JSON.stringify(body)),
  });
}

const signBody = { action: "sign", organizationId: ORG, documentId: DOC };
const discardBody = { action: "discard", organizationId: ORG, versionId: VER };

async function readBody(res: Response): Promise<{ text: string; json: unknown }> {
  const text = await res.text();
  return { text, json: JSON.parse(text) as unknown };
}

function expectNoSecrets(text: string): void {
  for (const secret of SECRETS) {
    expect(text).not.toContain(secret);
  }
}

function expectCleanLogs(h: Harness): void {
  const serialized = JSON.stringify(h.log.mock.calls);
  expectNoSecrets(serialized);
  expect(serialized).not.toMatch(/authorization|bearer/i);
}

function expectAuthorizeNeverAdmin(h: Harness): void {
  for (const [fn] of h.adminRpc.mock.calls) {
    expect(["record_vdr_sign_result", "finalize_vdr_discard"]).toContain(fn);
  }
}

async function expectError(res: Response, status: number, code: string): Promise<void> {
  expect(res.status).toBe(status);
  const { text, json } = await readBody(res);
  expect(vdrAccessErrorResponseSchema.safeParse(json).success).toBe(true);
  expect(json).toEqual({ error: { code } });
  expect(KNOWN_CODES.has(code)).toBe(true);
  expectNoSecrets(text);
  expect(text).not.toMatch(/stack|at .*\(|P0002|42501|Record not found/);
}

// -----------------------------------------------------------------------------
// Method, auth and body validation
// -----------------------------------------------------------------------------
describe("vdr-access: request gating", () => {
  it.each(["GET", "OPTIONS", "PUT", "DELETE", "PATCH"])("rejects %s with 405 and touches nothing", async (method) => {
    const h = makeHarness();
    const res = await h.handle(request(signBody, { method }));
    expect(res.headers.get("Allow")).toBe("POST");
    await expectError(res, 405, "METHOD_NOT_ALLOWED");
    expect(h.verifyCaller).not.toHaveBeenCalled();
    expect(h.userRpc).not.toHaveBeenCalled();
    expect(h.adminSign).not.toHaveBeenCalled();
    expect(h.adminRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["missing header", null],
    ["empty header", ""],
    ["basic scheme", "Basic Ym9yZWFsaXM6cGFzc3dvcmQ="],
    ["bearer without token", "Bearer "],
    ["non-JWT bearer", "Bearer not-a-jwt"],
  ])("returns 401 for %s without verifying or calling any RPC", async (_label, auth) => {
    const h = makeHarness();
    await expectError(await h.handle(request(signBody, { auth })), 401, "UNAUTHENTICATED");
    expect(h.verifyCaller).not.toHaveBeenCalled();
    expect(h.userRpc).not.toHaveBeenCalled();
    expect(h.adminRpc).not.toHaveBeenCalled();
    expectCleanLogs(h);
  });

  it("returns 401 when JWT verification fails, before any RPC", async () => {
    const h = makeHarness();
    h.verifyCaller.mockResolvedValueOnce(null);
    await expectError(await h.handle(request(signBody)), 401, "UNAUTHENTICATED");
    expect(h.verifyCaller).toHaveBeenCalledWith(AUTH_HEADER);
    expect(h.userRpc).not.toHaveBeenCalled();
    expect(h.adminSign).not.toHaveBeenCalled();
    expect(h.adminRpc).not.toHaveBeenCalled();
    expectCleanLogs(h);
  });

  it("returns 401 when JWT verification throws or yields a non-uuid subject", async () => {
    const h = makeHarness();
    h.verifyCaller.mockRejectedValueOnce(new Error(`bad token ${TOKEN}`));
    await expectError(await h.handle(request(signBody)), 401, "UNAUTHENTICATED");
    h.verifyCaller.mockResolvedValueOnce({ userId: "anon" });
    await expectError(await h.handle(request(signBody)), 401, "UNAUTHENTICATED");
    expect(h.userRpc).not.toHaveBeenCalled();
    expectCleanLogs(h);
  });

  it.each([
    ["invalid JSON", undefined, "{not json"],
    ["empty body", undefined, ""],
    ["unknown action", { action: "list", organizationId: ORG, documentId: DOC }, undefined],
    ["unknown key", { ...signBody, bucket: "vdr-documents" }, undefined],
    ["client-supplied path", { ...signBody, storagePath: STORAGE_PATH }, undefined],
    ["client-supplied ttl", { ...signBody, ttlSeconds: 3600 }, undefined],
    ["bad uuid", { ...signBody, documentId: "not-a-uuid" }, undefined],
    ["missing field", { action: "sign", organizationId: ORG }, undefined],
    ["discard with documentId", { action: "discard", organizationId: ORG, documentId: DOC }, undefined],
    ["array body", [signBody], undefined],
    ["oversized body", { ...signBody, pad: "x".repeat(5000) }, undefined],
  ])("returns 400 for %s and calls no RPC", async (_label, body, raw) => {
    const h = makeHarness();
    await expectError(await h.handle(request(body, { raw })), 400, "VALIDATION_ERROR");
    expect(h.userRpc).not.toHaveBeenCalled();
    expect(h.adminSign).not.toHaveBeenCalled();
    expect(h.adminRemove).not.toHaveBeenCalled();
    expect(h.adminRpc).not.toHaveBeenCalled();
  });
});

// -----------------------------------------------------------------------------
// SIGN
// -----------------------------------------------------------------------------
describe("vdr-access: sign", () => {
  it("authorizes with the user token, signs RPC-provided path, records `signed`, then returns the URL", async () => {
    const h = makeHarness();
    const res = await h.handle(request(signBody));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const { json } = await readBody(res);

    const parsed = vdrAccessSignResponseSchema.safeParse(json);
    expect(parsed.success).toBe(true);
    expect(json).toEqual({
      signedUrl: SIGNED_URL,
      expiresAt: "2026-12-10T12:01:00.123Z",
      attemptId: ATTEMPT,
    });

    expect(h.userRpc).toHaveBeenCalledTimes(1);
    expect(h.userRpc).toHaveBeenCalledWith(TOKEN, "authorize_vdr_access", { p_org: ORG, p_document: DOC });
    expect(h.adminSign).toHaveBeenCalledWith("vdr-documents", STORAGE_PATH, 60);
    expect(h.adminRpc).toHaveBeenCalledTimes(1);
    expect(h.adminRpc).toHaveBeenCalledWith("record_vdr_sign_result", {
      p_attempt_id: ATTEMPT,
      p_outcome: "signed",
      p_error_code: null,
    });
    // Order: authorize -> sign -> record.
    const order = [
      h.userRpc.mock.invocationCallOrder[0],
      h.adminSign.mock.invocationCallOrder[0],
      h.adminRpc.mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((a, b) => (a ?? 0) - (b ?? 0)));
    expectCleanLogs(h);
    expectAuthorizeNeverAdmin(h);
  });

  it("only the signedUrl field of the success body carries the URL", async () => {
    const h = makeHarness();
    const { json } = await readBody(await h.handle(request(signBody)));
    const { signedUrl: _omit, ...rest } = json as Record<string, unknown>;
    expectNoSecrets(JSON.stringify(rest));
    expect(JSON.stringify(json)).not.toContain(TOKEN);
    expect(JSON.stringify(json)).not.toContain(SERVICE_KEY);
  });

  it("computes expiresAt when the recorded row has none", async () => {
    const h = makeHarness();
    h.adminRpc.mockResolvedValueOnce(ok({ log_id: LOG_ID, attempt_id: ATTEMPT, event: "signed", expires_at: null }));
    const { json } = await readBody(await h.handle(request(signBody)));
    expect(vdrAccessSignResponseSchema.safeParse(json).success).toBe(true);
    expect((json as { expiresAt: string }).expiresAt).toBe("2026-12-10T12:01:00.000Z");
  });

  it("normalizes upper-case request ids before matching the RPC path", async () => {
    const h = makeHarness();
    const res = await h.handle(
      request({ action: "sign", organizationId: ORG.toUpperCase(), documentId: DOC.toUpperCase() }),
    );
    expect(res.status).toBe(200);
    expect(h.userRpc).toHaveBeenCalledWith(TOKEN, "authorize_vdr_access", { p_org: ORG, p_document: DOC });
  });

  it("re-runs authorize on every retry (no caching)", async () => {
    const h = makeHarness();
    h.adminSign.mockResolvedValueOnce({ ok: false });
    await expectError(await h.handle(request(signBody)), 502, "SIGN_FAILED");
    expect((await h.handle(request(signBody))).status).toBe(200);
    h.userRpc.mockResolvedValueOnce(rpcError("P0002", "NOT_FOUND: Record not found or not accessible"));
    await expectError(await h.handle(request(signBody)), 404, "NOT_FOUND");
    expect(h.userRpc).toHaveBeenCalledTimes(3);
    for (const call of h.userRpc.mock.calls) {
      expect(call[0]).toBe(TOKEN);
      expect(call[1]).toBe("authorize_vdr_access");
    }
    // The third (revoked) request never reached signing.
    expect(h.adminSign).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["returns error", async (): Promise<AdminSignResult> => ({ ok: false })],
    [
      "throws",
      async (): Promise<AdminSignResult> => {
        throw new Error(`storage failure for ${STORAGE_PATH} with ${SERVICE_KEY}`);
      },
    ],
  ])("records sign_failed and returns no URL when signing %s", async (_label, impl) => {
    const h = makeHarness();
    h.adminSign.mockImplementationOnce(impl);
    await expectError(await h.handle(request(signBody)), 502, "SIGN_FAILED");
    expect(h.adminRpc).toHaveBeenCalledTimes(1);
    expect(h.adminRpc).toHaveBeenCalledWith("record_vdr_sign_result", {
      p_attempt_id: ATTEMPT,
      p_outcome: "sign_failed",
      p_error_code: "storage_sign_error",
    });
    expectCleanLogs(h);
  });

  it.each([
    ["http URL", `http://borealis-demo.supabase.example/sign?token=${SIGNED_TOKEN}`],
    ["javascript URL", "javascript:alert(1)"],
    ["not a URL", "signed"],
  ])("rejects a non-https signed URL (%s): records sign_failed, no URL", async (_label, signedUrl) => {
    const h = makeHarness();
    h.adminSign.mockResolvedValueOnce({ ok: true, signedUrl });
    const res = await h.handle(request(signBody));
    const text = await res.clone().text();
    expect(text).not.toContain(signedUrl);
    await expectError(res, 502, "SIGN_FAILED");
    expect(h.adminRpc).toHaveBeenCalledWith("record_vdr_sign_result", {
      p_attempt_id: ATTEMPT,
      p_outcome: "sign_failed",
      p_error_code: "invalid_signed_url",
    });
    expect(h.adminRpc).not.toHaveBeenCalledWith("record_vdr_sign_result", expect.objectContaining({ p_outcome: "signed" }));
  });

  it.each([
    ["an error", async (): Promise<RpcResult> => rpcError("P0001", "ALREADY_RECORDED: This access attempt already has an outcome")],
    ["a throw", async (): Promise<RpcResult> => { throw new Error("network down"); }],
    ["malformed data", async (): Promise<RpcResult> => ok({ attempt_id: ATTEMPT })],
    ["a different attempt id", async (): Promise<RpcResult> => ok({ log_id: LOG_ID, attempt_id: LOG_ID, event: "signed", expires_at: RECORDED_EXPIRES_AT })],
    ["a sign_failed event", async (): Promise<RpcResult> => ok({ log_id: LOG_ID, attempt_id: ATTEMPT, event: "sign_failed", expires_at: null })],
  ])("drops the URL when recording `signed` returns %s", async (_label, impl) => {
    const h = makeHarness();
    h.adminRpc.mockImplementationOnce(impl);
    const res = await h.handle(request(signBody));
    await expectError(res, 502, "SIGN_FAILED");
    expect(h.adminSign).toHaveBeenCalledTimes(1);
    expect(h.adminRpc.mock.calls[0]?.[1]).toEqual({ p_attempt_id: ATTEMPT, p_outcome: "signed", p_error_code: null });
    // Best-effort failure record follows (the DB rejects it if `signed` was in fact written).
    expect(h.adminRpc.mock.calls[1]?.[1]).toEqual({
      p_attempt_id: ATTEMPT,
      p_outcome: "sign_failed",
      p_error_code: "record_failed",
    });
    expectCleanLogs(h);
  });

  it.each([
    ["NOT_FOUND", "P0002", "NOT_FOUND: Record not found or not accessible", 404, "NOT_FOUND"],
    ["FORBIDDEN", "42501", "FORBIDDEN: Authentication required", 403, "FORBIDDEN"],
    ["SANDBOX_LOCKED", "42501", "SANDBOX_LOCKED: Sandbox organizations are read-only", 403, "SANDBOX_LOCKED"],
    ["expired JWT", "PGRST301", "JWT expired", 401, "UNAUTHENTICATED"],
    ["spoofed prefix with wrong SQLSTATE", "P0001", "SANDBOX_LOCKED: nope", 500, "OPERATION_FAILED"],
    ["unknown error", "XX000", `internal error near ${STORAGE_PATH}`, 500, "OPERATION_FAILED"],
  ])("denied authorize (%s) never signs or records", async (_label, sqlstate, message, status, code) => {
    const h = makeHarness();
    h.userRpc.mockResolvedValueOnce(rpcError(sqlstate, message));
    const res = await h.handle(request(signBody));
    const text = await res.clone().text();
    expect(text).not.toContain(message);
    await expectError(res, status, code);
    expect(h.adminSign).not.toHaveBeenCalled();
    expect(h.adminRpc).not.toHaveBeenCalled();
    expectCleanLogs(h);
  });

  it("returns SIGN_FAILED without signing or recording when authorize data has no attempt id", async () => {
    const h = makeHarness();
    h.userRpc.mockResolvedValueOnce(ok({ bucket: "vdr-documents", storage_path: STORAGE_PATH }));
    await expectError(await h.handle(request(signBody)), 502, "SIGN_FAILED");
    expect(h.adminSign).not.toHaveBeenCalled();
    expect(h.adminRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong bucket", { bucket: "public-assets" }],
    ["ttl 3600", { ttl_seconds: 3600 }],
    ["ttl as string", { ttl_seconds: "60" }],
    ["other organization", { organization_id: OTHER_ORG }],
    ["other document", { document_id: OTHER_DOC }],
    ["path in other org", { storage_path: `org/${OTHER_ORG}/doc/${DOC}/v/${VER}.pdf` }],
    ["path for other document", { storage_path: `org/${ORG}/doc/${OTHER_DOC}/v/${VER}.pdf` }],
    ["path traversal", { storage_path: `org/${ORG}/doc/${DOC}/../../${OTHER_ORG}/x.pdf` }],
    ["non-pdf path", { storage_path: `org/${ORG}/doc/${DOC}/v/${VER}.html` }],
    ["missing path", { storage_path: undefined }],
    ["path for a different version than the RPC's version_id", { version_id: OTHER_DOC.toUpperCase() }],
  ])("mismatch (%s): records sign_failed `path_mismatch`, never signs", async (_label, overrides) => {
    const h = makeHarness();
    h.userRpc.mockResolvedValueOnce(ok(authorizeAccessData(overrides)));
    await expectError(await h.handle(request(signBody)), 502, "SIGN_FAILED");
    expect(h.adminSign).not.toHaveBeenCalled();
    expect(h.adminRpc).toHaveBeenCalledTimes(1);
    expect(h.adminRpc).toHaveBeenCalledWith("record_vdr_sign_result", {
      p_attempt_id: ATTEMPT,
      p_outcome: "sign_failed",
      p_error_code: "path_mismatch",
    });
    expectCleanLogs(h);
  });

  it("maps an unexpected throw from the user RPC to OPERATION_FAILED without echoing it", async () => {
    const h = makeHarness();
    h.userRpc.mockRejectedValueOnce(new Error(`fetch failed Authorization: Bearer ${TOKEN}`));
    await expectError(await h.handle(request(signBody)), 500, "OPERATION_FAILED");
    expect(h.adminSign).not.toHaveBeenCalled();
    expectCleanLogs(h);
  });
});

// -----------------------------------------------------------------------------
// DISCARD
// -----------------------------------------------------------------------------
describe("vdr-access: discard", () => {
  it("authorizes with the user token, removes the RPC-provided object, finalizes success", async () => {
    const h = makeHarness();
    const res = await h.handle(request(discardBody));
    expect(res.status).toBe(200);
    const { text, json } = await readBody(res);
    expect(vdrAccessDiscardResponseSchema.safeParse(json).success).toBe(true);
    expect(json).toEqual({ versionId: VER, status: "discarded", documentDiscarded: true });
    expectNoSecrets(text);

    expect(h.userRpc).toHaveBeenCalledWith(TOKEN, "authorize_vdr_discard", { p_org: ORG, p_version: VER });
    expect(h.adminRemove).toHaveBeenCalledWith("vdr-documents", STORAGE_PATH);
    expect(h.adminRpc).toHaveBeenCalledTimes(1);
    expect(h.adminRpc).toHaveBeenCalledWith("finalize_vdr_discard", { p_version: VER, p_success: true });
    expect(h.adminSign).not.toHaveBeenCalled();
    expectCleanLogs(h);
    expectAuthorizeNeverAdmin(h);
  });

  it("passes documentDiscarded=false through from the RPC", async () => {
    const h = makeHarness();
    h.adminRpc.mockResolvedValueOnce(ok({ version_id: VER, status: "discarded", document_discarded: false }));
    const { json } = await readBody(await h.handle(request(discardBody)));
    expect(json).toEqual({ versionId: VER, status: "discarded", documentDiscarded: false });
  });

  it.each([
    ["returns error", async (): Promise<AdminRemoveResult> => ({ ok: false })],
    [
      "throws",
      async (): Promise<AdminRemoveResult> => {
        throw new Error(`remove failed for ${STORAGE_PATH}`);
      },
    ],
  ])("remove %s: finalize(false) and an error response", async (_label, impl) => {
    const h = makeHarness();
    h.adminRemove.mockImplementationOnce(impl);
    await expectError(await h.handle(request(discardBody)), 502, "OPERATION_FAILED");
    expect(h.adminRpc).toHaveBeenCalledTimes(1);
    expect(h.adminRpc).toHaveBeenCalledWith("finalize_vdr_discard", { p_version: VER, p_success: false });
    expectCleanLogs(h);
  });

  it.each([
    ["FORBIDDEN (deal lead, not own upload)", "42501", "FORBIDDEN: Deal leads can only discard their own uploads", 403, "FORBIDDEN"],
    ["INVALID_STATE", "P0001", "INVALID_STATE: Only a pending or failed upload can be discarded", 409, "INVALID_STATE"],
    ["NOT_FOUND", "P0002", "NOT_FOUND: Record not found or not accessible", 404, "NOT_FOUND"],
    ["SANDBOX_LOCKED", "42501", "SANDBOX_LOCKED: Sandbox organizations are read-only", 403, "SANDBOX_LOCKED"],
  ])("denied discard (%s): no remove, no admin RPC", async (_label, sqlstate, message, status, code) => {
    const h = makeHarness();
    h.userRpc.mockResolvedValueOnce(rpcError(sqlstate, message));
    await expectError(await h.handle(request(discardBody)), status, code);
    expect(h.adminRemove).not.toHaveBeenCalled();
    expect(h.adminRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong bucket", { bucket: "public-assets" }],
    ["other organization", { organization_id: OTHER_ORG }],
    ["other version", { version_id: OTHER_DOC }],
    ["path in other org", { storage_path: `org/${OTHER_ORG}/doc/${DOC}/v/${VER}.pdf` }],
    ["path traversal", { storage_path: `org/${ORG}/doc/${DOC}/../../../x.pdf` }],
    ["malformed result", { storage_path: 42 }],
    ["path for a different version", { storage_path: `org/${ORG}/doc/${DOC}/v/${OTHER_DOC}.pdf` }],
  ])("mismatch (%s): never removes, reverts with finalize(false)", async (_label, overrides) => {
    const h = makeHarness();
    h.userRpc.mockResolvedValueOnce(ok(authorizeDiscardData(overrides)));
    await expectError(await h.handle(request(discardBody)), 500, "OPERATION_FAILED");
    expect(h.adminRemove).not.toHaveBeenCalled();
    expect(h.adminRpc).toHaveBeenCalledTimes(1);
    expect(h.adminRpc).toHaveBeenCalledWith("finalize_vdr_discard", { p_version: VER, p_success: false });
  });

  it("maps a finalize error after removal to its code", async () => {
    const h = makeHarness();
    h.adminRpc.mockResolvedValueOnce(rpcError("P0001", "INVALID_STATE: This version is not being discarded"));
    await expectError(await h.handle(request(discardBody)), 409, "INVALID_STATE");
    expect(h.adminRemove).toHaveBeenCalledTimes(1);
  });

  it("passes through `failed` when the object reappeared after removal (retryable)", async () => {
    const h = makeHarness();
    h.adminRpc.mockResolvedValueOnce(ok({ version_id: VER, status: "failed", document_discarded: false }));
    const res = await h.handle(request(discardBody));
    expect(res.status).toBe(200);
    const { text, json } = await readBody(res);
    expect(vdrAccessDiscardResponseSchema.safeParse(json).success).toBe(true);
    expect(json).toEqual({ versionId: VER, status: "failed", documentDiscarded: false });
    expectNoSecrets(text);
    expect(h.adminRemove).toHaveBeenCalledTimes(1);
    expect(h.adminRpc).toHaveBeenCalledTimes(1);
    expect(h.adminRpc).toHaveBeenCalledWith("finalize_vdr_discard", { p_version: VER, p_success: true });
    expectCleanLogs(h);
  });

  it("rejects an inconsistent finalize result (failed version but document discarded)", async () => {
    const h = makeHarness();
    h.adminRpc.mockResolvedValueOnce(ok({ version_id: VER, status: "failed", document_discarded: true }));
    await expectError(await h.handle(request(discardBody)), 500, "OPERATION_FAILED");
  });

  it("rejects a malformed finalize result", async () => {
    const h = makeHarness();
    h.adminRpc.mockResolvedValueOnce(ok({ version_id: VER, status: "discarding", document_discarded: false }));
    await expectError(await h.handle(request(discardBody)), 500, "OPERATION_FAILED");
  });
});
