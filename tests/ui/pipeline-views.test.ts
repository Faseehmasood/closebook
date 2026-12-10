import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("@/actions/pipeline", () => ({
  createDealAction: vi.fn(),
  moveDealStageAction: vi.fn(),
  recordDealCloseAction: vi.fn(),
  voidDealCommitmentAction: vi.fn(),
  releaseDealOpenAmountAction: vi.fn(),
}));

import { DealDetailView } from "@/components/pipeline/deal-detail-view";
import { DealLedger } from "@/components/pipeline/deal-ledger";
import { LpPipelineSection } from "@/components/pipeline/lp-pipeline-section";
import { PipelineBoard } from "@/components/pipeline/pipeline-board";
import { PipelineAccessRestricted } from "@/components/pipeline/pipeline-notices";
import { parsePipelineQuery, pickDefaultFundId } from "@/components/pipeline/pipeline-query";
import { buildDealRows } from "@/components/pipeline/pipeline-rows";
import { PipelineTable } from "@/components/pipeline/pipeline-table";
import { PipelineSummaryCards } from "@/components/pipeline/summary-cards";
import type { LpInstitutionDTO } from "@/lib/schemas/crm";
import {
  type DealCommitmentDTO,
  type DealDTO,
  type DealStage,
  derivePipelineCapabilities,
  type FundPipelineSummaryDTO,
} from "@/lib/schemas/pipeline";
import type { DealDetailDTO, LpDealDTO } from "@/lib/services/pipeline";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FUND = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const TS = "2026-03-15T14:30:00Z";

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function deal(
  n: number,
  name: string,
  stage: DealStage,
  openAmountCents: number | null,
): DealDTO & { lpInstitutionName: string } {
  return {
    id: id(n),
    organizationId: ORG,
    fundId: FUND,
    lpInstitutionId: id(100 + n),
    stage,
    openAmountCents,
    rowVersion: 3,
    createdAt: TS,
    updatedAt: TS,
    lpInstitutionName: name,
  };
}

function commitment(
  n: number,
  dealId: string,
  amountCents: number,
  voided: boolean,
  closeNumber = 1,
): DealCommitmentDTO {
  return {
    id: id(200 + n),
    organizationId: ORG,
    dealId,
    fundId: FUND,
    amountCents,
    closeNumber,
    closedOn: "2026-03-10",
    voidedAt: voided ? "2026-03-12T09:05:00Z" : null,
    voidReason: voided ? "Entered against the wrong institution" : null,
    createdAt: TS,
  };
}

function summary(overrides: Partial<FundPipelineSummaryDTO> = {}): FundPipelineSummaryDTO {
  return {
    currency: "USD",
    targetSizeCents: 5_000_000_000,
    hardCapCents: 6_000_000_000,
    softTotalCents: 500_000_000,
    hardTotalCents: 1_000_000_000,
    closedTotalCents: 1_500_000_000,
    closes: [
      { closeNumber: 1, totalCents: 1_000_000_000, commitmentCount: 2 },
      { closeNumber: 2, totalCents: 500_000_000, commitmentCount: 1 },
    ],
    dealCounts: {
      prospect: 1,
      engaged: 0,
      soft_circle: 1,
      hard_circle: 2,
      closed: 1,
      declined: 0,
    },
    ...overrides,
  };
}

function caps(
  role: "owner" | "admin" | "deal_lead" | "external_lp",
  options: { isSandbox?: boolean; fundStatus?: "planning" | "raising" | "closed" } = {},
): ReturnType<typeof derivePipelineCapabilities> {
  return derivePipelineCapabilities({
    role,
    isSandbox: options.isSandbox ?? false,
    fundStatus: options.fundStatus ?? "raising",
  });
}

