import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
  analyzeCommunicationAction,
  approveAiSuggestionAction,
  dismissAiSuggestionAction,
} from "@/actions/ai-suggestions";
import {
  type AiSuggestionErrorCode,
  deriveReviewCapabilities,
  formatReviewCursor,
  parseReviewCursor,
  REVIEW_PAGE_SIZE,
} from "@/lib/schemas/ai-suggestions";
import {
  AI_SUGGESTION_ERROR_MESSAGES,
  countPendingSuggestions,
  listAnalyzableDeals,
  listReviewSuggestions,
  listSuggestionsForCommunication,
  mapAiSuggestionDatabaseError,
} from "@/lib/services/ai-suggestions";
import type { AiExtractErrorCode } from "../../supabase/functions/ai-extract/handler";

const USER_ID = "11111111-1111-4111-8111-111111111103";
const ORG = "22222222-2222-4222-8222-222222222204";
const COMM = "33333333-3333-4333-8333-333333333301";
const DEAL = "44444444-4444-4444-8444-444444444401";
const SUGGESTION = "55555555-5555-4555-8555-555555555501";
const FUND = "66666666-6666-4666-8666-666666666601";
const LP = "77777777-7777-4777-8777-000000000001";
const TS = "2026-12-22T09:00:00.123456+00:00";

interface FakeResponse {
  data?: unknown;
  error?: { code?: string; message?: string } | null;
  count?: number | null;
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
  return { data: null, error: null, count: null, ...response };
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

function httpError(code: string): { name: string; context: Response } {
  return {
    name: "FunctionsHttpError",
    context: new Response(JSON.stringify({ success: false, code }), { status: 409 }),
  };
}

const analyzeInput = { organizationId: ORG, communicationId: COMM, dealId: DEAL };
const approveInput = { organizationId: ORG, suggestionId: SUGGESTION, expectedDealVersion: 3, amount: "2,500,000" };
const dismissInput = { organizationId: ORG, suggestionId: SUGGESTION };

const dealRow = {
  id: DEAL,
  organization_id: ORG,
  fund_id: FUND,
  lp_institution_id: LP,
  stage: "soft_circle",
  open_amount_cents: 250_000_000,
  row_version: 4,
  created_at: TS,
  updated_at: TS,
};

function suggestionRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: SUGGESTION,
    status: "pending",
    proposed_amount_cents: 250_000_000,
    final_amount_cents: null,
    currency: "USD",
    evidence_quote: "Solstice Municipal Pension can commit $2.5 million.",
    model: "synthetic-model",
    created_at: TS,
    decided_at: null,
    decided_by: null,
    communications: { id: COMM, kind: "email", subject: "Fund III", occurred_at: TS },
    deals: {
      id: DEAL,
      stage: "engaged",
      open_amount_cents: null,
      row_version: 3,
      fund_id: FUND,
      lp_institution_id: LP,
      funds: { name: "Redwood Crest Capital III" },
      lp_institutions: { name: "Solstice Municipal Pension" },
    },
    ...overrides,
  };
}

beforeEach(() => {
  calls = [];
  responses = [];
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_redwood_crest_public_001";
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
  mockCreateServerSupabaseClient.mockResolvedValue({
    auth: { getUser: mockGetUser },
    from: fakeFrom,
    rpc: fakeRpc,
    functions: { invoke: mockInvoke },
  });
});

