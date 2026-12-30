import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceContextBySlug: vi.fn(),
  listOrganizationMembers: vi.fn(),
  listPipelineFunds: vi.fn(),
  getPipelineFund: vi.fn(),
  listPipelineLpOptions: vi.fn(),
  listVdrFolders: vi.fn(),
  listVdrDocuments: vi.fn(),
  listVdrDocumentVersions: vi.fn(),
  listVdrDraftVersions: vi.fn(),
  listActiveLpPortalLinksForOrg: vi.fn(),
  listLpSharedVdrDocuments: vi.fn(),
  getVdrDocumentDetail: vi.fn(),
  listVdrAccessAttempts: vi.fn(),
  listLpPortalLinks: vi.fn(),
  listOrganizationAuditLogs: vi.fn(),
  listPendingInvitationsForOrg: vi.fn(),
  listFunds: vi.fn(),
  listLpInstitutions: vi.fn(),
  getLpInstitutionDetail: vi.fn(),
  getDealDetail: vi.fn(),
  getFundPipelineSummary: vi.fn(),
  listLpDeals: vi.fn(),
  listFundDeals: vi.fn(),
  listFundCommitments: vi.fn(),
  listLpCommunications: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
}));
vi.mock("@/lib/supabase/client", () => ({ createBrowserSupabaseClient: vi.fn() }));
vi.mock("@/actions/vdr", () => ({
  beginVdrUploadAction: vi.fn(),
  beginVdrReplacementAction: vi.fn(),
  finalizeVdrUploadAction: vi.fn(),
  discardVdrVersionAction: vi.fn(),
  requestVdrDocumentUrlAction: vi.fn(),
  createVdrFolderAction: vi.fn(),
  renameVdrFolderAction: vi.fn(),
  archiveVdrFolderAction: vi.fn(),
  shareVdrDocumentAction: vi.fn(),
  revokeVdrPermissionAction: vi.fn(),
  setVdrDocumentInternalOnlyAction: vi.fn(),
  archiveVdrDocumentAction: vi.fn(),
  grantLpPortalAccessAction: vi.fn(),
  revokeLpPortalAccessAction: vi.fn(),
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
  listOrganizationMembers: mocks.listOrganizationMembers,
  listOrganizationAuditLogs: mocks.listOrganizationAuditLogs,
  listPendingInvitationsForOrg: mocks.listPendingInvitationsForOrg,
}));
vi.mock("@/lib/services/funds", async () => {
  const crm = await import("@/lib/schemas/crm");
  return { getCrmCapabilities: crm.deriveCrmCapabilities, listFunds: mocks.listFunds };
});
vi.mock("@/lib/services/pipeline", () => ({
  listPipelineFunds: mocks.listPipelineFunds,
  getPipelineFund: mocks.getPipelineFund,
  listPipelineLpOptions: mocks.listPipelineLpOptions,
  getDealDetail: mocks.getDealDetail,
  getFundPipelineSummary: mocks.getFundPipelineSummary,
  listLpDeals: mocks.listLpDeals,
  listFundDeals: mocks.listFundDeals,
  listFundCommitments: mocks.listFundCommitments,
}));
vi.mock("@/lib/services/communications", () => ({
  listLpCommunications: mocks.listLpCommunications,
}));
vi.mock("@/lib/services/vdr", () => ({
  listVdrFolders: mocks.listVdrFolders,
  listVdrDocuments: mocks.listVdrDocuments,
  listVdrDocumentVersions: mocks.listVdrDocumentVersions,
  listVdrDraftVersions: mocks.listVdrDraftVersions,
  listActiveLpPortalLinksForOrg: mocks.listActiveLpPortalLinksForOrg,
  listLpSharedVdrDocuments: mocks.listLpSharedVdrDocuments,
  getVdrDocumentDetail: mocks.getVdrDocumentDetail,
  listVdrAccessAttempts: mocks.listVdrAccessAttempts,
  listLpPortalLinks: mocks.listLpPortalLinks,
}));
vi.mock("@/lib/services/lp-directory", async () => {
  const crm = await import("@/lib/schemas/crm");
  return {
    getCrmCapabilities: crm.deriveCrmCapabilities,
    getLpInstitutionDetail: mocks.getLpInstitutionDetail,
    listLpInstitutions: mocks.listLpInstitutions,
  };
});

