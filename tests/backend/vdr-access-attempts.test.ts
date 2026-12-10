import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreateServerSupabaseClient, mockGetUser } = vi.hoisted(() => ({
  mockCreateServerSupabaseClient: vi.fn(),
  mockGetUser: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: mockCreateServerSupabaseClient,
}));

import {
  describeVdrAccessAttempt,
  groupVdrAccessAttempts,
  VDR_ACCESS_LOG_COLUMNS,
  VDR_LINK_TTL_COPY,
  VDR_SIGNED_URL_TTL_SECONDS,
  type VdrAccessAttemptDTO,
  vdrAccessLogRowSchema,
} from "@/lib/schemas/vdr";
import { listVdrAccessAttempts, VDR_ACCESS_LOG_MAX_ROWS } from "@/lib/services/vdr";

/** Fictitious fixtures (Redwood Crest Capital workspace, Solstice Municipal Pension LP). */
const ORG = "22222222-2222-4222-8222-222222222204";
const OTHER_ORG = "22222222-2222-4222-8222-222222222299";
const DOC = "44444444-4444-4444-8444-000000000001";
const VER = "45454545-4545-4545-8545-000000000001";
const USER = "11111111-1111-4111-8111-111111111103";
const LP = "77777777-7777-4777-8777-000000000001";

