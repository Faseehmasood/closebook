import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreateServerSupabaseClient, mockGetUser } = vi.hoisted(() => ({
  mockCreateServerSupabaseClient: vi.fn(),
  mockGetUser: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mockCreateServerSupabaseClient }));

import {
  ACTIVE_LP_PORTAL_LINK_COLUMNS,
  mapActiveLpPortalLinkRow,
  VDR_ACTIVE_PERMISSION_COUNT_COLUMNS,
  VDR_DOCUMENT_COLUMNS,
  VDR_DOCUMENT_LIST_COLUMNS,
  VDR_DRAFT_VERSION_COLUMNS,
  VDR_VERSION_COLUMNS,
} from "@/lib/schemas/vdr";
import {
  listActiveLpPortalLinksForOrg,
  listVdrDocuments,
  listVdrDraftVersions,
  VDR_ACTIVE_LINKS_LIMIT,
  VDR_DOCUMENTS_LIMIT,
  VDR_DRAFT_VERSIONS_LIMIT,
  VDR_PERMISSION_COUNT_MAX_ROWS,
} from "@/lib/services/vdr";

/** Fictitious fixtures (Redwood Crest Capital workspace; Solstice Municipal Pension, Borealis University Endowment LPs). */
const USER = "11111111-1111-4111-8111-111111111103";
const ORG = "22222222-2222-4222-8222-222222222204";
const OTHER_ORG = "22222222-2222-4222-8222-222222222299";
const FUND = "66666666-6666-4666-8666-000000000001";
const OTHER_FUND = "66666666-6666-4666-8666-000000000002";
const LP_A = "77777777-7777-4777-8777-000000000001";
const LP_B = "77777777-7777-4777-8777-000000000002";
const TS = "2026-12-10T10:00:00.000+00:00";

const docId = (n: number): string => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const verId = (n: number): string => `45454545-4545-4545-8545-${String(n).padStart(12, "0")}`;
const linkId = (n: number): string => `88888888-8888-4888-8888-${String(n).padStart(12, "0")}`;
const memberId = (n: number): string => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
const userId = (n: number): string => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;

function documentRow(n: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: docId(n),
    organization_id: ORG,
    fund_id: FUND,
    folder_id: null,
    title: `Solstice Data Pack ${n}`,
    internal_only: false,
    current_version_id: null,
    archived_at: null,
    discarded_at: null,
    row_version: 1,
    created_by: USER,
    created_at: TS,
    updated_at: TS,
    ...overrides,
  };
}

function versionRow(n: number, doc: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: verId(n),
    organization_id: ORG,
    document_id: docId(doc),
    version_number: 1,
    original_filename: "redwood-crest-ppm.pdf",
    declared_size_bytes: 2048,
    status: "pending",
    uploaded_by: USER,
    upload_expires_at: "2999-01-01T00:00:00.000+00:00",
    finalized_at: null,
    size_bytes: null,
    failure_reason: null,
    created_at: TS,
    ...overrides,
  };
}

function draftRow(
  n: number,
  doc: number,
  overrides: Record<string, unknown> = {},
  parent: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...versionRow(n, doc, overrides),
    vdr_documents: { id: docId(doc), fund_id: FUND, archived_at: null, discarded_at: null, ...parent },
  };
}

function linkRow(n: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: linkId(n), membership_id: memberId(n), user_id: userId(n), lp_institution_id: LP_A, ...overrides };
}

// -----------------------------------------------------------------------------
// Mocked cookie-bound client: records every builder call, serves queued responses.
// -----------------------------------------------------------------------------
interface Call {
  table: string;
  method: string;
  args: unknown[];
}
interface FakeResponse {
  data?: unknown;
  error?: { message: string } | null;
}
let calls: Call[] = [];
let responses: FakeResponse[] = [];
let fromCount = 0;