describe("PipelineSummaryCards", () => {
  it("shows fund-currency totals, percentages and hard-cap headroom", () => {
    const html = renderToStaticMarkup(
      React.createElement(PipelineSummaryCards, { summary: summary() }),
    );
    expect(html).toContain("$5,000,000"); // soft
    expect(html).toContain("$10,000,000"); // hard remaining open
    expect(html).toContain("$15,000,000"); // closed
    expect(html).toContain("30.0% of target"); // 15M of 50M
    expect(html).toContain("60.0%"); // (5M + 10M + 15M) of 50M
    expect(html).toContain("$45,000,000"); // 60M cap - 15M closed
    expect(html).toContain("Close 1 (2 commitments)");
    expect(html).toContain("Close 2 (1 commitment)");
    expect(html).toContain("tabular-nums");
  });

  it("says 'No hard cap' when the fund has no cap and uses the fund currency", () => {
    const html = renderToStaticMarkup(
      React.createElement(PipelineSummaryCards, {
        summary: summary({ currency: "EUR", hardCapCents: null, closes: [] }),
      }),
    );
    expect(html).toContain("No hard cap");
    expect(html).toContain("€15,000,000");
    expect(html).not.toContain("$");
    expect(html).not.toContain("Close 1");
  });

  it("clamps headroom at zero when closed money meets the cap", () => {
    const html = renderToStaticMarkup(
      React.createElement(PipelineSummaryCards, {
        summary: summary({ hardCapCents: 1_500_000_000 }),
      }),
    );
    expect(html).toMatch(/Hard-cap headroom<\/dt><dd[^>]*>\$0</);
  });
});

describe("board and table", () => {
  const deals = [
    deal(1, "Beacon Endowment", "prospect", null),
    deal(2, "Solstice Municipal Pension", "hard_circle", 1_000_000_000),
    deal(3, "Kestrel Heritage Office", "closed", null),
  ];
  const commitments = [
    commitment(1, id(2), 400_000_000, false),
    commitment(2, id(2), 100_000_000, true, 2),
    commitment(3, id(3), 250_000_000, false),
  ];
  const rows = buildDealRows(deals, commitments);

  it("sums only live commitments per deal", () => {
    expect(rows.map((row) => row.closedCents)).toEqual([0, 400_000_000, 250_000_000]);
    expect(rows.map((row) => row.liveCommitmentCount)).toEqual([0, 1, 1]);
  });

  function board(role: "owner" | "deal_lead", isSandbox = false): string {
    return renderToStaticMarkup(
      React.createElement(PipelineBoard, {
        orgSlug: "redwood-crest",
        rows,
        currency: "USD",
        capabilities: caps(role, { isSandbox }),
        isManager: role === "owner",
        fundStatus: "raising",
      }),
    );
  }

  it("renders one column per stage with counts and deal links", () => {
    const html = board("owner");
    for (const label of ["Prospect", "Engaged", "Soft circle", "Hard circle", "Closed", "Declined"]) {
      expect(html).toContain(`<span>${label}</span>`);
    }
    expect((html.match(/<section /g) ?? []).length).toBe(6);
    expect((html.match(/No deals in this stage\./g) ?? []).length).toBe(3);
    // Counts are announced as text inside the heading ("Hard circle, 1 deal"), and the visual
    // badge is hidden from assistive tech (a bare aria-label on a span is not announced).
    expect(html).toContain('<span class="sr-only">, 1 deal</span>');
    expect(html).toContain('<span class="sr-only">, 0 deals</span>');
    expect(html).not.toMatch(/aria-label="\d+ deals?"/);
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>1<\/span>/);
    expect(html).toMatch(/<h3[^>]*><span>Hard circle<\/span>/);
    expect(html).toContain(`href="/app/redwood-crest/pipeline/deals/${id(2)}"`);
    expect(html).toContain("Solstice Municipal Pension");
    // Compact money, live closed total (voided close excluded).
    expect(html).toContain("$4.0M");
    expect(html).toContain("tabular-nums");
  });

  it("gives an owner close, release and move controls", () => {
    const html = board("owner");
    expect(html).toContain("Record close");
    expect(html).toContain("Release open amount");
    expect(html).toContain("Move to…");
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
  });

  it("hides close, release and reopen from a deal lead and explains why", () => {
    const html = board("deal_lead");
    expect(html).toContain("Move to…");
    expect(html).not.toContain("Record close");
    expect(html).not.toContain("Release open amount");
    expect(html).not.toContain("Void");
    expect(html).toContain("Closes are recorded by a GP Owner or Admin");
  });

  it("offers a deal lead no controls on a closed deal (reopen is owner/admin only)", () => {
    const closedOnly = buildDealRows([deal(3, "Kestrel Heritage Office", "closed", null)], [
      commitment(3, id(3), 250_000_000, false),
    ]);
    const render = (role: "owner" | "deal_lead"): string =>
      renderToStaticMarkup(
        React.createElement(PipelineBoard, {
          orgSlug: "redwood-crest",
          rows: closedOnly,
          currency: "USD",
          capabilities: caps(role),
          isManager: role === "owner",
          fundStatus: "raising",
        }),
      );
    expect(render("deal_lead")).not.toContain("Move to…");
    expect(render("owner")).toContain("Move to…");
  });

  it("is read-only in a sandbox: no write controls at all", () => {
    for (const role of ["owner", "deal_lead"] as const) {
      const html = board(role, true);
      expect(html).not.toContain("Move to…");
      expect(html).not.toContain("Record close");
      expect(html).not.toContain("Release open amount");
    }
  });

  it("labels partial closed sums and withholds uncertain moves when the fund ledger is incomplete", () => {
    // The visible ledger has no row for the closed deal: its live closes may be unseen.
    const partialRows = buildDealRows(deals, [commitment(1, id(2), 400_000_000, false)], false);
    const boardHtml = renderToStaticMarkup(
      React.createElement(PipelineBoard, {
        orgSlug: "redwood-crest",
        rows: partialRows,
        currency: "USD",
        capabilities: caps("owner"),
        isManager: true,
        fundStatus: "raising",
      }),
    );
    expect(boardHtml).toContain("Closed, partial");
    expect(boardHtml).toContain("At least $4.0M");
    const tableHtml = renderToStaticMarkup(
      React.createElement(PipelineTable, {
        orgSlug: "redwood-crest",
        rows: partialRows,
        currency: "USD",
        capabilities: caps("owner"),
        isManager: true,
        fundStatus: "raising",
      }),
    );
    expect(tableHtml).not.toContain("Closed to date");
    expect(tableHtml).toContain("Closed, visible rows (partial)");
    expect(tableHtml).toContain("At least $4,000,000");

    // The closed deal (no SEEN live row) gets no move menu; with a complete ledger it would.
    const closedOnly = (complete: boolean): string =>
      renderToStaticMarkup(
        React.createElement(PipelineBoard, {
          orgSlug: "redwood-crest",
          rows: buildDealRows([deal(3, "Kestrel Heritage Office", "closed", null)], [], complete),
          currency: "USD",
          capabilities: caps("owner"),
          isManager: true,
          fundStatus: "raising",
        }),
      );
    expect(closedOnly(false)).not.toContain("Move to…");
    expect(closedOnly(true)).toContain("Move to…");
  });

  it("renders an accessible table with a caption and the same data", () => {
    const html = renderToStaticMarkup(
      React.createElement(PipelineTable, {
        orgSlug: "redwood-crest",
        rows,
        currency: "USD",
        capabilities: caps("owner"),
        isManager: true,
        fundStatus: "raising",
      }),
    );
    expect(html).toContain("<caption");
    expect(html).toContain("3 rows");
    expect(html).toContain('scope="col"');
    expect(html).toContain("$4,000,000");
    expect(html).toContain("Beacon Endowment");
    expect(html).toContain("None");
  });

  it("shows the access-restricted state to an external LP", () => {
    expect(caps("external_lp").canViewPipeline).toBe(false);
    const html = renderToStaticMarkup(
      React.createElement(PipelineAccessRestricted, { orgSlug: "redwood-crest" }),
    );
    expect(html).toContain("Access Restricted");
    expect(html).not.toContain("<table");
  });
});