import FundsPage from "@/app/app/[orgSlug]/funds/page";
import LpInstitutionPage from "@/app/app/[orgSlug]/lps/[institutionId]/page";
import LpDirectoryPage from "@/app/app/[orgSlug]/lps/page";
import WorkspaceOverviewPage from "@/app/app/[orgSlug]/page";
import WorkspaceActivityPage from "@/app/app/[orgSlug]/settings/activity/page";
import WorkspaceMembersPage from "@/app/app/[orgSlug]/settings/members/page";
import DealDetailPage from "@/app/app/[orgSlug]/pipeline/deals/[dealId]/page";
import PipelinePage from "@/app/app/[orgSlug]/pipeline/page";
import VdrDocumentPage from "@/app/app/[orgSlug]/vdr/documents/[documentId]/page";
import VdrPage from "@/app/app/[orgSlug]/vdr/page";
import { AccessHistory } from "@/components/vdr/access-history";
import { InternalOnlyToggle } from "@/components/vdr/document-controls";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import { LpPortalList } from "@/components/vdr/lp-portal-list";
import { PortalAccessSection } from "@/components/vdr/portal-access-section";
import {
  VDR_FORBIDDEN_ACCESS_WORDS,
  VDR_INTERNAL_ONLY_WARNING,
  VDR_PORTAL_EMPTY_BODY,
  VDR_PORTAL_HEADING,
  VDR_PORTAL_LINK_NOTE,
  VDR_PORTAL_SUBTITLE,
} from "@/components/vdr/vdr-copy";
import { eligiblePortalMembers } from "@/components/vdr/vdr-rows";
import type { OrgMemberRole } from "@/lib/schemas/organizations";
import type {
  LpSharedDocumentDTO,
  VdrAccessAttemptDTO,
  VdrDocumentDTO,
  VdrVersionDTO,
} from "@/lib/schemas/vdr";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FUND = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const FOLDER = "99999999-9999-4999-8999-999999999999";
const DOC_A = "dddddddd-dddd-4ddd-8ddd-dddddddddd01";
const DOC_B = "dddddddd-dddd-4ddd-8ddd-dddddddddd02";
const DRAFT_MINE = "dddddddd-dddd-4ddd-8ddd-dddddddddd03";
const DRAFT_OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddd04";
const LP = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const TS = "2026-03-15T14:30:00Z";
const SLUG = "alderbrook";

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/"/g, "&quot;");
}

function context(role: OrgMemberRole, isSandbox = false): unknown {
  return {
    organization: { id: ORG, slug: SLUG, name: "Alderbrook Capital Partners", isSandbox },
    currentMembership: { role, userId: USER },
  };
}

function doc(overrides: Partial<VdrDocumentDTO>): VdrDocumentDTO {
  return {
    id: DOC_A,
    organizationId: ORG,
    fundId: FUND,
    folderId: null,
    title: "Pitch Deck",
    internalOnly: true,
    currentVersionId: null,
    archivedAt: null,
    discardedAt: null,
    rowVersion: 2,
    createdBy: USER,
    createdAt: TS,
    updatedAt: TS,
    ...overrides,
  };
}

function version(overrides: Partial<VdrVersionDTO>): VdrVersionDTO {
  return {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01",
    organizationId: ORG,
    documentId: DOC_A,
    versionNumber: 1,
    originalFilename: "pitch-deck.pdf",
    declaredSizeBytes: 2_516_582,
    status: "available",
    effectiveStatus: "available",
    uploadedBy: USER,
    uploadExpiresAt: TS,
    finalizedAt: TS,
    sizeBytes: 2_516_582,
    failureReason: null,
    createdAt: TS,
    ...overrides,
  };
}