function fakeFrom(table: string): unknown {
  fromCount += 1;
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "is", "order", "limit"]) {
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
const callsOn = (table: string, method: string): unknown[][] =>
  calls.filter((c) => c.table === table && c.method === method).map((c) => c.args);

beforeEach(() => {
  calls = [];
  responses = [];
  fromCount = 0;
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_redwood_crest_public_key_001";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  mockGetUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
  mockCreateServerSupabaseClient.mockResolvedValue({ auth: { getUser: mockGetUser }, from: fakeFrom });
});

// -----------------------------------------------------------------------------
// 1. listVdrDocuments: activePermissionCount
// -----------------------------------------------------------------------------
const grantRow = (doc: number, fund: string = FUND): Record<string, unknown> => ({
  document_id: docId(doc),
  vdr_documents: { fund_id: fund },
});
const availableVersion = (n: number, doc: number): Record<string, unknown> =>
  versionRow(n, doc, { status: "available", finalized_at: TS, size_bytes: 2048 });

describe("listVdrDocuments activePermissionCount", () => {
  it("counts active grants with ONE fund-scoped, org-scoped, non-revoked query (no id list)", async () => {
    responses = [
      { data: [documentRow(1), documentRow(2), documentRow(3)] },
      { data: [grantRow(1), grantRow(1), grantRow(3)] },
    ];
    const list = await listVdrDocuments(ORG, FUND);

    // Documents query (current version embedded) + one permissions query; never one per document.
    expect(fromCount).toBe(2);
    expect(calls.filter((c) => c.table === "vdr_permissions" && c.method === "select")).toHaveLength(1);
    expect(callsOn("vdr_documents", "select")).toEqual([[VDR_DOCUMENT_LIST_COLUMNS]]);
    expect(callsOn("vdr_permissions", "select")).toEqual([[VDR_ACTIVE_PERMISSION_COUNT_COLUMNS]]);
    expect(callsOn("vdr_permissions", "eq")).toEqual([
      ["organization_id", ORG],
      ["vdr_documents.fund_id", FUND],
    ]);
    expect(calls.filter((c) => c.method === "in")).toEqual([]);
    expect(callsOn("vdr_permissions", "is")).toEqual([["revoked_at", null]]);
    expect(callsOn("vdr_permissions", "limit")).toEqual([[VDR_PERMISSION_COUNT_MAX_ROWS]]);

    expect(list.items.map((d) => [d.id, d.activePermissionCount])).toEqual([
      [docId(1), 2],
      [docId(2), 0],
      [docId(3), 1],
    ]);
    expect(list.permissionCountsTruncated).toBe(false);
    expect(list.truncated).toBe(false);
    expect(list.droppedRowCount).toBe(0);
  });

  it("select strings use the exact FK constraint names from the VDR migration", () => {
    expect(VDR_DOCUMENT_LIST_COLUMNS).toBe(
      `${VDR_DOCUMENT_COLUMNS}, current_version:vdr_document_versions!vdr_documents_current_version_fk(${VDR_VERSION_COLUMNS})`,
    );
    expect(VDR_ACTIVE_PERMISSION_COUNT_COLUMNS).toBe(
      "document_id, vdr_documents!vdr_permissions_document_fk!inner(fund_id)",
    );
    const sql = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/20261210000001_vdr.sql"),
      "utf8",
    );
    const selects = [VDR_DOCUMENT_LIST_COLUMNS, VDR_ACTIVE_PERMISSION_COUNT_COLUMNS, VDR_DRAFT_VERSION_COLUMNS];
    const hints = selects.flatMap((s) => [...s.matchAll(/!([a-z_]+_fk)\b/g)].map((m) => m[1]!));
    expect(hints).toEqual([
      "vdr_documents_current_version_fk",
      "vdr_permissions_document_fk",
      "vdr_document_versions_document_fk",
    ]);
    // Direction: documents -> versions, permissions -> documents, versions -> documents.
    expect(sql).toMatch(
      /ALTER TABLE public\.vdr_documents\s+ADD CONSTRAINT vdr_documents_current_version_fk\s+FOREIGN KEY \(organization_id, current_version_id, id\)\s+REFERENCES public\.vdr_document_versions/,
    );
    expect(sql).toMatch(
      /CONSTRAINT vdr_permissions_document_fk FOREIGN KEY \(organization_id, document_id\)\s+REFERENCES public\.vdr_documents/,
    );
    expect(sql).toMatch(
      /CONSTRAINT vdr_document_versions_document_fk FOREIGN KEY \(organization_id, document_id\)\s+REFERENCES public\.vdr_documents/,
    );
  });

  it("maps the embedded current version with no extra query", async () => {
    responses = [
      {
        data: [
          { ...documentRow(1, { current_version_id: verId(1) }), current_version: availableVersion(1, 1) },
          { ...documentRow(2), current_version: null },
        ],
      },
      { data: [grantRow(1)] },
    ];
    const list = await listVdrDocuments(ORG, FUND);
    expect(fromCount).toBe(2);
    expect(callsOn("vdr_document_versions", "select")).toEqual([]);
    expect(list.items[0]).toMatchObject({
      id: docId(1),
      currentVersion: { id: verId(1), status: "available", documentId: docId(1) },
      activePermissionCount: 1,
    });
    expect(list.items[1]).toMatchObject({ id: docId(2), currentVersion: null, activePermissionCount: 0 });
    expect(list.droppedRowCount).toBe(0);
  });

  it("drops an embedded version that is not this document's current version, or is malformed", async () => {
    responses = [
      {
        data: [
          // Points at version 1 but the embed is version 2.
          { ...documentRow(1, { current_version_id: verId(1) }), current_version: availableVersion(2, 1) },
          // Embed belongs to a different document.
          { ...documentRow(2, { current_version_id: verId(3) }), current_version: availableVersion(3, 9) },
          // Malformed embed.
          { ...documentRow(3, { current_version_id: verId(4) }), current_version: { id: verId(4) } },
        ],
      },
      { data: [] },
    ];
    const list = await listVdrDocuments(ORG, FUND);
    expect(list.items.map((d) => d.currentVersion)).toEqual([null, null, null]);
    expect(list.items).toHaveLength(3);
  });

  it("skips the permissions query when there are no documents", async () => {
    responses = [{ data: [] }];
    expect(await listVdrDocuments(ORG, FUND)).toEqual({
      items: [],
      truncated: false,
      droppedRowCount: 0,
      permissionCountsTruncated: false,
    });
    expect(fromCount).toBe(1);
  });

  it("only counts documents on the returned page and ignores malformed or other-fund grant rows", async () => {
    const docs = Array.from({ length: VDR_DOCUMENTS_LIMIT + 1 }, (_, i) => documentRow(i + 1));
    responses = [
      { data: docs },
      {
        data: [
          grantRow(1),
          grantRow(VDR_DOCUMENTS_LIMIT + 1), // the document past the page
          grantRow(2, OTHER_FUND), // embed re-check
          { document_id: docId(3) }, // missing embed
          { document_id: "nope", vdr_documents: { fund_id: FUND } },
          null,
          {},
        ],
      },
    ];
    const list = await listVdrDocuments(ORG, FUND);
    expect(list.truncated).toBe(true);
    expect(list.items).toHaveLength(VDR_DOCUMENTS_LIMIT);
    // The query shape does not depend on the page size.
    expect(calls.filter((c) => c.method === "in")).toEqual([]);
    expect(JSON.stringify(calls).length).toBeLessThan(2000);
    expect(list.items[0]!.activePermissionCount).toBe(1);
    expect(list.items.slice(1).every((d) => d.activePermissionCount === 0)).toBe(true);
    expect(list.items.some((d) => d.id === docId(VDR_DOCUMENTS_LIMIT + 1))).toBe(false);
    expect(list.permissionCountsTruncated).toBe(false);
  });

  it("flags permissionCountsTruncated when the grant fetch reaches its bound", async () => {
    const perms = Array.from({ length: VDR_PERMISSION_COUNT_MAX_ROWS }, () => grantRow(1));
    responses = [{ data: [documentRow(1)] }, { data: perms }];
    const list = await listVdrDocuments(ORG, FUND);
    expect(list.permissionCountsTruncated).toBe(true);
    expect(list.items[0]!.activePermissionCount).toBe(VDR_PERMISSION_COUNT_MAX_ROWS);
  });

  it("flags permissionCountsTruncated even when the bound is used up by grants of off-page documents", async () => {
    const perms = Array.from({ length: VDR_PERMISSION_COUNT_MAX_ROWS }, () => grantRow(999));
    responses = [{ data: [documentRow(1)] }, { data: perms }];
    const list = await listVdrDocuments(ORG, FUND);
    expect(list.items[0]!.activePermissionCount).toBe(0);
    expect(list.permissionCountsTruncated).toBe(true);
  });

  it("throws the generic documents error when the permissions query fails", async () => {
    responses = [{ data: [documentRow(1)] }, { error: { message: 'permission denied for table "vdr_permissions"' } }];
    await expect(listVdrDocuments(ORG, FUND)).rejects.toThrow(/^Unable to load documents\.$/);
  });
});