describe("DealLedger", () => {
  const rows: DealCommitmentDTO[] = [
    commitment(1, id(2), 400_000_000, false, 2),
    commitment(2, id(2), 100_000_000, true, 1),
  ];

  function ledger(canVoid: boolean): string {
    return renderToStaticMarkup(
      React.createElement(DealLedger, {
        commitments: rows,
        currency: "USD",
        lpName: "Solstice Municipal Pension",
        canVoid,
      }),
    );
  }

  it("distinguishes live and voided rows by badge, strikethrough and hidden text", () => {
    const html = ledger(true);
    expect(html).toContain('data-ledger-status="live"');
    expect(html).toContain('data-ledger-status="voided"');
    expect(html).toContain("line-through");
    expect(html).toContain("(voided, not counted)");
    expect(html).toContain("Entered against the wrong institution");
    expect(html).toContain("Voided Mar 12, 2026, 09:05 UTC");
    expect(html).toContain("Mar 10, 2026 UTC");
    expect(html).toMatch(/Commitment status: <\/span>Live/);
    expect(html).toMatch(/Commitment status: <\/span>Voided/);
  });

  it("offers Void only on live rows and only when allowed", () => {
    const allowed = ledger(true);
    expect((allowed.match(/>Void</g) ?? []).length).toBe(1);
    expect(allowed).toContain("close 2 for Solstice Municipal Pension");
    const denied = ledger(false);
    expect(denied).not.toContain(">Void<");
    expect(denied).not.toContain("Actions");
  });

  it("has an empty state", () => {
    const html = renderToStaticMarkup(
      React.createElement(DealLedger, {
        commitments: [],
        currency: "USD",
        lpName: "Beacon Endowment",
        canVoid: false,
      }),
    );
    expect(html).toContain("No closes recorded");
  });
});

