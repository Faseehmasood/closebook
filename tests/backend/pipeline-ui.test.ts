import { describe, expect, it } from "vitest";
import {
  type DealStage,
  type PipelineCapabilitiesDTO,
  type PipelineMutationDTO,
  derivePipelineCapabilities,
} from "@/lib/schemas/pipeline";
import {
  STAGE_LABELS,
  STAGE_ORDER,
  closeFingerprint,
  deriveDealActions,
  getMoveTargets,
  groupDealsByStage,
  hardCapHeadroomCents,
  interpretCloseResult,
  percentOfTarget,
  pipelineErrorGuidance,
  resetCloseAttempt,
  resolveCloseAttempt,
} from "@/lib/schemas/pipeline-ui";

const caps = (role: "owner" | "admin" | "deal_lead" | "external_lp", isSandbox = false, fundStatus: "planning" | "raising" | "closed" | "archived" = "raising"): PipelineCapabilitiesDTO =>
  derivePipelineCapabilities({ role, isSandbox, fundStatus });

const stagesOf = (targets: { stage: string }[]): string[] => targets.map((t) => t.stage);

describe("getMoveTargets", () => {
  it("never offers closed and marks soft/hard as requiring an amount", () => {
    for (const stage of STAGE_ORDER) {
      for (const live of [false, true]) {
        const targets = getMoveTargets({ stage, hasLiveCommitments: live, capabilities: caps("owner") });
        expect(stagesOf(targets)).not.toContain("closed");
        for (const t of targets) {
          expect(t.requiresAmount).toBe(t.stage === "soft_circle" || t.stage === "hard_circle");
        }
      }
    }
  });

  it("offers all other stages without live commitments, excluding the current one", () => {
    expect(stagesOf(getMoveTargets({ stage: "prospect", hasLiveCommitments: false, capabilities: caps("deal_lead") }))).toEqual([
      "engaged", "soft_circle", "hard_circle", "declined",
    ]);
    expect(stagesOf(getMoveTargets({ stage: "soft_circle", hasLiveCommitments: false, capabilities: caps("admin") }))).toEqual([
      "prospect", "engaged", "hard_circle", "declined",
    ]);
    expect(stagesOf(getMoveTargets({ stage: "declined", hasLiveCommitments: false, capabilities: caps("owner") }))).toEqual([
      "prospect", "engaged", "soft_circle", "hard_circle",
    ]);
  });

  it("hard circle keeps hard_circle as an amount edit", () => {
    const targets = getMoveTargets({ stage: "hard_circle", hasLiveCommitments: false, capabilities: caps("deal_lead") });
    expect(stagesOf(targets)).toEqual(["prospect", "engaged", "soft_circle", "hard_circle", "declined"]);
    expect(targets.find((t) => t.stage === "hard_circle")?.label).toBe("Edit open amount");
  });

  it("with live commitments only hard_circle is offered", () => {
    const edit = getMoveTargets({ stage: "hard_circle", hasLiveCommitments: true, capabilities: caps("deal_lead") });
    expect(edit).toEqual([{ stage: "hard_circle", requiresAmount: true, label: "Edit open amount" }]);
    expect(getMoveTargets({ stage: "soft_circle", hasLiveCommitments: true, capabilities: caps("owner") })).toEqual([]);
  });

  it("closed deal reopen is owner/admin only", () => {
    for (const role of ["owner", "admin"] as const) {
      const t = getMoveTargets({ stage: "closed", hasLiveCommitments: true, capabilities: caps(role) });
      expect(t).toEqual([{ stage: "hard_circle", requiresAmount: true, label: "Reopen for further closes" }]);
    }
    expect(getMoveTargets({ stage: "closed", hasLiveCommitments: true, capabilities: caps("deal_lead") })).toEqual([]);
    expect(getMoveTargets({ stage: "closed", hasLiveCommitments: false, capabilities: caps("deal_lead") })).toEqual([]);
  });

  it("offers nothing for external_lp, sandbox and closed/archived funds", () => {
    for (const c of [caps("external_lp"), caps("owner", true), caps("owner", false, "closed"), caps("admin", false, "archived")]) {
      expect(getMoveTargets({ stage: "prospect", hasLiveCommitments: false, capabilities: c })).toEqual([]);
    }
    expect(getMoveTargets({ stage: "prospect", hasLiveCommitments: false, capabilities: caps("owner", false, "planning") }).length).toBe(4);
  });
});