const availableA = {
  ...doc({ id: DOC_A, title: "Pitch Deck", internalOnly: true, currentVersionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01" }),
  currentVersion: version({}),
  activePermissionCount: 0,
};
const availableB = {
  ...doc({
    id: DOC_B,
    title: "Legal Memo",
    internalOnly: false,
    folderId: FOLDER,
    currentVersionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02",
  }),
  currentVersion: version({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02", documentId: DOC_B, versionNumber: 3 }),
  activePermissionCount: 2,
};
const availableC = {
  ...doc({
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddd05",
    title: "Quarterly Letter",
    internalOnly: false,
    currentVersionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee06",
  }),
  currentVersion: version({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee06", documentId: "dddddddd-dddd-4ddd-8ddd-dddddddddd05" }),
  activePermissionCount: 0,
};
const draftMine = {
  ...doc({ id: DRAFT_MINE, title: "Draft Side Letter", createdBy: USER }),
  currentVersion: null,
  activePermissionCount: 0,
};
const draftOther = {
  ...doc({ id: DRAFT_OTHER, title: "Draft Capital Account", createdBy: OTHER }),
  currentVersion: null,
  activePermissionCount: 0,
};

function draftVersion(documentId: string, uploadedBy: string, overrides: Partial<VdrVersionDTO> = {}): VdrVersionDTO {
  return version({
    id: `eeeeeeee-eeee-4eee-8eee-${documentId.slice(-12)}`,
    documentId,
    status: "failed",
    effectiveStatus: "failed",
    failureReason: "wrong_mime",
    uploadedBy,
    finalizedAt: null,
    sizeBytes: null,
    ...overrides,
  });
}
/** A failed replacement (v4) of the published "Legal Memo", uploaded by another member. */
const replacementOther = draftVersion(DOC_B, OTHER, {
  id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee07",
  versionNumber: 4,
  failureReason: "too_large",
});

const fund = {
  id: FUND,
  name: "QA Test Fund I",
  currency: "USD",
  status: "raising",
  targetSizeCents: 10_000_000_000,
  hardCapCents: null,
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

/** Replaces async server children (rendered separately) so the rest renders synchronously. */
function withoutAsync(node: React.ReactNode, names: readonly string[]): React.ReactNode {
  if (Array.isArray(node)) return node.map((child) => withoutAsync(child as React.ReactNode, names));
  if (!React.isValidElement(node)) return node;
  const element = node as unknown as AnyElement;
  if (typeof element.type === "function" && names.includes(element.type.name)) return null;
  if (element.props.children === undefined) return node;
  const children = withoutAsync(element.props.children, names);
  const target = node as React.ReactElement<{ children?: React.ReactNode }>;
  // Spread arrays as varargs so React keeps treating them as static children (no key warnings).
  return Array.isArray(children)
    ? React.cloneElement(target, {}, ...(children as React.ReactNode[]))
    : React.cloneElement(target, {}, children);
}

async function renderVdrPage(): Promise<{ page: React.ReactElement; html: string }> {
  const page = await VdrPage({ params: Promise.resolve({ orgSlug: SLUG }), searchParams: Promise.resolve({}) });
  return { page, html: renderToStaticMarkup(withoutAsync(page, ["VdrFundContent"]) as React.ReactElement) };
}

async function renderFundContent(): Promise<string> {
  const { page } = await renderVdrPage();
  const content = findElementByName(page, "VdrFundContent");
  if (!content) throw new Error("fund content not found");
  const render = content.type as (props: unknown) => Promise<React.ReactElement>;
  return renderToStaticMarkup(await render(content.props));
}

beforeEach(() => {
  mocks.listPipelineFunds.mockResolvedValue([fund]);
  mocks.getPipelineFund.mockResolvedValue(fund);
  mocks.listPipelineLpOptions.mockResolvedValue([{ id: LP, name: "Beacon Endowment" }]);
  mocks.listOrganizationMembers.mockResolvedValue([]);
  mocks.listVdrFolders.mockResolvedValue({
    items: [
      {
        id: FOLDER,
        organizationId: ORG,
        fundId: FUND,
        name: "Internal Legal Folder",
        archivedAt: null,
        rowVersion: 1,
        createdAt: TS,
        updatedAt: TS,
      },
    ],
    truncated: false,
    droppedRowCount: 0,
  });
  mocks.listVdrDocuments.mockResolvedValue({
    items: [availableA, availableB, availableC, draftMine, draftOther],
    truncated: false,
    droppedRowCount: 0,
    permissionCountsTruncated: false,
  });
  mocks.listVdrDraftVersions.mockResolvedValue({
    items: [draftVersion(DRAFT_MINE, USER), draftVersion(DRAFT_OTHER, OTHER), replacementOther],
    truncated: false,
    droppedRowCount: 0,
  });
  mocks.listActiveLpPortalLinksForOrg.mockResolvedValue({ items: [], truncated: false, droppedRowCount: 0 });
});

// -----------------------------------------------------------------------------
// External LP redirect
// -----------------------------------------------------------------------------
describe("external LP routing", () => {
  it("pure helper: only external_lp is redirected, to the portal", () => {
    expect(externalLpRedirectTarget("external_lp", SLUG)).toBe(`/app/${SLUG}/vdr`);
    for (const role of ["owner", "admin", "deal_lead"] as const) {
      expect(externalLpRedirectTarget(role, SLUG)).toBeNull();
    }
  });

  /** Every internal data reader any of these pages could call. Only the context read is allowed. */
  const INTERNAL_READERS = [
    "listOrganizationMembers",
    "listOrganizationAuditLogs",
    "listPendingInvitationsForOrg",
    "listFunds",
    "listLpInstitutions",
    "getLpInstitutionDetail",
    "listPipelineFunds",
    "getPipelineFund",
    "listPipelineLpOptions",
    "getDealDetail",
    "getFundPipelineSummary",
    "listLpDeals",
    "listFundDeals",
    "listFundCommitments",
    "listVdrFolders",
    "listVdrDocuments",
    "listVdrDocumentVersions",
    "listVdrDraftVersions",
    "getVdrDocumentDetail",
    "listVdrAccessAttempts",
    "listLpPortalLinks",
    "listActiveLpPortalLinksForOrg",
    "listLpSharedVdrDocuments",
    "listLpCommunications",
  ] as const satisfies readonly (keyof typeof mocks)[];

  const orgParams = { params: Promise.resolve({ orgSlug: SLUG }) };
  const ROUTES: [string, () => Promise<unknown>][] = [
    ["overview /app/[orgSlug]", () => WorkspaceOverviewPage({ params: Promise.resolve({ orgSlug: SLUG }) })],
    ["funds", () => FundsPage({ ...orgParams, searchParams: Promise.resolve({}) })],
    ["LP directory", () => LpDirectoryPage({ ...orgParams, searchParams: Promise.resolve({}) })],
    ["LP detail", () => LpInstitutionPage({ params: Promise.resolve({ orgSlug: SLUG, institutionId: LP }) })],
    ["pipeline", () => PipelinePage({ ...orgParams, searchParams: Promise.resolve({}) })],
    ["deal detail", () => DealDetailPage({ params: Promise.resolve({ orgSlug: SLUG, dealId: DOC_A }) })],
    ["settings/members", () => WorkspaceMembersPage({ params: Promise.resolve({ orgSlug: SLUG }) })],
    ["settings/activity", () => WorkspaceActivityPage(orgParams)],
    ["VDR document", () => VdrDocumentPage({ params: Promise.resolve({ orgSlug: SLUG, documentId: DOC_A }) })],
  ];

  it("covers all 9 internal routes", () => {
    expect(ROUTES).toHaveLength(9);
  });

  it.each(ROUTES)(
    "redirects an external LP away from the %s page before any internal data read",
    async (_name, render) => {
      mocks.getWorkspaceContextBySlug.mockResolvedValue(context("external_lp"));
      await expect(render()).rejects.toThrow(`NEXT_REDIRECT:/app/${SLUG}/vdr`);
      expect(mocks.getWorkspaceContextBySlug).toHaveBeenCalledWith(SLUG);
      for (const reader of INTERNAL_READERS) {
        expect(mocks[reader], reader).not.toHaveBeenCalled();
      }
    },
  );
});

// -----------------------------------------------------------------------------
// External LP portal
// -----------------------------------------------------------------------------
const shared: LpSharedDocumentDTO[] = [
  {
    documentId: DOC_B,
    title: "Legal Memo",
    fundId: FUND,
    fundName: "QA Test Fund I",
    versionNumber: 3,
    sizeBytes: 2_516_582,
    finalizedAt: TS,
  },
];

describe("external LP portal", () => {
  it("shows only shared documents: no folders, no internal documents, only Open PDF buttons", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("external_lp"));
    mocks.listLpSharedVdrDocuments.mockResolvedValue(shared);
    const { html } = await renderVdrPage();
    expect(VDR_PORTAL_HEADING).toBe("Shared documents");
    expect(html).toContain(">Shared documents</h1>");
    expect(html).toContain(VDR_PORTAL_SUBTITLE);
    expect(html.toLowerCase()).not.toContain("your institution");
    expect(html).toContain("Legal Memo");
    expect(html).toContain("QA Test Fund I");
    expect(html).toContain("v3");
    expect(html).toContain("2.4 MB");
    expect(html).toContain("Mar 15, 2026 UTC");
    expect(html).not.toContain("Internal Legal Folder");
    expect(html).not.toContain("Pitch Deck");
    expect(html).not.toMatch(/\b(Folder|Upload|Share|Revoke|Archive|Discard)\b|Internal only/);
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("href");
    expect((html.match(/<button/g) ?? []).length).toBe(1);
    expect(html).toContain("Open PDF");
    expect(mocks.listVdrFolders).not.toHaveBeenCalled();
    expect(mocks.listVdrDocuments).not.toHaveBeenCalled();
  });

  it("empty state is honest about both cases, claims neither and names no institution", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("external_lp"));
    mocks.listLpSharedVdrDocuments.mockResolvedValue([]);
    const { html } = await renderVdrPage();
    expect(html).toContain(">Shared documents</h1>");
    expect(html).toContain(esc(VDR_PORTAL_EMPTY_BODY));
    expect(VDR_PORTAL_EMPTY_BODY).toBe(
      "This can mean either of two things, and this page cannot tell which: an Owner or Admin has not yet linked your account to an LP institution, or your account is linked but no documents have been shared yet. If you expected documents, contact the fund's Owner or Admin.",
    );
    // Both cases are named...
    expect(html).toContain("has not yet linked your account to an LP institution");
    expect(html).toContain("your account is linked but no documents have been shared yet");
    // ...without asserting either one or assuming an institution.
    expect(html).toContain("cannot tell which");
    expect(html.toLowerCase()).not.toContain("your institution");
    expect(html).not.toMatch(/Beacon Endowment|You are linked|You are not linked/);

    const sandbox = renderToStaticMarkup(
      React.createElement(LpPortalList, { organizationId: ORG, documents: [], canOpen: false, isSandbox: true }),
    );
    expect(sandbox.toLowerCase()).not.toContain("your institution");
  });

  it("sandbox LP gets no shared list", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("external_lp", true));
    const { html } = await renderVdrPage();
    expect(mocks.listLpSharedVdrDocuments).not.toHaveBeenCalled();
    expect(html).toContain("Read-only sandbox");
  });
});

// -----------------------------------------------------------------------------
// Internal VDR role gating
// -----------------------------------------------------------------------------
describe("internal data room", () => {
  it("owner: folder management, upload, visibility badges and every draft", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    const html = await renderFundContent();
    expect(html).toContain("Create folder");
    expect(html).toContain("Rename");
    expect(html).toContain("Upload PDF");
    expect(html).toContain("Internal only");
    expect(html).toContain("Shared with 2 LPs");
    expect(html).toContain("Not shared");
    expect(html).not.toContain("at least");
    expect(html).toContain("Internal Legal Folder");
    expect(html).toContain("v3 · 2.4 MB");
    expect(html).toContain("Draft Side Letter");
    expect(html).toContain("Draft Capital Account");
    expect(html).toContain("Unfinished uploads");
    expect(html).toContain("Storage reports the file was not sent as a PDF.");
    expect(html).not.toContain("disabled in the read-only sandbox");
  });

  it("owner: a failed replacement of a published document is listed as a replacement draft", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    const html = await renderFundContent();
    expect(html).toContain("Replacement, version 4");
    expect(html).toContain("Storage reports the file is larger than 25 MB.");
    expect(html).toContain("current version is unchanged until this upload is confirmed");
    expect(html).toContain("Unfinished uploads <span class=\"tabular-nums text-muted-foreground\">(3)</span>");
  });

  it("loads drafts with ONE fund-level query, never per document", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    await renderFundContent();
    expect(mocks.listVdrDraftVersions).toHaveBeenCalledTimes(1);
    expect(mocks.listVdrDraftVersions).toHaveBeenCalledWith(ORG, FUND);
    expect(mocks.listVdrDocumentVersions).not.toHaveBeenCalled();
  });

  it("shows lower-bound share counts and a warning when grant counts were truncated", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.listVdrDocuments.mockResolvedValue({
      items: [availableA, availableB, availableC],
      truncated: false,
      droppedRowCount: 0,
      permissionCountsTruncated: true,
    });
    const html = await renderFundContent();
    expect(html).toContain("Shared with at least 2 LPs");
    expect(html).toContain("Share count incomplete");
    expect(html).not.toContain("Not shared");
    expect(html).toContain("share counts above are minimums");
    expect(html).toContain("Internal only");
  });

  it("keeps the truncated and dropped notices for draft versions", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("deal_lead"));
    mocks.listVdrDraftVersions.mockResolvedValue({ items: [], truncated: true, droppedRowCount: 2 });
    const html = await renderFundContent();
    expect(html).toContain("Showing the newest 0 unfinished uploads");
    expect(html).toContain("2 unfinished upload record(s) failed validation");
  });

  it("deal lead: uploads, no folder management, only their own drafts", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("deal_lead"));
    const html = await renderFundContent();
    expect(html).toContain("Upload PDF");
    expect(html).not.toContain("Create folder");
    expect(html).not.toContain("Rename");
    expect(html).toContain("Your unfinished uploads");
    expect(html).toContain("Draft Side Letter");
    expect(html).not.toContain("Draft Capital Account");
    expect(html).not.toContain("Replacement, version 4");
  });

  it("sandbox: read-only (no upload, folders or discards; Open PDF disabled with a reason)", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner", true));
    const { html: header } = await renderVdrPage();
    expect(header).toContain("Read-only sandbox");
    const html = await renderFundContent();
    expect(html).not.toContain("Upload PDF");
    expect(html).not.toContain("Create folder");
    expect(html).not.toContain(">Discard<");
    expect(html).toContain("Opening documents is disabled in the read-only sandbox.");
  });

  it("shows the empty state with an upload CTA when the fund has no documents", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("admin"));
    mocks.listVdrDocuments.mockResolvedValue({
      items: [],
      truncated: false,
      droppedRowCount: 0,
      permissionCountsTruncated: false,
    });
    mocks.listVdrDraftVersions.mockResolvedValue({ items: [], truncated: false, droppedRowCount: 0 });
    const html = await renderFundContent();
    expect(html).toContain("No documents in QA Test Fund I yet");
    expect(html).not.toContain("Unfinished uploads");
    expect(html).toContain("Upload the first PDF");
  });
});

