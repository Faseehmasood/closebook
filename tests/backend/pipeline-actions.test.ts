import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreateServerSupabaseClient, mockGetUser, mockRevalidatePath } = vi.hoisted(() => ({
  mockCreateServerSupabaseClient: vi.fn(),
  mockGetUser: vi.fn(),
  mockRevalidatePath: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: mockCreateServerSupabaseClient,
}));

import {
  createDealAction,
  moveDealStageAction,
  recordDealCloseAction,
  releaseDealOpenAmountAction,
  voidDealCommitmentAction,
} from "@/actions/pipeline";
import { PIPELINE_ERROR_MESSAGES, mapPipelineDatabaseError } from "@/lib/services/pipeline-mutations";
import {
  getDealDetail,
  getFundPipelineSummary,
  listFundCommitments,
  listFundDeals,
} from "@/lib/services/pipeline";
import type { PipelineErrorCode } from "@/lib/schemas/pipeline";

const USER_ID = "11111111-1111-4111-8111-111111111103";
const ORG = "22222222-2222-4222-8222-222222222204";
const DEAL = "55555555-5555-4555-8555-000000000001";
const FUND = "66666666-6666-4666-8666-000000000001";
const LP = "77777777-7777-4777-8777-000000000001";
const COMMITMENT = "88888888-8888-4888-8888-000000000001";
const REQ = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";

interface FakeResponse {
  data?: unknown;
  error?: { code?: string; message?: string; details?: string } | null;
}
interface Call {
  kind: "from" | "rpc";
  table: string;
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
  for (const method of ["select", "eq", "order", "limit"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ kind: "from", table, method, args });
      return builder;
    };
  }
  builder["maybeSingle"] = () => Promise.resolve(nextResponse());
  builder["then"] = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve().then(nextResponse).then(resolve, reject);
  return builder;
}

function fakeRpc(name: string, args: unknown): Promise<Required<FakeResponse>> {
  calls.push({ kind: "rpc", table: name, method: "rpc", args: [args] });
  return Promise.resolve(nextResponse());
}

const argsOf = (method: string): unknown[][] =>
  calls.filter((c) => c.method === method).map((c) => c.args);
const rpcCalls = (): Call[] => calls.filter((c) => c.kind === "rpc");

const dealJson = {
  id: DEAL,
  organization_id: ORG,
  fund_id: FUND,
  lp_institution_id: LP,
  stage: "hard_circle",
  open_amount_cents: 500_000_000,
  row_version: 4,
  created_at: "2026-12-09T14:41:29.083+00:00",
  updated_at: "2026-12-09T14:41:29.181+00:00",
};
const commitmentJson = {
  id: COMMITMENT,
  organization_id: ORG,
  deal_id: DEAL,
  fund_id: FUND,
  amount_cents: 1_500_000_000,
  close_number: 1,
  closed_on: "2026-12-09",
  voided_at: null,
  void_reason: null,
  created_at: "2026-12-09T14:41:29.181+00:00",
};
const rpcOk = (commitment: unknown = null, replayed = false): FakeResponse => ({
  data: { deal: dealJson, commitment, replayed },
});

const closeInput = {
  organizationId: ORG,
  dealId: DEAL,
  expectedRowVersion: 3,
  amount: "15,000,000",
  closeNumber: 1,
  closedOn: "2026-12-09",
  clientRequestId: REQ,
};