describe("deriveDealActions", () => {
  const base = { openAmountCents: 100, hasLiveCommitments: true };
  it("record close needs hard circle, open amount and capability", () => {
    expect(deriveDealActions({ ...base, stage: "hard_circle", capabilities: caps("owner") }).canRecordClose).toBe(true);
    expect(deriveDealActions({ ...base, stage: "hard_circle", capabilities: caps("deal_lead") }).canRecordClose).toBe(false);
    expect(deriveDealActions({ ...base, stage: "soft_circle", capabilities: caps("owner") }).canRecordClose).toBe(false);
    expect(deriveDealActions({ ...base, openAmountCents: null, stage: "hard_circle", capabilities: caps("owner") }).canRecordClose).toBe(false);
    expect(deriveDealActions({ ...base, openAmountCents: 0, stage: "hard_circle", capabilities: caps("owner") }).canRecordClose).toBe(false);
    expect(deriveDealActions({ ...base, stage: "hard_circle", capabilities: caps("owner", false, "planning") }).canRecordClose).toBe(false);
  });
  it("release needs hard circle with live commitments and capability", () => {
    expect(deriveDealActions({ ...base, stage: "hard_circle", capabilities: caps("admin", false, "planning") }).canRelease).toBe(true);
    expect(deriveDealActions({ ...base, hasLiveCommitments: false, stage: "hard_circle", capabilities: caps("admin") }).canRelease).toBe(false);
    expect(deriveDealActions({ ...base, stage: "closed", capabilities: caps("admin") }).canRelease).toBe(false);
    expect(deriveDealActions({ ...base, stage: "hard_circle", capabilities: caps("deal_lead") }).canRelease).toBe(false);
  });
  it("void and move follow capabilities", () => {
    expect(deriveDealActions({ ...base, stage: "closed", capabilities: caps("owner") })).toMatchObject({ canVoid: true, canMove: true });
    expect(deriveDealActions({ ...base, stage: "closed", capabilities: caps("deal_lead") })).toMatchObject({ canVoid: false, canMove: false });
    expect(deriveDealActions({ ...base, hasLiveCommitments: false, stage: "hard_circle", capabilities: caps("owner") }).canVoid).toBe(false);
    expect(deriveDealActions({ ...base, stage: "hard_circle", capabilities: caps("owner", true) })).toEqual({
      canMove: false, canRecordClose: false, canRelease: false, canVoid: false,
    });
  });
});

describe("groupDealsByStage", () => {
  it("includes every stage and preserves order", () => {
    const deals: { stage: DealStage; id: number }[] = [
      { stage: "engaged", id: 1 }, { stage: "prospect", id: 2 }, { stage: "engaged", id: 3 },
    ];
    const g = groupDealsByStage(deals);
    expect(Object.keys(g)).toEqual([...STAGE_ORDER]);
    expect(g.engaged.map((d) => d.id)).toEqual([1, 3]);
    expect(g.closed).toEqual([]);
    expect(STAGE_LABELS.soft_circle).toBe("Soft circle");
  });
});

