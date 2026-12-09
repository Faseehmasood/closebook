import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceContextBySlug: vi.fn(),
  getDealDetail: vi.fn(),
  getPipelineFund: vi.fn(),
  listPipelineFunds: vi.fn(),
  getFundPipelineSummary: vi.fn(),
  listLpDeals: vi.fn(),
  getLpInstitutionDetail: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/actions/pipeline", () => ({
  createDealAction: vi.fn(),
  moveDealStageAction: vi.fn(),
  recordDealCloseAction: vi.fn(),
  voidDealCommitmentAction: vi.fn(),
  releaseDealOpenAmountAction: vi.fn(),
}));
vi.mock("@/lib/services/organizations", () => ({
  getWorkspaceContextBySlug: mocks.getWorkspaceContextBySlug,
}));
vi.mock("@/lib/services/pipeline", () => ({
  getDealDetail: mocks.getDealDetail,
  getPipelineFund: mocks.getPipelineFund,
  listPipelineFunds: mocks.listPipelineFunds,
  getFundPipelineSummary: mocks.getFundPipelineSummary,
  listLpDeals: mocks.listLpDeals,
}));
vi.mock("@/lib/services/lp-directory", async () => {
  const crm = await import("@/lib/schemas/crm");
  return {
    getCrmCapabilities: crm.deriveCrmCapabilities,
    getLpInstitutionDetail: mocks.getLpInstitutionDetail,
  };
});

import LpInstitutionPage from "@/app/app/[orgSlug]/lps/[institutionId]/page";
import DealDetailPage from "@/app/app/[orgSlug]/pipeline/deals/[dealId]/page";
import type { LpInstitutionDTO } from "@/lib/schemas/crm";
import type { DealDetailDTO, PipelineFundOptionDTO } from "@/lib/services/pipeline";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FUND = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const DEAL = "11111111-1111-4111-8111-111111111111";
const LP = "22222222-2222-4222-8222-222222222222";
const TS = "2026-03-15T14:30:00Z";

function context(role: "owner" | "deal_lead"): unknown {
  return {
    organization: { id: ORG, slug: "redwood-crest", name: "Redwood Crest Capital", isSandbox: false },
    currentMembership: { role },
  };
}

const detail: DealDetailDTO = {
  deal: {
    id: DEAL,
    organizationId: ORG,
    fundId: FUND,
    lpInstitutionId: LP,
    stage: "hard_circle",
    openAmountCents: 600_000_000,
    rowVersion: 3,
    createdAt: TS,
    updatedAt: TS,
    lpInstitutionName: "Solstice Municipal Pension",
  },
  commitments: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      organizationId: ORG,
      dealId: DEAL,
      fundId: FUND,
      amountCents: 400_000_000,
      closeNumber: 1,
      closedOn: "2026-03-10",
      voidedAt: null,
      voidReason: null,
      createdAt: TS,
    },
  ],
  events: [],
  commitmentsTruncated: false,
  eventsTruncated: false,
  ledgerComplete: true,
  droppedRowCount: 0,
};

/** The deal's fund sorts AFTER 200 other funds, so it is not in the capped picker list. */
const lateFund: PipelineFundOptionDTO = {
  id: FUND,
  name: "Zephyr Ridge Fund CCI",
  currency: "EUR",
  status: "raising",
  targetSizeCents: 5_000_000_000,
  hardCapCents: null,
};
const first200Funds: PipelineFundOptionDTO[] = Array.from({ length: 200 }, (_, n) => ({
  ...lateFund,
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  name: `Aurora Fund ${n}`,
}));

async function renderDealPage(): Promise<string> {
  const element = await DealDetailPage({
    params: Promise.resolve({ orgSlug: "redwood-crest", dealId: DEAL }),
  });
  return renderToStaticMarkup(element);
}

