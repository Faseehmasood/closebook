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
  getPipelineFund,
  listLpDeals,
  listPipelineFunds,
  listPipelineLpOptions,
} from "@/lib/services/pipeline";

const USER_ID = "11111111-1111-4111-8111-111111111103";
const ORG = "22222222-2222-4222-8222-222222222204";
const DEAL = "55555555-5555-4555-8555-000000000001";
const FUND = "66666666-6666-4666-8666-000000000001";
const LP = "77777777-7777-4777-8777-000000000001";
const COMMITMENT = "88888888-8888-4888-8888-000000000001";

interface Call { table: string; method: string; args: unknown[] }
let calls: Call[] = [];
let responses: { data?: unknown; error?: { message: string } | null }[] = [];

function fakeFrom(table: string): unknown {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "is", "order", "limit", "maybeSingle"]) {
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

const dealJson = {
  id: DEAL, organization_id: ORG, fund_id: FUND, lp_institution_id: LP, stage: "closed",
  open_amount_cents: null, row_version: 4,
  created_at: "2026-12-09T14:41:29.083+00:00", updated_at: "2026-12-09T14:41:29.181+00:00",
};
const commitmentJson = {
  id: COMMITMENT, organization_id: ORG, deal_id: DEAL, fund_id: FUND, amount_cents: 1_500_000_000,
  close_number: 1, closed_on: "2026-12-09", voided_at: null, void_reason: null,
  created_at: "2026-12-09T14:41:29.181+00:00",
};

describe("Cycle 4 Phase 2 readers", () => {
  beforeEach(() => {
    calls = [];
    responses = [];
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_redwood_crest_public_key_001";
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
    mockCreateServerSupabaseClient.mockResolvedValue({ auth: { getUser: mockGetUser }, from: fakeFrom });
  });

  it("listLpDeals is ONE bounded query with embedded fund and commitments, mapped and validated", async () => {
    responses = [{
      data: [
        { ...dealJson, funds: { name: "Redwood Crest Fund II", currency: "EUR" }, deal_commitments: [commitmentJson, { ...commitmentJson, amount_cents: 0 }] },
        { ...dealJson, funds: null, deal_commitments: [] },
        { ...dealJson, stage: "bogus", funds: { name: "x", currency: "USD" }, deal_commitments: [] },
      ],
    }];
    const result = await listLpDeals(ORG, LP);
    expect(result.deals).toHaveLength(1);
    expect(result.truncated).toBe(false);
    expect(result.droppedRowCount).toBe(2);
    expect(result.deals[0]).toMatchObject({ fundName: "Redwood Crest Fund II", fundCurrency: "EUR", stage: "closed" });
    expect(result.deals[0]?.commitments).toHaveLength(1);
    // One ledger row failed validation: the visible sum is partial.
    expect(result.deals[0]?.ledgerComplete).toBe(false);
    expect(calls.filter((c) => c.method === "select")).toHaveLength(1);
    expect(new Set(calls.map((c) => c.table))).toEqual(new Set(["deals"]));
    expect(argsOf("eq")).toEqual([["organization_id", ORG], ["lp_institution_id", LP]]);
    const select = String(argsOf("select")[0]?.[0]);
    expect(select).toContain("funds!deals_fund_fk(name, currency)");
    expect(select).toContain("deal_commitments!deal_commitments_deal_fk(");
    // Both bounds are fetched one row past the limit so truncation is detected.
    expect(argsOf("limit")).toEqual([[201], [201, { referencedTable: "deal_commitments" }]]);
  });

  it("listLpDeals detects truncation of the deal list and of each deal's ledger", async () => {
    const fundJson = { name: "Redwood Crest Fund II", currency: "USD" };
    const full = { ...dealJson, funds: fundJson, deal_commitments: [commitmentJson] };
    const longLedger = {
      ...dealJson,
      funds: fundJson,
      deal_commitments: Array.from({ length: 201 }, () => commitmentJson),
    };
    responses = [{ data: [longLedger, ...Array.from({ length: 200 }, () => full)] }];
    const result = await listLpDeals(ORG, LP);
    expect(result.truncated).toBe(true);
    expect(result.deals).toHaveLength(200);
    expect(result.droppedRowCount).toBe(0);
    expect(result.deals[0]?.ledgerComplete).toBe(false);
    expect(result.deals[0]?.commitments).toHaveLength(200);
    expect(result.deals[1]?.ledgerComplete).toBe(true);

    responses = [{ data: [full] }];
    expect(await listLpDeals(ORG, LP)).toMatchObject({ truncated: false, droppedRowCount: 0 });
  });

  it("listLpDeals returns no deals for invalid ids without a query and throws a generic error on failure", async () => {
    const empty = { deals: [], truncated: false, droppedRowCount: 0 };
    expect(await listLpDeals("nope", LP)).toEqual(empty);
    expect(await listLpDeals(ORG, "nope")).toEqual(empty);
    expect(calls).toHaveLength(0);
    responses = [{ error: { message: "secret detail" } }];
    await expect(listLpDeals(ORG, LP)).rejects.toThrow(/^Unable to load this institution's deals\.$/);
  });

  it("listLpDeals returns no deals when RLS yields no rows", async () => {
    responses = [{ data: [] }];
    expect(await listLpDeals(ORG, LP)).toEqual({ deals: [], truncated: false, droppedRowCount: 0 });
  });

  it("getPipelineFund reads ONE fund by organization and id (no picker cap), RLS-scoped", async () => {
    responses = [{ data: { id: FUND, name: "Kestrel Fund CCI", currency: "EUR", status: "raising", target_size_cents: 1000, hard_cap_cents: 2000 } }];
    expect(await getPipelineFund(ORG, FUND)).toEqual({
      id: FUND, name: "Kestrel Fund CCI", currency: "EUR", status: "raising", targetSizeCents: 1000, hardCapCents: 2000,
    });
    expect(argsOf("eq")).toEqual([["organization_id", ORG], ["id", FUND]]);
    expect(argsOf("limit")).toEqual([]);
    expect(argsOf("order")).toEqual([]);
    expect(calls.filter((c) => c.method === "maybeSingle")).toHaveLength(1);
    expect(String(argsOf("select")[0]?.[0])).not.toContain("*");
    expect(new Set(calls.map((c) => c.table))).toEqual(new Set(["funds"]));
  });

  it("getPipelineFund returns null for no visible row or bad ids, and throws generically otherwise", async () => {
    responses = [{ data: null }];
    expect(await getPipelineFund(ORG, FUND)).toBeNull();
    calls = [];
    expect(await getPipelineFund("nope", FUND)).toBeNull();
    expect(await getPipelineFund(ORG, "nope")).toBeNull();
    expect(calls).toHaveLength(0);
    responses = [{ error: { message: "secret detail" } }];
    await expect(getPipelineFund(ORG, FUND)).rejects.toThrow(/^Unable to load the fund\.$/);
    responses = [{ data: { id: FUND, name: "x", currency: "JPY", status: "raising", target_size_cents: 1, hard_cap_cents: null } }];
    await expect(getPipelineFund(ORG, FUND)).rejects.toThrow(/^Unable to load the fund\.$/);
  });

  it("listPipelineFunds maps picker rows with explicit columns and a bound", async () => {
    responses = [{ data: [
      { id: FUND, name: "Redwood Crest Fund II", currency: "USD", status: "raising", target_size_cents: 1000, hard_cap_cents: null },
      { id: FUND, name: "bad", currency: "JPY", status: "raising", target_size_cents: 1000, hard_cap_cents: null },
    ] }];
    expect(await listPipelineFunds(ORG)).toEqual([
      { id: FUND, name: "Redwood Crest Fund II", currency: "USD", status: "raising", targetSizeCents: 1000, hardCapCents: null },
    ]);
    expect(String(argsOf("select")[0]?.[0])).not.toContain("*");
    expect(argsOf("limit")).toEqual([[200]]);
    responses = [{ error: { message: "x" } }];
    await expect(listPipelineFunds(ORG)).rejects.toThrow(/^Unable to load funds\.$/);
    expect(await listPipelineFunds("nope")).toEqual([]);
  });

  it("listPipelineLpOptions only reads non-archived institutions, bounded", async () => {
    responses = [{ data: [{ id: LP, name: "Solstice Municipal Pension" }, { id: "bad", name: "x" }] }];
    expect(await listPipelineLpOptions(ORG)).toEqual([{ id: LP, name: "Solstice Municipal Pension" }]);
    expect(argsOf("is")).toEqual([["archived_at", null]]);
    expect(argsOf("limit")).toEqual([[200]]);
    responses = [{ error: { message: "x" } }];
    await expect(listPipelineLpOptions(ORG)).rejects.toThrow(/^Unable to load institutions\.$/);
  });
});