describe("interpretCloseResult", () => {
  const deal = {
    id: "d", organizationId: "o", fundId: "f", lpInstitutionId: "l", stage: "hard_circle", openAmountCents: null,
    rowVersion: 2, createdAt: "2026-12-09T00:00:00Z", updatedAt: "2026-12-09T00:00:00Z",
  } as const;
  const commitment = (voidedAt: string | null): NonNullable<PipelineMutationDTO["commitment"]> => ({
    id: "c", organizationId: "o", dealId: "d", fundId: "f", amountCents: 5, closeNumber: 1,
    closedOn: "2026-12-09", voidedAt, voidReason: voidedAt ? "x" : null, createdAt: "2026-12-09T00:00:00Z",
  });
  it("distinguishes recorded and both replay kinds", () => {
    expect(interpretCloseResult({ deal, commitment: commitment(null), replayed: false }).kind).toBe("recorded");
    expect(interpretCloseResult({ deal, commitment: commitment(null), replayed: true }).kind).toBe("replayed_live");
    const voided = interpretCloseResult({ deal, commitment: commitment("2026-12-10T00:00:00Z"), replayed: true });
    expect(voided.kind).toBe("replayed_voided");
    expect(voided.message).toMatch(/already recorded and later voided/);
    expect(voided.message).toMatch(/Nothing changed/);
    expect(voided.message.toLowerCase()).not.toContain("closed.");
  });
  it("treats a replay with no commitment as not closed", () => {
    expect(interpretCloseResult({ deal, commitment: null, replayed: true }).kind).toBe("replayed_voided");
  });
});

describe("close attempt lifecycle", () => {
  const fp = closeFingerprint({ dealId: "d", expectedRowVersion: 3, amountCents: 100, closeNumber: 1, closedOn: "2026-12-09" });
  it("reuses the id for an identical fingerprint and regenerates otherwise", () => {
    let n = 0;
    const gen = (): string => `id-${++n}`;
    const a = resolveCloseAttempt(null, fp, gen);
    expect(a).toEqual({ requestId: "id-1", fingerprint: fp });
    expect(resolveCloseAttempt(a, fp, gen)).toBe(a);
    expect(n).toBe(1);
    const other = closeFingerprint({ dealId: "d", expectedRowVersion: 3, amountCents: 101, closeNumber: 1, closedOn: "2026-12-09" });
    expect(resolveCloseAttempt(a, other, gen).requestId).toBe("id-2");
    expect(resolveCloseAttempt(resetCloseAttempt(), fp, gen).requestId).toBe("id-3");
  });
  it("fingerprints every field", () => {
    const b = { dealId: "d", expectedRowVersion: 3, amountCents: 100, closeNumber: 1, closedOn: "2026-12-09" };
    const seen = new Set([
      closeFingerprint(b),
      closeFingerprint({ ...b, dealId: "e" }),
      closeFingerprint({ ...b, expectedRowVersion: 4 }),
      closeFingerprint({ ...b, expectedRowVersion: undefined }),
      closeFingerprint({ ...b, closeNumber: 2 }),
      closeFingerprint({ ...b, closedOn: "2026-12-10" }),
    ]);
    expect(seen.size).toBe(6);
  });
});

describe("pipelineErrorGuidance", () => {
  const codes = [
    "VALIDATION_ERROR", "ENV_UNCONFIGURED", "UNAUTHENTICATED", "FORBIDDEN", "SANDBOX_LOCKED", "NOT_FOUND",
    "STALE_WRITE", "DUPLICATE_DEAL", "INVALID_TRANSITION", "AMOUNT_REQUIRED", "AMOUNT_EXCEEDS_OPEN",
    "HARD_CAP_EXCEEDED", "ALREADY_RECORDED", "ALREADY_VOIDED", "IDEMPOTENCY_CONFLICT", "FUND_NOT_RAISING",
    "ARCHIVED_RECORD", "OPERATION_FAILED",
    "DUPLICATE_NAME", "DUPLICATE_EMAIL", "CONFLICT_RETRY", "CONSTRAINT_VIOLATION",
    "FUND_HAS_OPEN_PIPELINE", "LP_HAS_OPEN_PIPELINE", "HARD_CAP_BELOW_CLOSED",
  ];
  it("has static copy for every pipeline and CRM code", () => {
    for (const code of codes) {
      const g = pipelineErrorGuidance(code);
      expect(g, code).not.toBeNull();
      expect(g?.title.length).toBeGreaterThan(3);
      expect(g?.hint.length).toBeGreaterThan(10);
    }
    expect(pipelineErrorGuidance("FUND_HAS_OPEN_PIPELINE")?.hint).toBe("Release or decline the open amounts first, then try again.");
  });
  it("never echoes raw text and returns null for unknown codes", () => {
    expect(pipelineErrorGuidance(undefined)).toBeNull();
    expect(pipelineErrorGuidance("secret 5000000 detail")).toBeNull();
    expect(pipelineErrorGuidance("toString")).toBeNull();
  });
});

