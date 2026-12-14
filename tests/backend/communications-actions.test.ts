import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreateServerSupabaseClient, mockGetUser, mockRevalidatePath, mockInvoke } = vi.hoisted(() => ({
  mockCreateServerSupabaseClient: vi.fn(),
  mockGetUser: vi.fn(),
  mockRevalidatePath: vi.fn(),
  mockInvoke: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mockCreateServerSupabaseClient }));

import {
  createSyncConnectionAction,
  disableSyncConnectionAction,
  rotateSyncConnectionKeyAction,
} from "@/actions/sync-connections";
import {
  getCommunicationDetail,
  listLpCommunications,
  listUnmatchedCommunications,
} from "@/lib/services/communications";
import {
  listRecentWebhookEvents,
  listSyncConnections,
  mapSyncError,
  SYNC_ERROR_MESSAGES,
} from "@/lib/services/sync-connections";

const USER_ID = "11111111-1111-4111-8111-111111111103";
const ORG = "22222222-2222-4222-8222-222222222204";
const CONNECTION = "3c0f9a12-7b4e-4c1d-9e2a-5f6b7c8d9e01";
const LP = "77777777-7777-4777-8777-000000000001";
const TS = "2026-12-11T09:00:00.123456+00:00";
const SECRET = `cbsk_${"S3cr3t".repeat(7)}x`;

interface FakeResponse {
  data?: unknown;
  error?: { code?: string; message?: string } | null;
}
interface Call {
  name: string;
  method: string;
  args: unknown[];
}

let calls: Call[] = [];
let responses: FakeResponse[] = [];

function nextResponse(): Required<FakeResponse> {
  const response = responses.shift();
  if (!response) throw new Error("Unexpected database call");
  return { data: null, error: null, ...response };
}

function fakeFrom(table: string): unknown {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "is", "or", "order", "limit"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ name: table, method, args });
      return builder;
    };
  }
  builder["maybeSingle"] = () => Promise.resolve(nextResponse());
  builder["then"] = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve().then(nextResponse).then(resolve, reject);
  return builder;
}

function fakeRpc(name: string, args: unknown): Promise<Required<FakeResponse>> {
  calls.push({ name, method: "rpc", args: [args] });
  return Promise.resolve(nextResponse());
}

function httpError(status: number, body: unknown): { name: string; context: Response } {
  return {
    name: "FunctionsHttpError",
    context: new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  };
}

const uuidN = (n: number): string => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;

const summaryRow = (n: number): Record<string, unknown> => ({
  id: uuidN(n),
  kind: "email",
  subject: "Allocation",
  snippet: "Short",
  occurred_at: TS,
  ends_at: null,
  participant_count: 2,
  matched_institution_count: 1,
  unknown_participant_count: 0,
});

const savedEnv = { ...process.env };

beforeEach(() => {
  calls = [];
  responses = [];
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_redwood_crest_public_key_001";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
  mockCreateServerSupabaseClient.mockResolvedValue({
    auth: { getUser: mockGetUser },
    from: fakeFrom,
    rpc: fakeRpc,
    functions: { invoke: mockInvoke },
  });
});

afterEach(() => {
  process.env = { ...savedEnv };
});

