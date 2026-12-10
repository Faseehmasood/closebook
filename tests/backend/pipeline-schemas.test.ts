import { describe, expect, it } from "vitest";
import { parseMajorUnitsToCents } from "@/lib/schemas/crm";
import {
  createDealSchema,
  dealEventTypeSchema,
  dealMoveTargetStageSchema,
  dealStageSchema,
  derivePipelineCapabilities,
  isStrictIsoDate,
  mapDealRow,
  mapFundPipelineSummary,
  mapPipelineRpcResult,
  moveDealStageSchema,
  recordDealCloseSchema,
  releaseDealOpenAmountSchema,
  voidDealCommitmentSchema,
} from "@/lib/schemas/pipeline";

const ORG = "22222222-2222-4222-8222-222222222204";
const DEAL = "55555555-5555-4555-8555-000000000001";
const FUND = "66666666-6666-4666-8666-000000000001";
const LP = "77777777-7777-4777-8777-000000000001";
const REQ = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";

const closeInput = {
  organizationId: ORG,
  dealId: DEAL,
  expectedRowVersion: 3,
  amount: "15,000,000",
  closeNumber: 1,
  closedOn: "2026-12-09",
  clientRequestId: REQ,
};

function issuePaths(result: { success: boolean; error?: { issues: { path: (string | number)[] }[] } }): string[] {
  return result.success ? [] : (result.error?.issues.map((i) => i.path.join(".")) ?? []);
}