// -----------------------------------------------------------------------------
// 2. listVdrDraftVersions
// -----------------------------------------------------------------------------
describe("listVdrDraftVersions", () => {
  it("one bounded query with an !inner parent-document embed filtered by fund, archive and discard", async () => {
    responses = [{ data: [draftRow(1, 1), draftRow(2, 2, { status: "failed", failure_reason: "too_large" })] }];
    const result = await listVdrDraftVersions(ORG, FUND);

    expect(fromCount).toBe(1);
    expect(calls.every((c) => c.table === "vdr_document_versions")).toBe(true);
    expect(callsOn("vdr_document_versions", "select")).toEqual([[VDR_DRAFT_VERSION_COLUMNS]]);
    expect(VDR_DRAFT_VERSION_COLUMNS).toContain("vdr_documents!vdr_document_versions_document_fk!inner(");
    expect(VDR_DRAFT_VERSION_COLUMNS).not.toContain("*");
    expect(VDR_DRAFT_VERSION_COLUMNS).not.toContain("storage_path");
    expect(callsOn("vdr_document_versions", "eq")).toEqual([
      ["organization_id", ORG],
      ["vdr_documents.fund_id", FUND],
    ]);
    expect(callsOn("vdr_document_versions", "in")).toEqual([["status", ["pending", "failed", "discarding"]]]);
    expect(callsOn("vdr_document_versions", "is")).toEqual([
      ["vdr_documents.archived_at", null],
      ["vdr_documents.discarded_at", null],
    ]);
    expect(callsOn("vdr_document_versions", "order")).toEqual([
      ["created_at", { ascending: false }],
      ["id", { ascending: true }],
    ]);
    expect(callsOn("vdr_document_versions", "limit")).toEqual([[VDR_DRAFT_VERSIONS_LIMIT + 1]]);

    expect(result.items.map((v) => [v.id, v.status, v.effectiveStatus])).toEqual([
      [verId(1), "pending", "pending"],
      [verId(2), "failed", "failed"],
    ]);
    // The embed is not leaked into the DTO.
    expect(result.items[0]).not.toHaveProperty("vdr_documents");
    expect(result).toMatchObject({ truncated: false, droppedRowCount: 0 });
  });

  it("maps a pending version past its upload window to effectiveStatus 'expired'; keeps 'discarding'", async () => {
    responses = [
      {
        data: [
          draftRow(1, 1, { upload_expires_at: "2020-01-01T00:00:00.000+00:00", created_at: "2019-12-31T23:00:00.000+00:00" }),
          draftRow(2, 1, { status: "discarding", version_number: 2 }),
        ],
      },
    ];
    const result = await listVdrDraftVersions(ORG, FUND);
    expect(result.items.map((v) => [v.status, v.effectiveStatus])).toEqual([
      ["pending", "expired"],
      ["discarding", "discarding"],
    ]);
  });

  it("drops (and counts) rows whose embed or status does not match the requested draft scope", async () => {
    responses = [
      {
        data: [
          draftRow(1, 1, {}, { fund_id: OTHER_FUND }),
          draftRow(2, 2, {}, { archived_at: TS }),
          draftRow(3, 3, {}, { discarded_at: TS }),
          draftRow(4, 4, {}, { id: docId(99) }),
          draftRow(5, 5, { status: "available", finalized_at: TS, size_bytes: 10 }),
          draftRow(6, 6, { status: "discarded", failure_reason: "discarded" }),
          draftRow(7, 7, { organization_id: OTHER_ORG }),
          versionRow(8, 8), // no embed
          { ...versionRow(9, 9), vdr_documents: null },
          null,
          draftRow(10, 10),
        ],
      },
    ];
    const result = await listVdrDraftVersions(ORG, FUND);
    expect(result.items.map((v) => v.id)).toEqual([verId(10)]);
    expect(result.droppedRowCount).toBe(10);
    expect(result.truncated).toBe(false);
  });

  it("bounds the result at the limit and flags truncation", async () => {
    const rows = Array.from({ length: VDR_DRAFT_VERSIONS_LIMIT + 1 }, (_, i) => draftRow(i + 1, i + 1));
    responses = [{ data: rows }];
    const result = await listVdrDraftVersions(ORG, FUND);
    expect(result.items).toHaveLength(VDR_DRAFT_VERSIONS_LIMIT);
    expect(result.truncated).toBe(true);
    expect(result.droppedRowCount).toBe(0);
  });

  it("is null-safe on a null payload and throws a generic error on failure", async () => {
    responses = [{ data: null }, { error: { message: 'relation "vdr_document_versions" secret detail' } }];
    expect(await listVdrDraftVersions(ORG, FUND)).toEqual({ items: [], truncated: false, droppedRowCount: 0 });
    await expect(listVdrDraftVersions(ORG, FUND)).rejects.toThrow(/^Unable to load draft versions\.$/);
  });

  it("returns empty without querying for invalid ids or no session", async () => {
    expect(await listVdrDraftVersions("bad", FUND)).toEqual({ items: [], truncated: false, droppedRowCount: 0 });
    expect(await listVdrDraftVersions(ORG, "bad")).toEqual({ items: [], truncated: false, droppedRowCount: 0 });
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await listVdrDraftVersions(ORG, FUND)).toEqual({ items: [], truncated: false, droppedRowCount: 0 });
    expect(calls).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// 3. listActiveLpPortalLinksForOrg
// -----------------------------------------------------------------------------
describe("listActiveLpPortalLinksForOrg", () => {
  it("one bounded, org-scoped query for active links only, minimal columns", async () => {
    responses = [{ data: [linkRow(1), linkRow(2, { lp_institution_id: LP_B })] }];
    const result = await listActiveLpPortalLinksForOrg(ORG);

    expect(fromCount).toBe(1);
    expect(calls.every((c) => c.table === "lp_portal_access")).toBe(true);
    expect(callsOn("lp_portal_access", "select")).toEqual([[ACTIVE_LP_PORTAL_LINK_COLUMNS]]);
    expect(ACTIVE_LP_PORTAL_LINK_COLUMNS).toBe("id, membership_id, user_id, lp_institution_id");
    expect(callsOn("lp_portal_access", "eq")).toEqual([["organization_id", ORG]]);
    expect(callsOn("lp_portal_access", "is")).toEqual([["revoked_at", null]]);
    expect(callsOn("lp_portal_access", "order")).toEqual([
      ["granted_at", { ascending: true }],
      ["id", { ascending: true }],
    ]);
    expect(callsOn("lp_portal_access", "limit")).toEqual([[VDR_ACTIVE_LINKS_LIMIT + 1]]);

    expect(result).toEqual({
      items: [
        { id: linkId(1), membershipId: memberId(1), userId: userId(1), lpInstitutionId: LP_A },
        { id: linkId(2), membershipId: memberId(2), userId: userId(2), lpInstitutionId: LP_B },
      ],
      truncated: false,
      droppedRowCount: 0,
    });
  });

  it("bounds the result, flags truncation and counts malformed rows", async () => {
    const rows: unknown[] = Array.from({ length: VDR_ACTIVE_LINKS_LIMIT + 1 }, (_, i) => linkRow(i + 1));
    rows[0] = { ...linkRow(1), user_id: "not-a-uuid" };
    responses = [{ data: rows }];
    const result = await listActiveLpPortalLinksForOrg(ORG);
    expect(result.items).toHaveLength(VDR_ACTIVE_LINKS_LIMIT - 1);
    expect(result.truncated).toBe(true);
    expect(result.droppedRowCount).toBe(1);
  });

  it("mapper rejects rows missing required ids", () => {
    expect(mapActiveLpPortalLinkRow(linkRow(1))).toEqual({
      id: linkId(1),
      membershipId: memberId(1),
      userId: userId(1),
      lpInstitutionId: LP_A,
    });
    expect(mapActiveLpPortalLinkRow({ ...linkRow(1), membership_id: null })).toBeNull();
    expect(mapActiveLpPortalLinkRow(null)).toBeNull();
  });

  it("throws a generic error on failure and returns empty for invalid org or no session", async () => {
    responses = [{ error: { message: "permission denied for table lp_portal_access" } }];
    await expect(listActiveLpPortalLinksForOrg(ORG)).rejects.toThrow(/^Unable to load portal access\.$/);

    calls = [];
    expect(await listActiveLpPortalLinksForOrg("bad")).toEqual({ items: [], truncated: false, droppedRowCount: 0 });
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await listActiveLpPortalLinksForOrg(ORG)).toEqual({ items: [], truncated: false, droppedRowCount: 0 });
    expect(calls).toEqual([]);
  });
});