describe("DealDetailView", () => {
  const detail: DealDetailDTO = {
    deal: deal(2, "Solstice Municipal Pension", "hard_circle", 600_000_000),
    commitments: [commitment(1, id(2), 400_000_000, false)],
    events: [
      {
        id: id(300),
        organizationId: ORG,
        dealId: id(2),
        eventType: "close_recorded",
        fromStage: "hard_circle",
        toStage: "hard_circle",
        fromOpenCents: 1_000_000_000,
        toOpenCents: 600_000_000,
        commitmentId: id(201),
        actorUserId: "99999999-9999-4999-8999-999999999999",
        createdAt: "2026-03-10T08:15:00Z",
      },
    ],
    commitmentsTruncated: false,
    eventsTruncated: false,
    ledgerComplete: true,
    droppedRowCount: 0,
  };

  function view(role: "owner" | "deal_lead"): string {
    return renderToStaticMarkup(
      React.createElement(DealDetailView, {
        orgSlug: "redwood-crest",
        organizationId: ORG,
        detail,
        fund: { id: FUND, name: "QA Test Fund I", currency: "USD", status: "raising" },
        capabilities: caps(role),
        isManager: role === "owner",
      }),
    );
  }

  it("shows summary, history and ledger for an owner with all controls", () => {
    const html = view("owner");
    expect(html).toContain("Solstice Municipal Pension");
    expect(html).toContain("QA Test Fund I");
    expect(html).toContain("Close recorded");
    expect(html).toContain("$10,000,000");
    expect(html).toContain("$6,000,000");
    expect(html).toContain("Mar 10, 2026, 08:15 UTC");
    expect(html).toContain("99999999…");
    expect(html).toContain("Record close");
    expect(html).toContain("Release open amount");
    expect(html).toContain(">Void<");
    expect(html).not.toContain("row version");
  });

  it("withholds close, release and void from a deal lead", () => {
    const html = view("deal_lead");
    expect(html).toContain("Move to…");
    expect(html).not.toContain("Record close");
    expect(html).not.toContain("Release open amount");
    expect(html).not.toContain(">Void<");
    expect(html).toContain("Closes are recorded by a GP Owner or Admin");
  });

  it("withholds every write control when the fund status is unknown", () => {
    const html = renderToStaticMarkup(
      React.createElement(DealDetailView, {
        orgSlug: "redwood-crest",
        organizationId: ORG,
        detail,
        fund: { id: FUND, name: "Fund", currency: "USD", status: null },
        capabilities: caps("owner", { fundStatus: "closed" }),
        isManager: true,
      }),
    );
    expect(html).not.toContain("Record close");
    expect(html).not.toContain(">Void<");
    expect(html).toContain("could not be loaded");
  });

  it("never labels a truncated ledger's sum 'Closed to date'", () => {
    const html = renderToStaticMarkup(
      React.createElement(DealDetailView, {
        orgSlug: "redwood-crest",
        organizationId: ORG,
        detail: { ...detail, commitmentsTruncated: true, ledgerComplete: false },
        fund: { id: FUND, name: "QA Test Fund I", currency: "USD", status: "raising" },
        capabilities: caps("owner"),
        isManager: true,
      }),
    );
    expect(html).not.toContain("Closed to date");
    expect(html).toContain("Closed, visible rows only (USD, partial)");
    expect(html).toContain("At least $4,000,000");
    expect(html).toContain("Showing the most recent closes only");
    // A live row was SEEN, so ledger-dependent actions stay correct and available.
    expect(html).toContain("Release open amount");
  });
});