describe("deal detail page: the deal's fund is read directly (regression)", () => {
  beforeEach(() => {
    mocks.getDealDetail.mockResolvedValue(detail);
    mocks.getPipelineFund.mockResolvedValue(lateFund);
    mocks.listPipelineFunds.mockResolvedValue(first200Funds);
  });

  it("keeps the real fund name, currency and owner controls for a fund beyond the first 200", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    const html = await renderDealPage();
    expect(mocks.getPipelineFund).toHaveBeenCalledWith(ORG, FUND);
    expect(mocks.listPipelineFunds).not.toHaveBeenCalled();
    expect(html).toContain("Zephyr Ridge Fund CCI");
    expect(html).toContain("(Raising)");
    expect(html).toContain("Open amount (EUR)");
    expect(html).toContain("Record close");
    expect(html).toContain("Release open amount");
    expect(html).toContain(">Void<");
    expect(html).not.toContain("could not be loaded");
  });

  it("gives a deal lead its role-appropriate controls (move, no close/void/release)", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("deal_lead"));
    const html = await renderDealPage();
    expect(html).toContain("Zephyr Ridge Fund CCI");
    expect(html).toContain("Move to…");
    expect(html).not.toContain("Record close");
    expect(html).not.toContain("Release open amount");
    expect(html).not.toContain(">Void<");
  });

  it("is not found when the fund row is not visible", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.getPipelineFund.mockResolvedValue(null);
    await expect(renderDealPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

// -----------------------------------------------------------------------------
// LP detail page: a failed pipeline read degrades only the pipeline section.
// -----------------------------------------------------------------------------
const institution: LpInstitutionDTO = {
  id: LP,
  organizationId: ORG,
  name: "Solstice Municipal Pension",
  institutionType: "public_pension",
  countryCode: "US",
  mandateStrategies: [],
  checkSizeCurrency: null,
  checkSizeMinCents: null,
  checkSizeMaxCents: null,
  archivedAt: null,
  rowVersion: 1,
  createdAt: TS,
  updatedAt: TS,
};

interface AnyElement {
  type: unknown;
  props: { children?: React.ReactNode } & Record<string, unknown>;
}

function findElementByName(node: React.ReactNode, name: string): AnyElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementByName(child as React.ReactNode, name);
      if (found) return found;
    }
    return null;
  }
  if (!React.isValidElement(node)) return null;
  const element = node as unknown as AnyElement;
  if (typeof element.type === "function" && element.type.name === name) return element;
  return findElementByName(element.props.children, name);
}

async function renderLpPipelineSection(): Promise<{ pageHtmlHasHeading: boolean; html: string }> {
  const page = await LpInstitutionPage({
    params: Promise.resolve({ orgSlug: "redwood-crest", institutionId: LP }),
  });
  const results = findElementByName(page, "LpPipelineResults");
  if (!results) throw new Error("pipeline section not found");
  const render = results.type as (props: unknown) => Promise<React.ReactElement>;
  const section = await render(results.props);
  return {
    pageHtmlHasHeading: findElementByName(page, "ContactList") !== null,
    html: renderToStaticMarkup(section),
  };
}

describe("LP detail page: pipeline section isolation", () => {
  beforeEach(() => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.getLpInstitutionDetail.mockResolvedValue({ institution, contacts: [] });
  });

  it("shows a warning inside the section when the pipeline read throws; the page still renders", async () => {
    mocks.listLpDeals.mockRejectedValue(new Error("Unable to load this institution's deals."));
    const { pageHtmlHasHeading, html } = await renderLpPipelineSection();
    expect(pageHtmlHasHeading).toBe(true);
    expect(html).toContain('id="lp-pipeline-heading"');
    expect(html).toContain("could not be loaded");
    expect(html).toContain("The rest of this page is unaffected");
  });

  it("passes truncation through to the section", async () => {
    mocks.listLpDeals.mockResolvedValue({ deals: [], truncated: true, droppedRowCount: 0 });
    const { html } = await renderLpPipelineSection();
    expect(html).toContain("Showing the first");
  });
});