// -----------------------------------------------------------------------------
// Document detail
// -----------------------------------------------------------------------------
describe("document detail", () => {
  function detail(internalOnly: boolean): unknown {
    return {
      document: { ...availableB, internalOnly },
      versions: {
        items: [
          version({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02", documentId: DOC_B, versionNumber: 3 }),
          version({
            id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee05",
            documentId: DOC_B,
            versionNumber: 4,
            status: "failed",
            effectiveStatus: "failed",
            failureReason: "too_large",
            finalizedAt: null,
            sizeBytes: null,
          }),
        ],
        truncated: false,
        droppedRowCount: 0,
      },
      permissions: {
        items: internalOnly
          ? []
          : [
              {
                id: "77777777-7777-4777-8777-777777777777",
                organizationId: ORG,
                documentId: DOC_B,
                lpInstitutionId: LP,
                grantedBy: USER,
                grantedAt: TS,
                revokedAt: null,
                revokeReason: null,
                lpInstitutionName: "Beacon Endowment",
              },
            ],
        truncated: false,
        droppedRowCount: 0,
      },
    };
  }

  async function renderDetail(): Promise<string> {
    const page = await VdrDocumentPage({ params: Promise.resolve({ orgSlug: SLUG, documentId: DOC_B }) });
    return renderToStaticMarkup(withoutAsync(page, ["AccessHistorySection"]) as React.ReactElement);
  }

  it("owner: manage controls, share count and warning copy", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.getVdrDocumentDetail.mockResolvedValue(detail(false));
    const html = await renderDetail();
    expect(html).toContain("Shared with 1 LP");
    expect(html).toContain("Manage document");
    expect(html).toContain("Turn on Internal only");
    expect(html).toContain(esc(VDR_INTERNAL_ONLY_WARNING));
    expect(html).toContain("Replace version");
    expect(html).toContain("Archive document");
    expect(html).toContain("Beacon Endowment");
    expect(html).toContain("Revoke");
    expect(html).toContain("Storage reports the file is larger than 25 MB.");
    expect(html).toContain(">Discard<");
  });

  it("owner: share is disabled with a reason for an internal-only document", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.getVdrDocumentDetail.mockResolvedValue(detail(true));
    const html = await renderDetail();
    expect(html).toContain("Turn off Internal only before sharing it with LPs.");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>.*?<span>Share<\/span>/);
  });

  it("deal lead: read-only sharing, no manage controls", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("deal_lead"));
    mocks.getVdrDocumentDetail.mockResolvedValue(detail(false));
    const html = await renderDetail();
    expect(html).not.toContain("Manage document");
    expect(html).not.toContain("Replace version");
    expect(html).not.toContain("Share with LP institution");
    expect(html).not.toContain("Revoke access");
    expect(html).toContain("managed by an Owner or Admin");
    expect(mocks.listPipelineLpOptions).not.toHaveBeenCalled();
  });

  it("sandbox owner: no manage section and no share form", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner", true));
    mocks.getVdrDocumentDetail.mockResolvedValue(detail(false));
    const html = await renderDetail();
    expect(html).not.toContain("Manage document");
    expect(html).not.toContain("Share with LP institution");
    expect(html).toContain("Read-only sandbox");
  });

  it("is not found for a discarded document", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    const discarded = detail(false) as { document: VdrDocumentDTO };
    mocks.getVdrDocumentDetail.mockResolvedValue({ ...discarded, document: { ...discarded.document, discardedAt: TS } });
    await expect(renderDetail()).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

// -----------------------------------------------------------------------------
// Access history labels and internal-only warning
// -----------------------------------------------------------------------------
describe("access history", () => {
  const base: Omit<VdrAccessAttemptDTO, "attemptId" | "outcome" | "expiresAt" | "errorCode"> = {
    documentId: DOC_B,
    versionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02",
    actorUserId: USER,
    lpInstitutionId: LP,
    authorizedAt: TS,
  };
  const attempts: VdrAccessAttemptDTO[] = [
    { ...base, attemptId: "a0000000-0000-4000-8000-000000000001", outcome: "signed", expiresAt: "2026-03-15T14:31:00Z", errorCode: null },
    { ...base, attemptId: "a0000000-0000-4000-8000-000000000002", outcome: "sign_failed", expiresAt: null, errorCode: "storage_error" },
    { ...base, attemptId: "a0000000-0000-4000-8000-000000000003", outcome: "unresolved", expiresAt: null, errorCode: null, lpInstitutionId: null },
  ];

  it("uses only the honest labels with the UTC expiry", () => {
    const html = renderToStaticMarkup(
      React.createElement(AccessHistory, {
        attempts,
        truncated: true,
        droppedRowCount: 2,
        actorNames: new Map([[USER, "Avery Quinn (avery@alderbrook.example)"]]),
        institutionNames: new Map([[LP, "Beacon Endowment"]]),
      }),
    );
    expect(html).toContain("Access link issued");
    expect(html).toContain("Link token expires Mar 15, 2026, 14:31 UTC");
    expect(html).toContain("Link signing failed");
    expect(html).toContain("Authorized (signing outcome unknown)");
    expect(html).toContain("Internal team");
    expect(html).toContain("Beacon Endowment");
    expect(html).toContain("Showing the most recent link requests only");
    expect(html).toContain("could not be reported reliably");
    for (const word of VDR_FORBIDDEN_ACCESS_WORDS) {
      expect(html.toLowerCase()).not.toContain(word.toLowerCase());
    }
    expect(html).not.toContain("storage_error");
  });

  it("shows an empty state and a load-failure warning", () => {
    const html = renderToStaticMarkup(
      React.createElement(AccessHistory, {
        attempts: [],
        truncated: false,
        droppedRowCount: 0,
        actorNames: new Map(),
        institutionNames: new Map(),
        loadFailed: true,
      }),
    );
    expect(html).toContain("could not be loaded");
    expect(html).not.toContain("No access links have been requested");
  });

  it("internal-only toggle shows the exact warning", () => {
    const html = renderToStaticMarkup(
      React.createElement(InternalOnlyToggle, {
        organizationId: ORG,
        documentId: DOC_B,
        internalOnly: false,
        rowVersion: 2,
        activeGrantCount: 3,
      }),
    );
    expect(html).toContain(
      "Turning this on revokes every active LP grant. Turning it off later will NOT restore them — you must share again.",
    );
    expect(html).toContain("Turn on Internal only");
  });
});

// -----------------------------------------------------------------------------
// LP detail: Portal access section
// -----------------------------------------------------------------------------
describe("portal access section", () => {
  const members = [
    { id: "m0000000-0000-4000-8000-000000000001", userId: USER, role: "owner", status: "active", displayName: "Avery Quinn", email: "avery@alderbrook.example" },
    { id: "m0000000-0000-4000-8000-000000000002", userId: OTHER, role: "external_lp", status: "active", displayName: null, email: "lp.one@beacon.example" },
    { id: "m0000000-0000-4000-8000-000000000003", userId: "44444444-4444-4444-8444-444444444444", role: "external_lp", status: "active", displayName: null, email: "lp.two@beacon.example" },
    { id: "m0000000-0000-4000-8000-000000000004", userId: "55555555-5555-4555-8555-555555555555", role: "external_lp", status: "suspended", displayName: null, email: "lp.three@beacon.example" },
  ];
  const activeLink = {
    id: "l0000000-0000-4000-8000-000000000001",
    organizationId: ORG,
    membershipId: "m0000000-0000-4000-8000-000000000002",
    userId: OTHER,
    lpInstitutionId: LP,
    grantedBy: USER,
    grantedAt: TS,
    revokedAt: null,
    revokeReason: null,
  };

  /** lp.four is actively linked to a DIFFERENT institution (org-wide reader only). */
  const elsewhereMember = {
    id: "m0000000-0000-4000-8000-000000000005",
    userId: "66666666-6666-4666-8666-666666666666",
    role: "external_lp",
    status: "active",
    displayName: null,
    email: "lp.four@kestrel.example",
  };
  const elsewhereLink = {
    id: "l0000000-0000-4000-8000-000000000002",
    membershipId: elsewhereMember.id,
    userId: elsewhereMember.userId,
    lpInstitutionId: "77777777-7777-4777-8777-000000000099",
  };

  it("eligible = active external LP members not already linked here", () => {
    const eligible = eligiblePortalMembers(members, [activeLink]);
    expect(eligible.map((member) => member.email)).toEqual(["lp.two@beacon.example"]);
  });

  it("is hidden for a deal lead", async () => {
    const element = await PortalAccessSection({
      organizationId: ORG,
      institutionId: LP,
      institutionArchived: false,
      role: "deal_lead",
      isSandbox: false,
    });
    expect(element).toBeNull();
    expect(mocks.listLpPortalLinks).not.toHaveBeenCalled();
  });

  it("owner sees links, the explicit-linking copy and the member selector", async () => {
    mocks.listLpPortalLinks.mockResolvedValue({ items: [activeLink], truncated: false, droppedRowCount: 0 });
    mocks.listOrganizationMembers.mockResolvedValue(members);
    const element = await PortalAccessSection({
      organizationId: ORG,
      institutionId: LP,
      institutionArchived: false,
      role: "owner",
      isSandbox: false,
    });
    const html = renderToStaticMarkup(element as React.ReactElement);
    expect(mocks.listActiveLpPortalLinksForOrg).toHaveBeenCalledWith(ORG);
    expect(html).toContain(VDR_PORTAL_LINK_NOTE);
    expect(html).toContain("lp.one@beacon.example");
    expect(html).toContain("Revoke");
    expect(html).toContain("Link member");
    expect(html).toContain(">lp.two@beacon.example</option>");
    expect(html).not.toContain(">lp.one@beacon.example</option>");
    expect(html).not.toContain("lp.three@beacon.example");
  });

  it("excludes members actively linked to ANY institution in the org", async () => {
    mocks.listLpPortalLinks.mockResolvedValue({ items: [activeLink], truncated: false, droppedRowCount: 0 });
    mocks.listOrganizationMembers.mockResolvedValue([...members, elsewhereMember]);
    mocks.listActiveLpPortalLinksForOrg.mockResolvedValue({
      items: [{ id: activeLink.id, membershipId: activeLink.membershipId, userId: OTHER, lpInstitutionId: LP }, elsewhereLink],
      truncated: false,
      droppedRowCount: 0,
    });
    const element = await PortalAccessSection({
      organizationId: ORG,
      institutionId: LP,
      institutionArchived: false,
      role: "owner",
      isSandbox: false,
    });
    const html = renderToStaticMarkup(element as React.ReactElement);
    expect(html).not.toContain("lp.four@kestrel.example");
    expect(html).toContain(">lp.two@beacon.example</option>");
    expect(html).toContain("without a link to any institution");
    expect(html).not.toContain("will be refused");
  });

  it("keeps the ALREADY_LINKED hint when the org-wide link list is truncated", async () => {
    mocks.listLpPortalLinks.mockResolvedValue({ items: [], truncated: false, droppedRowCount: 0 });
    mocks.listOrganizationMembers.mockResolvedValue([...members, elsewhereMember]);
    mocks.listActiveLpPortalLinksForOrg.mockResolvedValue({ items: [], truncated: true, droppedRowCount: 0 });
    const element = await PortalAccessSection({
      organizationId: ORG,
      institutionId: LP,
      institutionArchived: false,
      role: "admin",
      isSandbox: false,
    });
    const html = renderToStaticMarkup(element as React.ReactElement);
    expect(html).toContain("Not every existing link could be checked");
    expect(html).toContain("will be refused");
  });

  it("sandbox owner gets a read-only notice and no controls", async () => {
    mocks.listLpPortalLinks.mockResolvedValue({ items: [activeLink], truncated: false, droppedRowCount: 0 });
    mocks.listOrganizationMembers.mockResolvedValue(members);
    const element = await PortalAccessSection({
      organizationId: ORG,
      institutionId: LP,
      institutionArchived: false,
      role: "admin",
      isSandbox: true,
    });
    const html = renderToStaticMarkup(element as React.ReactElement);
    expect(html).toContain("Read-only sandbox");
    expect(html).not.toContain("Link member");
    expect(html).not.toContain("Revoke");
  });
});