describe("LpPipelineSection", () => {
  const institution: LpInstitutionDTO = {
    id: id(500),
    organizationId: ORG,
    name: "Beacon Endowment",
    institutionType: "endowment",
    countryCode: "US",
    mandateStrategies: [],
    checkSizeCurrency: "EUR",
    checkSizeMinCents: 500_000_000,
    checkSizeMaxCents: 2_500_000_000,
    archivedAt: null,
    rowVersion: 1,
    createdAt: TS,
    updatedAt: TS,
  };

  const lpDeal: LpDealDTO = {
    ...deal(1, "Beacon Endowment", "hard_circle", 600_000_000),
    fundName: "QA Test Fund I",
    fundCurrency: "USD",
    commitments: [
      commitment(1, id(1), 400_000_000, false, 1),
      commitment(2, id(1), 100_000_000, true, 2),
    ],
    ledgerComplete: true,
  };

  it("lists deals in fund currency with live/voided rows and a currency-mismatch label", () => {
    const html = renderToStaticMarkup(
      React.createElement(LpPipelineSection, {
        orgSlug: "redwood-crest",
        institution,
        deals: [lpDeal],
      }),
    );
    expect(html).toContain("QA Test Fund I");
    expect(html).toContain("$6,000,000");
    expect(html).toContain("$4,000,000");
    expect(html).toContain("Reference only, not compared");
    expect(html).toContain("Different currency, not compared");
    expect(html).toContain('data-ledger-status="voided"');
    expect(html).toContain(`href="/app/redwood-crest/pipeline/deals/${id(1)}"`);
    expect(html).not.toContain("Record close");
    expect(html).not.toContain("<button");
  });

  it("omits the mismatch label when currencies match", () => {
    const html = renderToStaticMarkup(
      React.createElement(LpPipelineSection, {
        orgSlug: "redwood-crest",
        institution: { ...institution, checkSizeCurrency: "USD" },
        deals: [lpDeal],
      }),
    );
    expect(html).not.toContain("Different currency");
  });

  it("has an empty state linking to the pipeline", () => {
    const html = renderToStaticMarkup(
      React.createElement(LpPipelineSection, {
        orgSlug: "redwood-crest",
        institution,
        deals: [],
      }),
    );
    expect(html).toContain("No pipeline deals yet");
    expect(html).toContain('href="/app/redwood-crest/pipeline"');
  });

  it("labels a deal with an incomplete ledger as a partial subtotal, never 'Closed to date'", () => {
    const html = renderToStaticMarkup(
      React.createElement(LpPipelineSection, {
        orgSlug: "redwood-crest",
        institution,
        deals: [{ ...lpDeal, ledgerComplete: false }],
      }),
    );
    expect(html).not.toContain("Closed to date");
    expect(html).toContain("Closed, visible rows only (USD, partial)");
    expect(html).toContain("At least $4,000,000");
    expect(html).toContain("Not every close of this deal could be listed");
  });

  it("warns when the deal list is truncated or rows were dropped", () => {
    const html = renderToStaticMarkup(
      React.createElement(LpPipelineSection, {
        orgSlug: "redwood-crest",
        institution,
        deals: [lpDeal],
        dealsTruncated: true,
        droppedRowCount: 2,
      }),
    );
    expect(html).toContain("Showing the first 1 deals");
    expect(html).toContain("2 deal record(s) failed validation");
  });

  it("shows a warning in the section (not an error page) when the pipeline read failed", () => {
    const html = renderToStaticMarkup(
      React.createElement(LpPipelineSection, {
        orgSlug: "redwood-crest",
        institution,
        deals: [],
        loadFailed: true,
      }),
    );
    expect(html).toContain('id="lp-pipeline-heading"');
    expect(html).toContain('role="status"');
    expect(html).toContain("could not be loaded");
    expect(html).toContain("The rest of this page is unaffected");
    expect(html).not.toContain("No pipeline deals yet");
  });
});

describe("parsePipelineQuery", () => {
  const funds = [
    { id: id(1), status: "closed" as const },
    { id: id(2), status: "planning" as const },
    { id: id(3), status: "raising" as const },
  ];

  it("defaults to the first raising fund, then planning, then the first fund", () => {
    expect(pickDefaultFundId(funds)).toBe(id(3));
    expect(pickDefaultFundId(funds.slice(0, 2))).toBe(id(2));
    expect(pickDefaultFundId(funds.slice(0, 1))).toBe(id(1));
    expect(pickDefaultFundId([])).toBeNull();
    expect(parsePipelineQuery({}, [])).toBeNull();
  });

  it("falls back safely on invalid or foreign values and never throws", () => {
    expect(parsePipelineQuery({ fund: "not-a-uuid", view: "kanban" }, funds)).toEqual({
      fundId: id(3),
      view: "board",
    });
    expect(parsePipelineQuery({ fund: id(999) }, funds)?.fundId).toBe(id(3));
    expect(parsePipelineQuery({ fund: [id(1), id(2)], view: ["table"] }, funds)).toEqual({
      fundId: id(1),
      view: "table",
    });
    expect(parsePipelineQuery({ fund: id(2), view: "table" }, funds)).toEqual({
      fundId: id(2),
      view: "table",
    });
  });
});