describe("Zod runs first", () => {
  it("rejects bad input before any RPC or invoke", async () => {
    const results = await Promise.all([
      analyzeCommunicationAction({ ...analyzeInput, dealId: "nope" }),
      approveAiSuggestionAction({ ...approveInput, amount: "0" }),
      approveAiSuggestionAction({ ...approveInput, amount: "1.234" }),
      approveAiSuggestionAction({ ...approveInput, expectedDealVersion: 0 }),
      dismissAiSuggestionAction({ ...dismissInput, suggestionId: "x" }),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    }
    expect(results[1]).toMatchObject({ fieldErrors: { amount: expect.any(Array) } });
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("requires a session", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await analyzeCommunicationAction(analyzeInput)).toMatchObject({ code: "UNAUTHENTICATED" });
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});

describe("analyzeCommunicationAction", () => {
  it.each(["created", "existing"] as const)("sends only the three ids and returns %s", async (outcome) => {
    mockInvoke.mockResolvedValue({
      data: { success: true, outcome, suggestionId: SUGGESTION, status: "pending" },
      error: null,
    });
    const extra = { ...analyzeInput, extra: "x" };
    expect(await analyzeCommunicationAction(extra)).toEqual({
      success: true,
      data: { outcome, suggestionId: SUGGESTION },
    });
    expect(mockInvoke).toHaveBeenCalledWith("ai-extract", { body: analyzeInput });
    expect(mockRevalidatePath.mock.calls.map((call) => call[0])).toEqual([
      "/app/[orgSlug]/pipeline",
      "/app/[orgSlug]/funds",
      "/app/[orgSlug]/review",
      "/app/[orgSlug]/communications",
      "/app/[orgSlug]/lps",
      "/app/[orgSlug]",
    ]);
  });

  it("reports no commitment with a null id", async () => {
    mockInvoke.mockResolvedValue({ data: { success: true, outcome: "no_commitment_found" }, error: null });
    expect(await analyzeCommunicationAction(analyzeInput)).toEqual({
      success: true,
      data: { outcome: "no_commitment_found", suggestionId: null },
    });
  });

  // A new Edge code fails to typecheck here until it is mapped.
  const EDGE: Record<AiExtractErrorCode, AiSuggestionErrorCode> = {
    UNAUTHENTICATED: "UNAUTHENTICATED",
    VALIDATION_ERROR: "VALIDATION_ERROR",
    FORBIDDEN: "FORBIDDEN",
    NOT_FOUND: "NOT_FOUND",
    SANDBOX_LOCKED: "SANDBOX_LOCKED",
    ARCHIVED_RECORD: "ARCHIVED_RECORD",
    FUND_NOT_RAISING: "FUND_NOT_RAISING",
    INVALID_TRANSITION: "INVALID_TRANSITION",
    NO_SOURCE_TEXT: "NO_SOURCE_TEXT",
    INPUT_TOO_LARGE: "INPUT_TOO_LARGE",
    RATE_LIMITED: "RATE_LIMITED",
    SOURCE_CHANGED: "SOURCE_CHANGED",
    CURRENCY_MISMATCH: "CURRENCY_MISMATCH",
    AI_BLOCKED: "AI_BLOCKED",
    AI_TRUNCATED: "AI_TRUNCATED",
    AI_INVALID_OUTPUT: "AI_INVALID_OUTPUT",
    AI_TIMEOUT: "AI_TIMEOUT",
    AI_BUSY: "AI_BUSY",
    AI_UNAVAILABLE: "AI_UNAVAILABLE",
    NOT_CONFIGURED: "NOT_CONFIGURED",
    METHOD_NOT_ALLOWED: "OPERATION_FAILED",
    OPERATION_FAILED: "OPERATION_FAILED",
  };

  it.each(Object.entries(EDGE))("maps Edge code %s", async (edge, code) => {
    mockInvoke.mockResolvedValue({ data: null, error: httpError(edge) });
    expect(await analyzeCommunicationAction(analyzeInput)).toEqual({
      success: false,
      code,
      error: AI_SUGGESTION_ERROR_MESSAGES[code],
    });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("never leaks unknown failures", async () => {
    const failures = [
      { data: null, error: httpError("SECRET_INTERNAL") },
      { data: null, error: { message: "relay secret" } },
      { data: { success: true, outcome: "surprise" }, error: null },
    ];
    for (const failure of failures) {
      mockInvoke.mockResolvedValue(failure);
      expect(await analyzeCommunicationAction(analyzeInput)).toEqual({
        success: false,
        code: "OPERATION_FAILED",
        error: AI_SUGGESTION_ERROR_MESSAGES.OPERATION_FAILED,
      });
    }
    mockInvoke.mockRejectedValue(new Error("boom"));
    expect(await analyzeCommunicationAction(analyzeInput)).toMatchObject({ code: "OPERATION_FAILED" });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });
});

describe("approve and dismiss", () => {
  const RULES: [string, string, AiSuggestionErrorCode][] = [
    ["SANDBOX_LOCKED:", "42501", "SANDBOX_LOCKED"],
    ["ARCHIVED_RECORD:", "42501", "ARCHIVED_RECORD"],
    ["FORBIDDEN:", "42501", "FORBIDDEN"],
    ["NOT_FOUND:", "P0002", "NOT_FOUND"],
    ["VALIDATION_ERROR:", "22023", "VALIDATION_ERROR"],
    ["FUND_NOT_RAISING:", "P0001", "FUND_NOT_RAISING"],
    ["INVALID_TRANSITION:", "P0001", "INVALID_TRANSITION"],
    ["AMOUNT_REQUIRED:", "P0001", "AMOUNT_REQUIRED"],
    ["STALE_WRITE:", "P0001", "STALE_WRITE"],
    ["ALREADY_DECIDED:", "P0001", "ALREADY_DECIDED"],
    ["SOURCE_CHANGED:", "P0001", "SOURCE_CHANGED"],
  ];

  it.each(RULES)("maps %s with SQLSTATE %s", async (prefix, sqlstate, code) => {
    responses = [{ error: { code: sqlstate, message: `${prefix} secret row 123` } }];
    expect(await approveAiSuggestionAction(approveInput)).toEqual({
      success: false,
      code,
      error: AI_SUGGESTION_ERROR_MESSAGES[code],
    });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("explains both causes of INVALID_TRANSITION", () => {
    expect(AI_SUGGESTION_ERROR_MESSAGES.INVALID_TRANSITION).toContain("Prospect, Engaged or Soft circle");
    expect(AI_SUGGESTION_ERROR_MESSAGES.INVALID_TRANSITION).toContain("already at this amount");
  });

  it("does not trust a prefix with the wrong SQLSTATE", () => {
    for (const [prefix, , code] of RULES) {
      expect(mapAiSuggestionDatabaseError({ code: "XX000", message: prefix }), code).toBe("OPERATION_FAILED");
    }
    expect(mapAiSuggestionDatabaseError({ code: "42501", message: "ALREADY_DECIDED:" })).toBe("FORBIDDEN");
  });

  it("approves with integer cents and returns the deal", async () => {
    responses = [
      {
        data: {
          suggestion: { id: SUGGESTION, status: "approved", final_amount_cents: 250_000_000 },
          deal: dealRow,
          edited: false,
          replayed: false,
        },
      },
    ];
    const result = await approveAiSuggestionAction(approveInput);
    expect(result).toMatchObject({
      success: true,
      data: { edited: false, replayed: false, finalAmountCents: 250_000_000, deal: { id: DEAL, rowVersion: 4 } },
    });
    expect(calls[0]).toEqual({
      name: "approve_ai_suggestion",
      method: "rpc",
      args: [{ p_org: ORG, p_suggestion: SUGGESTION, p_expected_deal_version: 3, p_amount_cents: 250_000_000 }],
    });
    expect(mockRevalidatePath).toHaveBeenCalled();
  });

  it("dismisses", async () => {
    responses = [{ data: { suggestion: { id: SUGGESTION, status: "dismissed" }, replayed: true } }];
    expect(await dismissAiSuggestionAction(dismissInput)).toEqual({ success: true, data: { replayed: true } });
    expect(mockRevalidatePath).toHaveBeenCalled();
  });

  it("fails closed on an unexpected RPC shape", async () => {
    responses = [{ data: {} }, { data: {} }];
    expect(await approveAiSuggestionAction(approveInput)).toMatchObject({ code: "OPERATION_FAILED" });
    expect(await dismissAiSuggestionAction(dismissInput)).toMatchObject({ code: "OPERATION_FAILED" });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });
});

describe("readers", () => {
  it("maps a page, names deciders in one query and counts dropped rows", async () => {
    const decided = suggestionRow({
      status: "approved",
      final_amount_cents: 100,
      decided_by: USER_ID,
      decided_at: TS,
    });
    responses = [
      { data: [decided, decided, { id: "broken" }] },
      { data: [{ user_id: USER_ID, display_name: "Avery Kestrel" }] },
    ];
    const page = await listReviewSuggestions({ organizationId: ORG, status: "resolved" });
    expect(page.items).toHaveLength(2);
    expect(page.droppedRowCount).toBe(1);
    expect(page.nextCursor).toBeNull();
    expect(page.items[0]).toMatchObject({
      decidedByName: "Avery Kestrel",
      communication: { id: COMM, occurredAt: TS },
      deal: { fundName: "Redwood Crest Capital III", institutionId: LP },
    });
    expect(calls.filter((c) => c.name === "organization_members" && c.method === "in")).toEqual([
      { name: "organization_members", method: "in", args: ["user_id", [USER_ID]] },
    ]);
    expect(calls).toContainEqual({
      name: "ai_suggestions",
      method: "in",
      args: ["status", ["approved", "dismissed", "superseded"]],
    });
  });

  it("pages by keyset", async () => {
    responses = [{ data: Array.from({ length: REVIEW_PAGE_SIZE + 1 }, () => suggestionRow()) }];
    const page = await listReviewSuggestions({ organizationId: ORG, status: "pending" });
    expect(page.items).toHaveLength(REVIEW_PAGE_SIZE);
    expect(page.nextCursor).toEqual({ createdAt: TS, id: SUGGESTION });
    const cursor = page.nextCursor;
    if (!cursor) throw new Error("expected a cursor");
    expect(parseReviewCursor(formatReviewCursor(cursor).replace("+", " "))).toEqual(cursor);
    expect(parseReviewCursor("junk")).toBeNull();

    responses = [{ data: [] }];
    await listReviewSuggestions({ organizationId: ORG, status: "pending", cursor });
    expect(calls.some((c) => c.method === "or" && String(c.args[0]).includes(SUGGESTION))).toBe(true);
  });

  it("throws instead of returning a false empty state", async () => {
    responses = [{ error: { message: "secret" } }, { error: { message: "secret" } }, { error: { message: "secret" } }];
    await expect(listReviewSuggestions({ organizationId: ORG, status: "pending" })).rejects.toThrow(
      "Unable to load suggestions.",
    );
    await expect(listSuggestionsForCommunication(ORG, COMM)).rejects.toThrow("Unable to load suggestions.");
    await expect(listAnalyzableDeals(ORG, COMM)).rejects.toThrow("Unable to load the deals");
    await expect(listSuggestionsForCommunication("bad", COMM)).rejects.toThrow();
  });

  it("lists one communication's suggestions", async () => {
    responses = [{ data: [suggestionRow()] }];
    const list = await listSuggestionsForCommunication(ORG, COMM);
    expect(list).toMatchObject({ droppedRowCount: 0, truncated: false, items: [{ decidedByName: null }] });
  });

  it("counts pending rows and answers null, not 0, on failure", async () => {
    responses = [{ count: 3 }, { count: 0 }, { error: { message: "x" } }, {}];
    expect(await countPendingSuggestions(ORG)).toBe(3);
    expect(await countPendingSuggestions(ORG)).toBe(0);
    expect(await countPendingSuggestions(ORG)).toBeNull();
    expect(await countPendingSuggestions(ORG)).toBeNull();
    expect(await countPendingSuggestions("bad")).toBeNull();
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await countPendingSuggestions(ORG)).toBeNull();
  });

  it("lists analyzable deals of the matched institutions", async () => {
    responses = [
      { data: { id: COMM, communication_participants: [{ lp_institution_id: LP }, { lp_institution_id: LP }, { lp_institution_id: null }] } },
      {
        data: [
          {
            id: DEAL,
            stage: "engaged",
            open_amount_cents: null,
            funds: { name: "Redwood Crest Capital III", currency: "USD", status: "raising" },
            lp_institutions: { name: "Solstice Municipal Pension", archived_at: null },
          },
          {},
        ],
      },
    ];
    expect(await listAnalyzableDeals(ORG, COMM)).toEqual({
      droppedRowCount: 1,
      truncated: false,
      deals: [
        {
          id: DEAL,
          fundName: "Redwood Crest Capital III",
          institutionName: "Solstice Municipal Pension",
          stage: "engaged",
          openAmountCents: null,
          currency: "USD",
        },
      ],
    });
    expect(calls).toContainEqual({ name: "deals", method: "in", args: ["lp_institution_id", [LP]] });
  });

  it("offers no deals for a hidden or unmatched communication", async () => {
    responses = [{ data: null }, { data: { communication_participants: [] } }];
    expect((await listAnalyzableDeals(ORG, COMM)).deals).toEqual([]);
    expect((await listAnalyzableDeals(ORG, COMM)).deals).toEqual([]);
    expect(calls.some((c) => c.name === "deals")).toBe(false);
  });
});

describe("deriveReviewCapabilities", () => {
  it.each(["owner", "admin", "deal_lead"] as const)("%s can view; sandbox is read-only", (role) => {
    expect(deriveReviewCapabilities({ role, isSandbox: false })).toEqual({
      canView: true,
      canDecide: true,
      canAnalyze: true,
      isReadOnlySandbox: false,
    });
    expect(deriveReviewCapabilities({ role, isSandbox: true })).toEqual({
      canView: true,
      canDecide: false,
      canAnalyze: false,
      isReadOnlySandbox: true,
    });
  });

  it.each(["external_lp", null] as const)("%s gets nothing", (role) => {
    expect(deriveReviewCapabilities({ role, isSandbox: false })).toEqual({
      canView: false,
      canDecide: false,
      canAnalyze: false,
      isReadOnlySandbox: false,
    });
  });
});

describe("source hygiene", () => {
  it("uses no service role, admin client or any", () => {
    for (const file of [
      "src/actions/ai-suggestions.ts",
      "src/lib/services/ai-suggestions.ts",
      "src/lib/schemas/ai-suggestions.ts",
    ]) {
      const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      expect(source, file).not.toMatch(/service_role|SERVICE_ROLE|supabase\/admin|createAdmin|\bany\b[;,)\]>]|: any\b|as any\b/);
    }
  });
});