describe("Cycle 4 pipeline actions and services", () => {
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
    });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("invalid payloads fail Zod before any client is created or any RPC runs", async () => {
    const results = await Promise.all([
      createDealAction({ organizationId: "x", fundId: FUND, lpInstitutionId: LP }),
      moveDealStageAction({ organizationId: ORG, dealId: DEAL, expectedRowVersion: 1, toStage: "soft_circle" }),
      moveDealStageAction({ organizationId: ORG, dealId: DEAL, expectedRowVersion: 1, toStage: "closed" as "engaged" }),
      recordDealCloseAction({ ...closeInput, amount: "-0" }),
      recordDealCloseAction({ ...closeInput, closedOn: "2026-02-30" }),
      recordDealCloseAction({ ...closeInput, clientRequestId: "nope" }),
      voidDealCommitmentAction({ organizationId: ORG, commitmentId: COMMITMENT, reason: "no" }),
      releaseDealOpenAmountAction({ organizationId: ORG, dealId: DEAL, expectedRowVersion: 0 }),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    }
    expect(results[1]).toMatchObject({ fieldErrors: { openAmount: [expect.any(String)] } });
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("reports unconfigured environment and missing session without calling the database", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect(await createDealAction({ organizationId: ORG, fundId: FUND, lpInstitutionId: LP })).toMatchObject({
      code: "UNAUTHENTICATED",
    });
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    expect(await createDealAction({ organizationId: ORG, fundId: FUND, lpInstitutionId: LP })).toMatchObject({
      code: "ENV_UNCONFIGURED",
    });
    expect(calls).toHaveLength(0);
  });

  it("each action calls exactly one RPC with the documented arguments and returns a validated DTO", async () => {
    responses = [rpcOk(), rpcOk(), rpcOk(commitmentJson), rpcOk(commitmentJson), rpcOk()];

    const created = await createDealAction({ organizationId: ORG, fundId: FUND, lpInstitutionId: LP });
    expect(created).toMatchObject({ success: true, data: { replayed: false, commitment: null, deal: { stage: "hard_circle", openAmountCents: 500_000_000 } } });

    await moveDealStageAction({ organizationId: ORG, dealId: DEAL, expectedRowVersion: 2, toStage: "hard_circle", openAmount: "20,000,000" });
    const closed = await recordDealCloseAction(closeInput);
    expect(closed).toMatchObject({ success: true, data: { commitment: { amountCents: 1_500_000_000, closeNumber: 1 } } });
    await voidDealCommitmentAction({ organizationId: ORG, commitmentId: COMMITMENT, reason: "  Wire reversed  " });
    await releaseDealOpenAmountAction({ organizationId: ORG, dealId: DEAL, expectedRowVersion: 5 });

    expect(rpcCalls().map((c) => [c.table, c.args[0]])).toEqual([
      ["create_deal", { p_org: ORG, p_fund: FUND, p_lp: LP }],
      [
        "move_deal_stage",
        { p_org: ORG, p_deal: DEAL, p_expected_version: 2, p_to_stage: "hard_circle", p_open_amount_cents: 2_000_000_000 },
      ],
      [
        "record_deal_close",
        {
          p_org: ORG,
          p_deal: DEAL,
          p_expected_version: 3,
          p_amount_cents: 1_500_000_000,
          p_close_number: 1,
          p_closed_on: "2026-12-09",
          p_client_request_id: REQ,
        },
      ],
      ["void_deal_commitment", { p_org: ORG, p_commitment: COMMITMENT, p_reason: "Wire reversed" }],
      ["release_deal_open_amount", { p_org: ORG, p_deal: DEAL, p_expected_version: 5 }],
    ]);
    expect(mockRevalidatePath).toHaveBeenCalledWith("/app/[orgSlug]/pipeline", "layout");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/app/[orgSlug]/funds", "layout");
  });

  it("a non-soft/hard move sends a NULL amount; a replayed close is passed through", async () => {
    responses = [rpcOk(), rpcOk(commitmentJson, true)];
    await moveDealStageAction({ organizationId: ORG, dealId: DEAL, expectedRowVersion: 1, toStage: "declined" });
    expect(rpcCalls()[0]?.args[0]).toMatchObject({ p_to_stage: "declined", p_open_amount_cents: null });

    expect(await recordDealCloseAction(closeInput)).toMatchObject({ success: true, data: { replayed: true } });
  });

  it("a replayed close of a since-voided commitment exposes replayed=true and voidedAt (never looks closed)", async () => {
    const voided = { ...commitmentJson, voided_at: "2026-12-10T09:00:00.000+00:00", void_reason: "Entered in error" };
    responses = [rpcOk(voided, true)];
    const result = await recordDealCloseAction(closeInput);
    expect(result).toMatchObject({
      success: true,
      data: { replayed: true, commitment: { id: COMMITMENT, voidedAt: "2026-12-10T09:00:00.000Z", voidReason: "Entered in error" } },
    });
    // The Zod row schema rejects a malformed voided_at instead of passing it through.
    responses = [rpcOk({ ...commitmentJson, voided_at: "yesterday" }, true)];
    expect(await recordDealCloseAction(closeInput)).toMatchObject({ success: false, code: "OPERATION_FAILED" });
  });

  it("a deal lead's reopen of a closed deal (database FORBIDDEN) maps to FORBIDDEN with the fixed message", async () => {
    responses = [{ error: { code: "42501", message: "FORBIDDEN: Only an owner or admin may reopen a closed deal" } }];
    const result = await moveDealStageAction({
      organizationId: ORG,
      dealId: DEAL,
      expectedRowVersion: 3,
      toStage: "hard_circle",
      openAmount: "5,000,000",
    });
    expect(result).toEqual({ success: false, code: "FORBIDDEN", error: PIPELINE_ERROR_MESSAGES.FORBIDDEN });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("maps database errors by SQLSTATE plus message prefix, and a prefix is trusted only with its own SQLSTATE", () => {
    const cases: [string, string, PipelineErrorCode][] = [
      ["42501", "FORBIDDEN: nope", "FORBIDDEN"],
      ["42501", "SANDBOX_LOCKED: x", "SANDBOX_LOCKED"],
      ["42501", "ARCHIVED_RECORD: x", "ARCHIVED_RECORD"],
      ["42501", "IMMUTABLE_ROW: x", "FORBIDDEN"],
      ["P0002", "NOT_FOUND: x", "NOT_FOUND"],
      ["22023", "VALIDATION_ERROR: x", "VALIDATION_ERROR"],
      ["P0001", "STALE_WRITE: x", "STALE_WRITE"],
      ["P0001", "DUPLICATE_DEAL: x", "DUPLICATE_DEAL"],
      ["P0001", "INVALID_TRANSITION: x", "INVALID_TRANSITION"],
      ["P0001", "AMOUNT_REQUIRED: x", "AMOUNT_REQUIRED"],
      ["P0001", "AMOUNT_EXCEEDS_OPEN: x", "AMOUNT_EXCEEDS_OPEN"],
      ["P0001", "HARD_CAP_EXCEEDED: x", "HARD_CAP_EXCEEDED"],
      ["P0001", "ALREADY_RECORDED: x", "ALREADY_RECORDED"],
      ["P0001", "ALREADY_VOIDED: x", "ALREADY_VOIDED"],
      ["P0001", "IDEMPOTENCY_CONFLICT: x", "IDEMPOTENCY_CONFLICT"],
      ["P0001", "FUND_NOT_RAISING: x", "FUND_NOT_RAISING"],
      // Wrong SQLSTATE for the prefix: never trusted.
      ["XX000", "STALE_WRITE: x", "OPERATION_FAILED"],
      ["P0001", "FORBIDDEN: x", "OPERATION_FAILED"],
      ["42501", "HARD_CAP_EXCEEDED: x", "FORBIDDEN"],
      // Prefix only: text elsewhere in the message cannot change the code.
      ["P0001", "row violates STALE_WRITE: here", "OPERATION_FAILED"],
      ["23505", 'duplicate key value violates unique constraint "deals_org_fund_lp_unique"', "DUPLICATE_DEAL"],
      ["23505", 'duplicate key value violates unique constraint "uq_deal_commitments_live_close"', "ALREADY_RECORDED"],
      ["23505", 'duplicate key value violates unique constraint "uq_deal_commitments_request"', "ALREADY_RECORDED"],
      ["23505", 'duplicate key value violates unique constraint "something_else"', "OPERATION_FAILED"],
      ["23503", "violates foreign key", "NOT_FOUND"],
      ["23514", "violates check constraint", "VALIDATION_ERROR"],
      ["22003", "out of range", "VALIDATION_ERROR"],
      ["22P02", "invalid input syntax", "VALIDATION_ERROR"],
      ["40P01", "deadlock detected", "OPERATION_FAILED"],
      ["PGRST202", "function not found", "OPERATION_FAILED"],
    ];
    for (const [code, message, expected] of cases) {
      expect(mapPipelineDatabaseError({ code, message }), `${code} ${message}`).toBe(expected);
    }
    expect(mapPipelineDatabaseError({})).toBe("OPERATION_FAILED");
    // Every code has a fixed message.
    for (const code of Object.keys(PIPELINE_ERROR_MESSAGES) as PipelineErrorCode[]) {
      expect(PIPELINE_ERROR_MESSAGES[code].length).toBeGreaterThan(5);
    }
  });

  it("error results carry fixed messages: never raw database text, amounts, names or ids", async () => {
    const leaky = [
      { code: "P0001", message: "HARD_CAP_EXCEEDED: cap 50000000 exceeded by Beacon Endowment amount 3000000" },
      { code: "23505", message: 'duplicate key value violates unique constraint "uq_deal_commitments_live_close"', details: `Key (deal_id)=(${DEAL}) already exists.` },
      { code: "XX000", message: "boom Beacon Endowment 12345678" },
    ];
    responses = leaky.map((error) => ({ error }));
    const results = [
      await recordDealCloseAction(closeInput),
      await recordDealCloseAction(closeInput),
      await createDealAction({ organizationId: ORG, fundId: FUND, lpInstitutionId: LP }),
    ];
    expect(results.map((r) => (r.success ? null : r.code))).toEqual([
      "HARD_CAP_EXCEEDED",
      "ALREADY_RECORDED",
      "OPERATION_FAILED",
    ]);
    expect(JSON.stringify(results)).not.toMatch(/Beacon|5000|3000000|12345678|duplicate key|uq_|boom|[0-9a-f]{8}-[0-9a-f]{4}/);
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("an RPC payload that fails validation is OPERATION_FAILED and revalidates nothing", async () => {
    responses = [{ data: { deal: { ...dealJson, stage: "won" }, commitment: null, replayed: false } }, { data: null }];
    expect(await createDealAction({ organizationId: ORG, fundId: FUND, lpInstitutionId: LP })).toMatchObject({
      success: false,
      code: "OPERATION_FAILED",
    });
    expect(await releaseDealOpenAmountAction({ organizationId: ORG, dealId: DEAL, expectedRowVersion: 1 })).toMatchObject({
      success: false,
      code: "OPERATION_FAILED",
    });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("actions and services never touch a service-role client or admin helper", () => {
    const root = process.cwd();
    for (const file of [
      "src/actions/pipeline.ts",
      "src/lib/services/pipeline.ts",
      "src/lib/services/pipeline-mutations.ts",
      "src/lib/schemas/pipeline.ts",
    ]) {
      const raw = fs.readFileSync(path.join(root, file), "utf8");
      // Comments may mention the rule itself; only executable code is checked.
      const source = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(source, file).not.toMatch(/service_role|SERVICE_ROLE|supabase\/admin|createAdmin|GEMINI/i);
      // Zero `any` at module boundaries.
      expect(source, file).not.toMatch(/:\s*any\b|<any>|as any\b/);
    }
    expect(fs.readFileSync(path.join(root, "src/actions/pipeline.ts"), "utf8")).toMatch(/^"use server";/);
  });

  describe("read services", () => {
    it("summary goes through the RPC with both ids, returns null when invisible, and throws generic errors", async () => {
      const summary = {
        currency: "USD",
        target_size_cents: 10_000,
        hard_cap_cents: 20_000,
        soft_total_cents: 0,
        hard_total_cents: 500,
        closed_total_cents: 1500,
        closes: [{ close_number: 1, total_cents: 1500, commitment_count: 1 }],
        deal_counts: { prospect: 0, engaged: 0, soft_circle: 0, hard_circle: 1, closed: 0, declined: 0 },
      };
      responses = [{ data: summary }];
      expect(await getFundPipelineSummary(ORG, FUND)).toMatchObject({ closedTotalCents: 1500, hardCapCents: 20_000 });
      expect(rpcCalls()[0]).toMatchObject({ table: "fund_pipeline_summary", args: [{ p_org: ORG, p_fund: FUND }] });

      responses = [{ data: null }];
      expect(await getFundPipelineSummary(ORG, FUND)).toBeNull();

      responses = [{ error: { code: "XX000", message: "secret 5000000" } }];
      await expect(getFundPipelineSummary(ORG, FUND)).rejects.toThrow(/^Unable to load the fund pipeline summary\.$/);
      responses = [{ data: { ...summary, closed_total_cents: Number.MAX_SAFE_INTEGER + 2 } }];
      await expect(getFundPipelineSummary(ORG, FUND)).rejects.toThrow(/^Unable to load the fund pipeline summary\.$/);

      calls = [];
      expect(await getFundPipelineSummary("nope", FUND)).toBeNull();
      expect(await getFundPipelineSummary(ORG, "nope")).toBeNull();
      expect(calls).toHaveLength(0);
    });

    it("deal list is one bounded, org-scoped query with the institution embedded (no per-row lookups)", async () => {
      responses = [{ data: [{ ...dealJson, lp_institutions: { name: "Beacon Endowment" } }, { ...dealJson, lp_institutions: null }, { ...dealJson, stage: "bogus", lp_institutions: { name: "x" } }] }];
      const result = await listFundDeals(ORG, FUND);
      expect(result.deals).toHaveLength(1);
      expect(result.deals[0]).toMatchObject({ lpInstitutionName: "Beacon Endowment", stage: "hard_circle" });
      expect(result).toMatchObject({ truncated: false, droppedRowCount: 2 });
      expect(calls.filter((c) => c.kind === "from")).toHaveLength(6); // select, 2x eq, 2x order, limit on ONE builder
      expect(argsOf("eq")).toEqual([["organization_id", ORG], ["fund_id", FUND]]);
      expect(String(argsOf("select")[0]?.[0])).toContain("lp_institutions!deals_lp_institution_fk(name)");
      expect(argsOf("limit")).toEqual([[501]]);

      responses = [{ error: { code: "XX000", message: "secret" } }];
      await expect(listFundDeals(ORG, FUND)).rejects.toThrow(/^Unable to load the pipeline\.$/);

      calls = [];
      expect(await listFundDeals("nope", FUND)).toEqual({ deals: [], truncated: false, droppedRowCount: 0 });
      expect(calls).toHaveLength(0);
    });

    it("commitments list is scoped by org and fund and ordered by close number", async () => {
      responses = [{ data: [commitmentJson, { ...commitmentJson, amount_cents: 0 }] }];
      const result = await listFundCommitments(ORG, FUND);
      expect(result.commitments).toHaveLength(1);
      expect(result.droppedRowCount).toBe(1);
      expect(argsOf("eq")).toEqual([["organization_id", ORG], ["fund_id", FUND]]);
      expect(argsOf("order")[0]?.[0]).toBe("close_number");
      expect(argsOf("limit")).toEqual([[1001]]);
    });

    it("detail uses exactly two queries (deal with embedded closes, then events), bounded, and null only for no row", async () => {
      const event = {
        id: COMMITMENT,
        organization_id: ORG,
        deal_id: DEAL,
        event_type: "close_recorded",
        from_stage: "hard_circle",
        to_stage: "hard_circle",
        from_open_cents: 2_000_000_000,
        to_open_cents: 500_000_000,
        commitment_id: COMMITMENT,
        actor_user_id: USER_ID,
        created_at: "2026-12-09T14:41:29.181+00:00",
      };
      responses = [
        { data: { ...dealJson, lp_institutions: { name: "Beacon Endowment" }, deal_commitments: [commitmentJson] } },
        { data: [event] },
      ];
      const detail = await getDealDetail(ORG, DEAL);
      expect(detail).toMatchObject({
        commitmentsTruncated: false,
        eventsTruncated: false,
        ledgerComplete: true,
        droppedRowCount: 0,
      });
      expect(detail?.commitments).toHaveLength(1);
      expect(detail?.events[0]).toMatchObject({ eventType: "close_recorded", toOpenCents: 500_000_000 });
      expect(calls.filter((c) => c.method === "select")).toHaveLength(2);
      expect(String(argsOf("select")[0]?.[0])).toContain("deal_commitments!deal_commitments_deal_fk(");
      expect(argsOf("limit")).toEqual([[201, { referencedTable: "deal_commitments" }], [201]]);
      expect(argsOf("eq")).toEqual([["organization_id", ORG], ["id", DEAL], ["organization_id", ORG], ["deal_id", DEAL]]);

      responses = [{ data: null }];
      expect(await getDealDetail(ORG, DEAL)).toBeNull();
      expect(await getDealDetail(ORG, "nope")).toBeNull();

      responses = [{ data: { ...dealJson, stage: "bogus", lp_institutions: { name: "x" }, deal_commitments: [] } }];
      await expect(getDealDetail(ORG, DEAL)).rejects.toThrow(/^Unable to load this deal\.$/);
    });

    it("detail separates ledger truncation from history truncation and flags an incomplete ledger", async () => {
      const event = {
        id: COMMITMENT, organization_id: ORG, deal_id: DEAL, event_type: "close_recorded",
        from_stage: "hard_circle", to_stage: "hard_circle", from_open_cents: 2_000_000_000,
        to_open_cents: 500_000_000, commitment_id: COMMITMENT, actor_user_id: USER_ID,
        created_at: "2026-12-09T14:41:29.181+00:00",
      };
      // 201 ledger rows (one past the bound), a short history.
      responses = [
        { data: { ...dealJson, lp_institutions: { name: "Beacon Endowment" }, deal_commitments: Array.from({ length: 201 }, () => commitmentJson) } },
        { data: [event] },
      ];
      const truncated = await getDealDetail(ORG, DEAL);
      expect(truncated).toMatchObject({ commitmentsTruncated: true, eventsTruncated: false, ledgerComplete: false });
      expect(truncated?.commitments).toHaveLength(200);

      // A ledger row failing validation also makes the ledger incomplete.
      responses = [
        { data: { ...dealJson, lp_institutions: { name: "Beacon Endowment" }, deal_commitments: [commitmentJson, { ...commitmentJson, amount_cents: 0 }] } },
        { data: Array.from({ length: 201 }, () => event) },
      ];
      const dropped = await getDealDetail(ORG, DEAL);
      expect(dropped).toMatchObject({ commitmentsTruncated: false, eventsTruncated: true, ledgerComplete: false, droppedRowCount: 1 });
    });
  });
});