const attemptId = (n: number): string => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const terminalId = (n: number): string => `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (minute: number, second = 0): string =>
  `2026-12-10T10:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000+00:00`;

function authorizedRow(n: number, minute: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: attemptId(n),
    organization_id: ORG,
    attempt_id: attemptId(n),
    event: "authorized",
    actor_user_id: USER,
    document_id: DOC,
    version_id: VER,
    lp_institution_id: LP,
    ttl_seconds: 60,
    expires_at: null,
    error_code: null,
    created_at: at(minute),
    ...overrides,
  };
}

function signedRow(n: number, minute: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...authorizedRow(n, minute),
    id: terminalId(n),
    event: "signed",
    expires_at: at(minute + 1),
    created_at: at(minute, 1),
    ...overrides,
  };
}

function failedRow(n: number, minute: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...authorizedRow(n, minute),
    id: terminalId(n),
    event: "sign_failed",
    error_code: "storage_unavailable",
    created_at: at(minute, 1),
    ...overrides,
  };
}

const FORBIDDEN = /viewed|downloaded|opened/i;

describe("vdrAccessLogRowSchema", () => {
  it("accepts valid authorized, signed and sign_failed rows and normalises timestamps to UTC ISO", () => {
    const parsed = vdrAccessLogRowSchema.parse(authorizedRow(1, 0));
    expect(parsed.created_at).toBe("2026-12-10T10:00:00.000Z");
    expect(vdrAccessLogRowSchema.safeParse(signedRow(1, 0)).success).toBe(true);
    expect(vdrAccessLogRowSchema.safeParse(failedRow(1, 0)).success).toBe(true);
    expect(vdrAccessLogRowSchema.safeParse(authorizedRow(1, 0, { lp_institution_id: null })).success).toBe(true);
  });

  it("rejects rows that violate the migration CHECK constraints", () => {
    const bad: Record<string, unknown>[] = [
      authorizedRow(1, 0, { attempt_id: attemptId(2) }), // authorized must have id = attempt_id
      signedRow(1, 0, { id: attemptId(1) }), // terminal must not have id = attempt_id
      signedRow(1, 0, { expires_at: null }), // signed needs expires_at
      authorizedRow(1, 0, { expires_at: at(1) }), // only signed has expires_at
      failedRow(1, 0, { error_code: null }), // sign_failed needs error_code
      signedRow(1, 0, { error_code: "x" }), // only sign_failed has error_code
      failedRow(1, 0, { error_code: "Bad Code!" }),
      authorizedRow(1, 0, { event: "viewed" }),
      authorizedRow(1, 0, { ttl_seconds: 0 }),
      authorizedRow(1, 0, { ttl_seconds: 301 }),
      authorizedRow(1, 0, { created_at: "2026-12-10T10:00:00" }), // no timezone
      authorizedRow(1, 0, { document_id: "not-a-uuid" }),
    ];
    for (const row of bad) {
      expect(vdrAccessLogRowSchema.safeParse(row).success, JSON.stringify(row)).toBe(false);
    }
  });

  it("column list never selects the watermark (holds the institution name)", () => {
    expect(VDR_ACCESS_LOG_COLUMNS).not.toContain("watermark");
    expect(VDR_ACCESS_LOG_COLUMNS).not.toContain("*");
  });
});

describe("groupVdrAccessAttempts", () => {
  it("terminal row decides the outcome; authorized-only is unresolved; newest first", () => {
    const result = groupVdrAccessAttempts([
      signedRow(3, 30),
      failedRow(2, 20),
      authorizedRow(3, 30),
      authorizedRow(2, 20),
      authorizedRow(1, 10),
    ]);
    expect(result.malformedRowCount).toBe(0);
    expect(result.incompleteAttemptCount).toBe(0);
    expect(result.attempts).toEqual<VdrAccessAttemptDTO[]>([
      {
        attemptId: attemptId(3),
        documentId: DOC,
        versionId: VER,
        actorUserId: USER,
        lpInstitutionId: LP,
        authorizedAt: "2026-12-10T10:30:00.000Z",
        outcome: "signed",
        expiresAt: "2026-12-10T10:31:00.000Z",
        errorCode: null,
      },
      {
        attemptId: attemptId(2),
        documentId: DOC,
        versionId: VER,
        actorUserId: USER,
        lpInstitutionId: LP,
        authorizedAt: "2026-12-10T10:20:00.000Z",
        outcome: "sign_failed",
        expiresAt: null,
        errorCode: "storage_unavailable",
      },
      {
        attemptId: attemptId(1),
        documentId: DOC,
        versionId: VER,
        actorUserId: USER,
        lpInstitutionId: LP,
        authorizedAt: "2026-12-10T10:10:00.000Z",
        outcome: "unresolved",
        expiresAt: null,
        errorCode: null,
      },
    ]);
  });

  it("is order-independent and breaks equal timestamps by attempt id", () => {
    const rows = [authorizedRow(2, 5), authorizedRow(1, 5), signedRow(1, 5)];
    const forward = groupVdrAccessAttempts(rows);
    const reversed = groupVdrAccessAttempts([...rows].reverse());
    expect(forward).toEqual(reversed);
    expect(forward.attempts.map((a) => a.attemptId)).toEqual([attemptId(1), attemptId(2)]);
  });

  it("counts malformed rows and duplicate row ids without throwing", () => {
    const result = groupVdrAccessAttempts([
      null,
      undefined,
      42,
      "row",
      {},
      authorizedRow(1, 0, { event: "downloaded" }),
      authorizedRow(2, 0),
      authorizedRow(2, 0),
    ]);
    expect(result.malformedRowCount).toBe(7);
    expect(result.attempts.map((a) => a.attemptId)).toEqual([attemptId(2)]);
  });

  it("drops (and counts) attempts that cannot be reported honestly", () => {
    const result = groupVdrAccessAttempts([
      // terminal without its authorized row (outside the fetched window)
      signedRow(1, 1),
      // two terminal rows for one attempt
      authorizedRow(2, 2),
      signedRow(2, 2),
      failedRow(2, 2, { id: "c0000000-0000-4000-8000-000000000002" }),
      // terminal does not match its authorized row
      authorizedRow(3, 3),
      signedRow(3, 3, { document_id: "44444444-4444-4444-8444-000000000009" }),
      authorizedRow(4, 4),
      signedRow(4, 4, { organization_id: OTHER_ORG }),
      authorizedRow(5, 5),
      failedRow(5, 5, { lp_institution_id: null }),
      // one good attempt
      authorizedRow(6, 6, { lp_institution_id: null }),
      signedRow(6, 6, { lp_institution_id: null }),
    ]);
    expect(result.incompleteAttemptCount).toBe(5);
    expect(result.malformedRowCount).toBe(0);
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]).toMatchObject({ attemptId: attemptId(6), outcome: "signed", lpInstitutionId: null });
  });

  it("returns an empty grouping for no rows", () => {
    expect(groupVdrAccessAttempts([])).toEqual({ attempts: [], malformedRowCount: 0, incompleteAttemptCount: 0 });
  });
});

describe("describeVdrAccessAttempt and VDR_LINK_TTL_COPY", () => {
  it("returns exactly the approved labels", () => {
    expect(describeVdrAccessAttempt({ outcome: "signed", expiresAt: "2026-12-10T10:31:00.000Z" })).toEqual({
      label: "Access link issued",
      tone: "neutral",
      expiresAt: "2026-12-10T10:31:00.000Z",
    });
    expect(describeVdrAccessAttempt({ outcome: "unresolved", expiresAt: null })).toEqual({
      label: "Authorized (signing outcome unknown)",
      tone: "warning",
      expiresAt: null,
    });
    expect(describeVdrAccessAttempt({ outcome: "sign_failed", expiresAt: null })).toEqual({
      label: "Link signing failed",
      tone: "danger",
      expiresAt: null,
    });
  });

  it("never claims the document was viewed, downloaded or opened", () => {
    for (const outcome of ["signed", "unresolved", "sign_failed"] as const) {
      const { label } = describeVdrAccessAttempt({ outcome, expiresAt: outcome === "signed" ? at(1) : null });
      expect(label).not.toMatch(FORBIDDEN);
    }
  });

  it("TTL copy is honest: token lifetime, not a hard cutoff, caches and copies outside app control", () => {
    expect(VDR_LINK_TTL_COPY).toContain(`${VDR_SIGNED_URL_TTL_SECONDS}-second`);
    expect(VDR_LINK_TTL_COPY).toMatch(/not a hard cutoff/);
    expect(VDR_LINK_TTL_COPY).toMatch(/browser caches/);
    expect(VDR_LINK_TTL_COPY).toMatch(/CDN propagation/);
    expect(VDR_LINK_TTL_COPY).toMatch(/outside the app's control/);
    // It describes copies a recipient may already hold; it never says an access happened.
    expect(VDR_LINK_TTL_COPY).not.toMatch(/\b(viewed|opened)\b/i);
  });
});

// -----------------------------------------------------------------------------
// Service: listVdrAccessAttempts (mocked cookie-bound client)
// -----------------------------------------------------------------------------
interface Call {
  table: string;
  method: string;
  args: unknown[];
}
let calls: Call[] = [];
let responses: { data?: unknown; error?: { message: string } | null }[] = [];

function fakeFrom(table: string): unknown {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "limit"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ table, method, args });
      return builder;
    };
  }
  builder["then"] = (resolve: (v: unknown) => unknown, reject: (r: unknown) => unknown) =>
    Promise.resolve()
      .then(() => {
        const r = responses.shift();
        if (!r) throw new Error("Unexpected database call");
        return { data: null, error: null, ...r };
      })
      .then(resolve, reject);
  return builder;
}
const argsOf = (method: string): unknown[][] => calls.filter((c) => c.method === method).map((c) => c.args);

describe("listVdrAccessAttempts", () => {
  beforeEach(() => {
    calls = [];
    responses = [];
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_redwood_crest_public_key_001";
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    mockGetUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
    mockCreateServerSupabaseClient.mockResolvedValue({ auth: { getUser: mockGetUser }, from: fakeFrom });
  });

  it("one bounded, org- and document-scoped query, newest first, grouped", async () => {
    responses = [{ data: [signedRow(2, 20), authorizedRow(2, 20), authorizedRow(1, 10)] }];
    const result = await listVdrAccessAttempts(ORG, DOC);
    expect(calls.every((c) => c.table === "vdr_access_logs")).toBe(true);
    expect(argsOf("select")).toEqual([[VDR_ACCESS_LOG_COLUMNS]]);
    expect(argsOf("eq")).toEqual([
      ["organization_id", ORG],
      ["document_id", DOC],
    ]);
    expect(argsOf("order")).toEqual([
      ["created_at", { ascending: false }],
      ["id", { ascending: true }],
    ]);
    expect(argsOf("limit")).toEqual([[150]]);
    expect(result).toEqual({
      attempts: [
        expect.objectContaining({ attemptId: attemptId(2), outcome: "signed" }),
        expect.objectContaining({ attemptId: attemptId(1), outcome: "unresolved" }),
      ],
      truncated: false,
      droppedRowCount: 0,
    });
  });

  it("bounds the fetch to 600 rows and falls back to the default for invalid limits", async () => {
    responses = [{ data: [] }, { data: [] }, { data: [] }];
    await listVdrAccessAttempts(ORG, DOC, 10_000);
    await listVdrAccessAttempts(ORG, DOC, 0);
    await listVdrAccessAttempts(ORG, DOC, 2.5);
    expect(argsOf("limit")).toEqual([[VDR_ACCESS_LOG_MAX_ROWS], [150], [150]]);
  });

  it("returns at most `limit` attempts and flags truncation", async () => {
    responses = [{ data: [authorizedRow(3, 30), authorizedRow(2, 20), authorizedRow(1, 10)] }];
    const result = await listVdrAccessAttempts(ORG, DOC, 2);
    expect(argsOf("limit")).toEqual([[6]]);
    expect(result.attempts.map((a) => a.attemptId)).toEqual([attemptId(3), attemptId(2)]);
    expect(result.truncated).toBe(true);
  });

  it("flags truncation when the row window is full or an attempt is incomplete", async () => {
    const full = [signedRow(2, 20), authorizedRow(2, 20), signedRow(1, 10)];
    responses = [{ data: full }];
    const result = await listVdrAccessAttempts(ORG, DOC, 1);
    expect(result.attempts.map((a) => a.attemptId)).toEqual([attemptId(2)]);
    expect(result.truncated).toBe(true);
    expect(result.droppedRowCount).toBe(1);

    responses = [{ data: [signedRow(1, 10)] }];
    const orphan = await listVdrAccessAttempts(ORG, DOC);
    expect(orphan).toEqual({ attempts: [], truncated: true, droppedRowCount: 1 });
  });

  it("is null-safe on invalid rows and a null data payload", async () => {
    responses = [{ data: [null, { id: "x" }, authorizedRow(1, 10)] }, { data: null }];
    const result = await listVdrAccessAttempts(ORG, DOC);
    expect(result.attempts).toHaveLength(1);
    expect(result.droppedRowCount).toBe(2);
    expect(await listVdrAccessAttempts(ORG, DOC)).toEqual({ attempts: [], truncated: false, droppedRowCount: 0 });
  });

  it("throws a generic error on a query failure (no database detail)", async () => {
    responses = [{ error: { message: 'relation "vdr_access_logs" permission denied' } }];
    await expect(listVdrAccessAttempts(ORG, DOC)).rejects.toThrow(/^Unable to load access history\.$/);
  });

  it("returns empty without querying for invalid ids or no session", async () => {
    expect(await listVdrAccessAttempts("not-a-uuid", DOC)).toEqual({ attempts: [], truncated: false, droppedRowCount: 0 });
    expect(await listVdrAccessAttempts(ORG, "nope")).toEqual({ attempts: [], truncated: false, droppedRowCount: 0 });
    expect(calls).toEqual([]);
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();

    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await listVdrAccessAttempts(ORG, DOC)).toEqual({ attempts: [], truncated: false, droppedRowCount: 0 });
    expect(calls).toEqual([]);
  });
});