describe("Cycle 4 pipeline schemas", () => {
  it("stage enums keep the database declaration order and exclude `closed` from manual targets", () => {
    expect(dealStageSchema.options).toEqual([
      "prospect",
      "engaged",
      "soft_circle",
      "hard_circle",
      "closed",
      "declined",
    ]);
    expect(dealMoveTargetStageSchema.options).not.toContain("closed");
    expect(dealEventTypeSchema.options).toHaveLength(6);
  });

  it("create: requires three valid UUIDs", () => {
    expect(createDealSchema.safeParse({ organizationId: ORG, fundId: FUND, lpInstitutionId: LP }).success).toBe(true);
    for (const bad of [{ fundId: "x" }, { lpInstitutionId: "" }, { organizationId: 5 }]) {
      expect(
        createDealSchema.safeParse({ organizationId: ORG, fundId: FUND, lpInstitutionId: LP, ...bad }).success,
      ).toBe(false);
    }
    expect(createDealSchema.safeParse({ organizationId: ORG, fundId: FUND }).success).toBe(false);
  });

  it("move: amount is required for soft/hard circle and forbidden elsewhere; amounts become integer cents", () => {
    const base = { organizationId: ORG, dealId: DEAL, expectedRowVersion: 1 };

    const hard = moveDealStageSchema.parse({ ...base, toStage: "hard_circle", openAmount: "20,000,000" });
    expect(hard.openAmount).toBe(2_000_000_000);
    expect(moveDealStageSchema.parse({ ...base, toStage: "soft_circle", openAmount: "25000000.5" }).openAmount).toBe(
      2_500_000_050,
    );

    for (const stage of ["soft_circle", "hard_circle"] as const) {
      for (const missing of [undefined, null, "", "   "]) {
        const result = moveDealStageSchema.safeParse({ ...base, toStage: stage, openAmount: missing });
        expect(issuePaths(result)).toEqual(["openAmount"]);
      }
    }
    for (const stage of ["prospect", "engaged", "declined"] as const) {
      expect(moveDealStageSchema.parse({ ...base, toStage: stage }).openAmount).toBeNull();
      expect(moveDealStageSchema.parse({ ...base, toStage: stage, openAmount: "" }).openAmount).toBeNull();
      expect(issuePaths(moveDealStageSchema.safeParse({ ...base, toStage: stage, openAmount: "5" }))).toEqual([
        "openAmount",
      ]);
    }

    // `closed` can never be a manual target; unknown stages are rejected.
    expect(moveDealStageSchema.safeParse({ ...base, toStage: "closed" }).success).toBe(false);
    expect(moveDealStageSchema.safeParse({ ...base, toStage: "won" }).success).toBe(false);
    expect(moveDealStageSchema.safeParse({ ...base, expectedRowVersion: 0, toStage: "engaged" }).success).toBe(false);
    expect(moveDealStageSchema.safeParse({ ...base, expectedRowVersion: 1.5, toStage: "engaged" }).success).toBe(false);
  });

  it("money: rejects -0, negatives, floats, exponents, zero and values above 2^53-1 cents; accepts the boundary", () => {
    for (const bad of ["-0", "-5", "0", "0.00", "1e3", "1.234", "NaN", "Infinity", "1,00", "0x10", "90,071,992,547,409.92"]) {
      expect(parseMajorUnitsToCents(bad), bad).toBeNull();
      expect(
        moveDealStageSchema.safeParse({
          organizationId: ORG,
          dealId: DEAL,
          expectedRowVersion: 1,
          toStage: "soft_circle",
          openAmount: bad,
        }).success,
        bad,
      ).toBe(false);
    }
    // Non-string amounts never reach the parser.
    for (const bad of [5, -0, 1.5, Number.NaN, {}]) {
      expect(recordDealCloseSchema.safeParse({ ...closeInput, amount: bad }).success).toBe(false);
    }
    expect(parseMajorUnitsToCents("90,071,992,547,409.91")).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseMajorUnitsToCents("0.01")).toBe(1);
  });

  it("close: strict calendar dates, close number 1..20, request id UUID, positive amount", () => {
    const parsed = recordDealCloseSchema.parse(closeInput);
    expect(parsed).toMatchObject({ amount: 1_500_000_000, closeNumber: 1, closedOn: "2026-12-09" });
    expect(recordDealCloseSchema.parse({ ...closeInput, closeNumber: "07" }).closeNumber).toBe(7);
    expect(recordDealCloseSchema.parse({ ...closeInput, closeNumber: 20 }).closeNumber).toBe(20);

    for (const closedOn of [
      "2026-02-30",
      "2027-02-29",
      "2026-13-01",
      "2026-00-10",
      "2026-12-09T00:00:00Z",
      "26-12-09",
      "2026/12/09",
      " 2026-12-09",
      "1989-12-31",
      "2101-01-01",
      "",
    ]) {
      expect(recordDealCloseSchema.safeParse({ ...closeInput, closedOn }).success, closedOn).toBe(false);
    }
    expect(recordDealCloseSchema.safeParse({ ...closeInput, closedOn: "2028-02-29" }).success).toBe(true);
    expect(isStrictIsoDate("1990-01-01")).toBe(true);
    expect(isStrictIsoDate("2100-12-31")).toBe(true);

    for (const closeNumber of [0, 21, -1, 1.5, "abc", "", "100", Number.NaN, null]) {
      expect(recordDealCloseSchema.safeParse({ ...closeInput, closeNumber }).success, String(closeNumber)).toBe(false);
    }
    for (const patch of [
      { clientRequestId: "not-a-uuid" },
      { clientRequestId: undefined },
      { amount: "0" },
      { amount: "" },
      { amount: undefined },
      { expectedRowVersion: 0 },
      { dealId: "x" },
    ]) {
      expect(recordDealCloseSchema.safeParse({ ...closeInput, ...patch }).success).toBe(false);
    }
  });

  it("void: reason is trimmed and must be 3 to 300 characters; release needs a version", () => {
    const base = { organizationId: ORG, commitmentId: DEAL };
    expect(voidDealCommitmentSchema.parse({ ...base, reason: "  Wire reversed  " }).reason).toBe("Wire reversed");
    expect(voidDealCommitmentSchema.safeParse({ ...base, reason: "ab" }).success).toBe(false);
    expect(voidDealCommitmentSchema.safeParse({ ...base, reason: "  ab  " }).success).toBe(false);
    expect(voidDealCommitmentSchema.safeParse({ ...base, reason: "x".repeat(301) }).success).toBe(false);
    expect(voidDealCommitmentSchema.safeParse({ ...base, reason: "x".repeat(300) }).success).toBe(true);
    expect(voidDealCommitmentSchema.safeParse({ ...base }).success).toBe(false);

    expect(releaseDealOpenAmountSchema.safeParse({ organizationId: ORG, dealId: DEAL, expectedRowVersion: 2 }).success).toBe(true);
    expect(releaseDealOpenAmountSchema.safeParse({ organizationId: ORG, dealId: DEAL }).success).toBe(false);
  });

  it("capabilities: role x sandbox x fund status matrix", () => {
    const caps = (role: "owner" | "admin" | "deal_lead" | "external_lp", fundStatus: "planning" | "raising" | "closed" | "archived", isSandbox = false) =>
      derivePipelineCapabilities({ role, isSandbox, fundStatus });

    for (const role of ["owner", "admin"] as const) {
      expect(caps(role, "raising")).toEqual({
        canViewPipeline: true,
        canCreateDeal: true,
        canMoveDeal: true,
        canReopenClosedDeal: true,
        canRecordClose: true,
        canVoidCommitment: true,
        canReleaseOpenAmount: true,
        isReadOnlySandbox: false,
      });
      expect(caps(role, "planning")).toMatchObject({ canCreateDeal: true, canReopenClosedDeal: true, canRecordClose: false, canVoidCommitment: false, canReleaseOpenAmount: true });
      for (const status of ["closed", "archived"] as const) {
        expect(caps(role, status)).toMatchObject({
          canViewPipeline: true,
          canCreateDeal: false,
          canMoveDeal: false,
          canReopenClosedDeal: false,
          canRecordClose: false,
          canVoidCommitment: false,
          canReleaseOpenAmount: false,
        });
      }
    }
    expect(caps("deal_lead", "raising")).toMatchObject({
      canViewPipeline: true,
      canCreateDeal: true,
      canMoveDeal: true,
      // Reopening a closed deal is owner/admin only: a deal lead can move every other deal.
      canReopenClosedDeal: false,
      canRecordClose: false,
      canVoidCommitment: false,
      canReleaseOpenAmount: false,
    });
    expect(caps("external_lp", "raising")).toEqual({
      canViewPipeline: false,
      canCreateDeal: false,
      canMoveDeal: false,
      canReopenClosedDeal: false,
      canRecordClose: false,
      canVoidCommitment: false,
      canReleaseOpenAmount: false,
      isReadOnlySandbox: false,
    });
    expect(caps("owner", "raising", true)).toEqual({
      canViewPipeline: true,
      canCreateDeal: false,
      canMoveDeal: false,
      canReopenClosedDeal: false,
      canRecordClose: false,
      canVoidCommitment: false,
      canReleaseOpenAmount: false,
      isReadOnlySandbox: true,
    });
  });

  it("row mappers: valid rows map, malformed or unsafe rows return null", () => {
    const row = {
      id: DEAL,
      organization_id: ORG,
      fund_id: FUND,
      lp_institution_id: LP,
      stage: "hard_circle",
      open_amount_cents: 500_000_000,
      row_version: 4,
      created_at: "2026-12-09T14:41:29.083+00:00",
      updated_at: "2026-12-09T14:41:29+00:00",
    };
    expect(mapDealRow(row)).toMatchObject({ stage: "hard_circle", openAmountCents: 500_000_000, rowVersion: 4 });
    expect(mapDealRow({ ...row, stage: "won" })).toBeNull();
    expect(mapDealRow({ ...row, open_amount_cents: 0 })).toBeNull();
    expect(mapDealRow({ ...row, open_amount_cents: Number.MAX_SAFE_INTEGER + 2 })).toBeNull();
    expect(mapDealRow({ ...row, open_amount_cents: 1.5 })).toBeNull();
    expect(mapDealRow({ ...row, created_at: "2026-12-09 14:41:29" })).toBeNull();

    expect(mapPipelineRpcResult({ deal: row, commitment: null, replayed: false })).toMatchObject({ replayed: false, commitment: null });
    expect(mapPipelineRpcResult({ deal: row, commitment: { id: "bad" }, replayed: false })).toBeNull();
    expect(mapPipelineRpcResult({ deal: row, replayed: false })).toBeNull();
    expect(mapPipelineRpcResult("nope")).toBeNull();

    const summary = {
      currency: "USD",
      target_size_cents: 10_000,
      hard_cap_cents: null,
      soft_total_cents: 0,
      hard_total_cents: 500,
      closed_total_cents: 1500,
      closes: [{ close_number: 1, total_cents: 1500, commitment_count: 1 }],
      deal_counts: { prospect: 0, engaged: 0, soft_circle: 0, hard_circle: 1, closed: 0, declined: 0 },
    };
    expect(mapFundPipelineSummary(summary)).toMatchObject({ closedTotalCents: 1500, hardCapCents: null });
    expect(mapFundPipelineSummary({ ...summary, closed_total_cents: Number.MAX_SAFE_INTEGER + 2 })).toBeNull();
    expect(mapFundPipelineSummary({ ...summary, currency: "JPY" })).toBeNull();
    expect(mapFundPipelineSummary({ ...summary, closes: [{ close_number: 0, total_cents: 1, commitment_count: 1 }] })).toBeNull();
  });
});