describe("money helpers", () => {
  it("percentOfTarget is exact, one decimal and defensive", () => {
    expect(percentOfTarget(1, 8)).toBe(12.5);
    expect(percentOfTarget(1, 3)).toBe(33.3);
    expect(percentOfTarget(2, 3)).toBe(66.7);
    expect(percentOfTarget(150, 100)).toBe(150);
    expect(percentOfTarget(0, 100)).toBe(0);
    expect(percentOfTarget(5, 0)).toBe(0);
    expect(percentOfTarget(-5, 100)).toBe(0);
    expect(percentOfTarget(Number.NaN, 100)).toBe(0);
    expect(percentOfTarget(1.5, 100)).toBe(0);
    expect(percentOfTarget(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)).toBe(100);
    expect(percentOfTarget(Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER)).toBe(100);
  });
  it("hardCapHeadroomCents is null without a cap and never negative", () => {
    expect(hardCapHeadroomCents(100, null)).toBeNull();
    expect(hardCapHeadroomCents(100, 250)).toBe(150);
    expect(hardCapHeadroomCents(300, 250)).toBe(0);
  });
});

describe("incomplete ledger withholds uncertain actions", () => {
  it("offers only the moves valid whether or not an unseen live close exists", () => {
    const owner = caps("owner");
    // hard_circle with no SEEN live row: only "Edit open amount" is safe either way.
    const hard = getMoveTargets({ stage: "hard_circle", hasLiveCommitments: false, ledgerComplete: false, capabilities: owner });
    expect(hard).toEqual([{ stage: "hard_circle", requiresAmount: true, label: "Edit open amount" }]);
    // closed with no SEEN live row: reopen vs plain moves differ, so nothing is offered.
    expect(getMoveTargets({ stage: "closed", hasLiveCommitments: false, ledgerComplete: false, capabilities: owner })).toEqual([]);
    // A seen live row proves the state: normal targets.
    expect(getMoveTargets({ stage: "closed", hasLiveCommitments: true, ledgerComplete: false, capabilities: owner }))
      .toEqual(getMoveTargets({ stage: "closed", hasLiveCommitments: true, capabilities: owner }));
    // Stages that can never hold a live close are not affected.
    expect(getMoveTargets({ stage: "soft_circle", hasLiveCommitments: false, ledgerComplete: false, capabilities: owner }))
      .toEqual(getMoveTargets({ stage: "soft_circle", hasLiveCommitments: false, capabilities: owner }));
    // A complete ledger is unchanged.
    expect(getMoveTargets({ stage: "hard_circle", hasLiveCommitments: false, ledgerComplete: true, capabilities: owner }).length).toBeGreaterThan(1);
  });

  it("deriveDealActions reports canMove from the reduced set and never grants release without a seen live row", () => {
    const actions = deriveDealActions({ stage: "closed", openAmountCents: null, hasLiveCommitments: false, ledgerComplete: false, capabilities: caps("owner") });
    expect(actions).toMatchObject({ canMove: false, canRelease: false, canVoid: false });
    const hard = deriveDealActions({ stage: "hard_circle", openAmountCents: 100, hasLiveCommitments: false, ledgerComplete: false, capabilities: caps("owner") });
    expect(hard).toMatchObject({ canMove: true, canRecordClose: true, canRelease: false });
  });
});