describe("sync connection actions", () => {
  it("create returns the secret once, without the ingest path, and revalidates", async () => {
    mockInvoke.mockResolvedValue({
      data: { connectionId: CONNECTION, keyVersion: 1, signingSecret: SECRET, ingestPath: "/functions/v1/sync-ingest" },
      error: null,
    });
    const result = await createSyncConnectionAction({ organizationId: ORG, label: "  Primary mailbox " });
    expect(result).toEqual({ success: true, data: { connectionId: CONNECTION, keyVersion: 1, signingSecret: SECRET } });
    expect(mockInvoke).toHaveBeenCalledWith("sync-connections", {
      body: { action: "create", organizationId: ORG, label: "Primary mailbox" },
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/app/[orgSlug]/settings/sync", "page");
  });

  it("rotate defaults to the 24h grace and forwards 'none'", async () => {
    const data = { connectionId: CONNECTION, keyVersion: 2, signingSecret: SECRET, previousKeyExpiresAt: TS };
    mockInvoke.mockResolvedValue({ data, error: null });
    const input = { organizationId: ORG, connectionId: CONNECTION, expectedKeyVersion: 1 };
    expect(await rotateSyncConnectionKeyAction(input)).toEqual({ success: true, data });
    expect(mockInvoke.mock.calls[0]![1]).toEqual({ body: { action: "rotate", ...input, grace: "24h" } });
    await rotateSyncConnectionKeyAction({ ...input, grace: "none" });
    expect(mockInvoke.mock.calls[1]![1]).toEqual({ body: { action: "rotate", ...input, grace: "none" } });
  });

  it("disable calls the RPC directly and never the Edge Function", async () => {
    responses.push({ data: { connection_id: CONNECTION, already_disabled: true } });
    expect(await disableSyncConnectionAction({ organizationId: ORG, connectionId: CONNECTION })).toEqual({
      success: true,
      data: { alreadyDisabled: true },
    });
    expect(calls).toEqual([
      { name: "disable_sync_connection", method: "rpc", args: [{ p_org: ORG, p_connection: CONNECTION }] },
    ]);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("invalid input fails Zod before any network or database call", async () => {
    const results = [
      await createSyncConnectionAction({ organizationId: ORG, label: "   " }),
      await createSyncConnectionAction({ organizationId: ORG, label: "x".repeat(81) }),
      await createSyncConnectionAction({ organizationId: ORG, label: "a\nb" }),
      await createSyncConnectionAction({ organizationId: "nope", label: "Feed" }),
      await rotateSyncConnectionKeyAction({ organizationId: ORG, connectionId: CONNECTION, expectedKeyVersion: 0 }),
      await rotateSyncConnectionKeyAction({ organizationId: ORG, connectionId: CONNECTION, expectedKeyVersion: 1_000_000 }),
      await rotateSyncConnectionKeyAction({
        organizationId: ORG,
        connectionId: CONNECTION,
        expectedKeyVersion: 1,
        grace: "1h" as "none",
      }),
      await disableSyncConnectionAction({ organizationId: ORG, connectionId: "nope" }),
    ];
    for (const result of results) expect(result).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("requires a session", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await createSyncConnectionAction({ organizationId: ORG, label: "Feed" })).toMatchObject({
      success: false,
      code: "UNAUTHENTICATED",
    });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("maps Edge errors to fixed messages and never leaks a secret from a bad response", async () => {
    mockInvoke.mockResolvedValue({ data: null, error: httpError(409, { error: { code: "INVALID_STATE" } }) });
    expect(await createSyncConnectionAction({ organizationId: ORG, label: "Feed" })).toEqual({
      success: false,
      error: SYNC_ERROR_MESSAGES.INVALID_STATE,
      code: "INVALID_STATE",
    });

    for (const response of [
      { data: null, error: httpError(500, { error: { code: "SOMETHING_ELSE" } }) },
      { data: null, error: new Error("network") },
      { data: { signingSecret: SECRET }, error: null },
    ]) {
      mockInvoke.mockResolvedValue(response);
      const result = await createSyncConnectionAction({ organizationId: ORG, label: "Feed" });
      expect(result).toMatchObject({ success: false, code: "OPERATION_FAILED" });
      expect(JSON.stringify(result)).not.toContain(SECRET);
    }
  });

  it("maps database errors by SQLSTATE and prefix, without raw text", async () => {
    expect(mapSyncError({ code: "42501", message: "SANDBOX_LOCKED: x" })).toBe("SANDBOX_LOCKED");
    expect(mapSyncError({ code: "42501", message: "permission denied" })).toBe("FORBIDDEN");
    expect(mapSyncError({ code: "P0002", message: "NOT_FOUND: x" })).toBe("NOT_FOUND");
    expect(mapSyncError({ code: "XX000", message: "NOT_FOUND: x" })).toBe("OPERATION_FAILED");
    responses.push({ error: { code: "P0002", message: "NOT_FOUND: secret table detail" } });
    const result = await disableSyncConnectionAction({ organizationId: ORG, connectionId: CONNECTION });
    expect(result).toEqual({ success: false, error: SYNC_ERROR_MESSAGES.NOT_FOUND, code: "NOT_FOUND" });
  });
});

describe("sync readers", () => {
  it("listSyncConnections maps rows, counts invalid ones and throws when refused", async () => {
    const row = {
      id: CONNECTION,
      label: "Feed",
      provider: "synthetic",
      status: "active",
      current_key_version: 1,
      previous_key_expires_at: null,
      created_at: TS,
      disabled_at: null,
      last_event_received_at: TS,
      current_key_ciphertext: "must-not-pass-through",
    };
    responses.push({ data: [row, { ...row, status: "paused" }] });
    const list = await listSyncConnections(ORG);
    expect(list.droppedRowCount).toBe(1);
    expect(list.connections).toEqual([
      {
        id: CONNECTION,
        label: "Feed",
        provider: "synthetic",
        status: "active",
        currentKeyVersion: 1,
        previousKeyExpiresAt: null,
        createdAt: TS,
        disabledAt: null,
        lastEventReceivedAt: TS,
      },
    ]);

    responses.push({ data: [] });
    expect(await listSyncConnections(ORG)).toEqual({ connections: [], droppedRowCount: 0 });
  });

  it("readers throw a fixed message, never an empty result, when the read cannot be trusted", async () => {
    const readers = [
      { read: (org: string) => listSyncConnections(org), message: "Unable to load sync connections." },
      { read: (org: string) => listRecentWebhookEvents(org, CONNECTION), message: "Unable to load recent deliveries." },
    ];
    for (const { read, message } of readers) {
      for (const error of [
        { code: "42501", message: "FORBIDDEN: canary@redwood.example" },
        { code: "XX000", message: "canary@redwood.example" },
      ]) {
        responses.push({ error });
        await expect(read(ORG)).rejects.toHaveProperty("message", message);
      }
      responses.push({ data: null });
      await expect(read(ORG)).rejects.toHaveProperty("message", message);

      calls = [];
      await expect(read("not-a-uuid")).rejects.toHaveProperty("message", message);
      mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: "bad jwt" } });
      await expect(read(ORG)).rejects.toHaveProperty("message", message);
      expect(calls).toEqual([]);
    }
  });

  it("listRecentWebhookEvents is tenant and connection scoped and bounded", async () => {
    const row = { received_at: TS, event_type: "communication.upsert", communication_kind: "email", outcome: "applied" };
    responses.push({ data: [row, { ...row, outcome: "exploded" }] });
    expect(await listRecentWebhookEvents(ORG, CONNECTION, 9999)).toEqual({
      events: [{ receivedAt: TS, eventType: "communication.upsert", communicationKind: "email", outcome: "applied" }],
      droppedRowCount: 1,
    });
    expect(calls.filter((c) => c.method === "eq").map((c) => c.args)).toEqual([
      ["organization_id", ORG],
      ["connection_id", CONNECTION],
    ]);
    expect(calls.find((c) => c.method === "limit")!.args).toEqual([100]);
  });

  it("listLpCommunications fetches 51, returns 50 and a full-precision cursor, and counts dropped rows", async () => {
    const data = Array.from({ length: 51 }, (_, i) => summaryRow(i + 1));
    data[3] = { ...data[3], kind: "fax" };
    responses.push({ data });
    const page = await listLpCommunications(ORG, LP);
    expect(page.items).toHaveLength(49);
    expect(page.droppedRowCount).toBe(1);
    expect(page.nextCursor).toEqual({ occurredAt: TS, id: uuidN(50) });
    expect(calls[0]).toEqual({
      name: "list_lp_communications",
      method: "rpc",
      args: [{ p_org: ORG, p_lp_institution: LP, p_before_occurred_at: null, p_before_id: null, p_limit: 51 }],
    });

    responses.push({ data: [summaryRow(1)] });
    const last = await listLpCommunications(ORG, LP, page.nextCursor);
    expect(last.nextCursor).toBeNull();
    expect(calls[1]!.args[0]).toMatchObject({ p_before_occurred_at: TS, p_before_id: uuidN(50) });
  });

  it("listUnmatchedCommunications filters unmatched and only interpolates a validated cursor", async () => {
    responses.push({ data: [] }, { data: [] });
    await listUnmatchedCommunications(ORG, { occurredAt: TS, id: uuidN(1) });
    expect(calls.find((c) => c.method === "or")!.args).toEqual([
      `occurred_at.lt."${TS}",and(occurred_at.eq."${TS}",id.lt.${uuidN(1)})`,
    ]);
    expect(calls.filter((c) => c.method === "eq").map((c) => c.args)).toContainEqual(["match_state", "unmatched"]);

    calls = [];
    await listUnmatchedCommunications(ORG, { occurredAt: 'x"),id.gt.0', id: uuidN(1) });
    expect(calls.some((c) => c.method === "or")).toBe(false);
  });

  it("getCommunicationDetail orders participants, resolves institution names and counts invalid rows", async () => {
    const participant = (position: number, extra: Record<string, unknown> = {}) => ({
      id: uuidN(100 + position),
      position,
      role: "attendee",
      email: `p${position}@example.example`,
      display_name: null,
      participant_kind: "lp_contact",
      lp_contact_id: null,
      lp_institution_id: LP,
      ...extra,
    });
    responses.push(
      {
        data: {
          ...summaryRow(1),
          body_text: "<b>plain</b>",
          communication_participants: [participant(1), participant(0, { participant_kind: "unknown", lp_institution_id: null }), { id: "bad" }],
        },
      },
      { data: [{ id: LP, name: "Beacon Endowment" }] },
    );
    const detail = await getCommunicationDetail(ORG, uuidN(1));
    expect(detail!.bodyText).toBe("<b>plain</b>");
    expect(detail!.participants.map((p) => [p.position, p.lpInstitutionName])).toEqual([
      [0, null],
      [1, "Beacon Endowment"],
    ]);
    expect(detail!.droppedParticipantCount).toBe(1);

    responses.push({ data: null });
    expect(await getCommunicationDetail(ORG, uuidN(2))).toBeNull();
    expect(await getCommunicationDetail(ORG, "bad")).toBeNull();
  });
});

describe("zero key leakage", () => {
  it("Cycle 6 server code uses only the cookie-bound client and never logs", () => {
    for (const file of [
      "src/actions/sync-connections.ts",
      "src/lib/services/sync-connections.ts",
      "src/lib/services/communications.ts",
      "src/lib/schemas/communications.ts",
    ]) {
      const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      expect(source, file).not.toMatch(/SERVICE_ROLE|createClient\(|supabase\/admin|SYNC_KEY_ENCRYPTION_KEY/);
      expect(source, file).not.toMatch(/console\./);
    }
  });
});
