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

import { createFundAction, updateFundAction } from "@/actions/funds";
import {
  createLpContactAction,
  createLpInstitutionAction,
  deleteLpContactAction,
  setLpContactArchivedAction,
  setLpInstitutionArchivedAction,
  updateLpContactAction,
} from "@/actions/lp-crm";
import { parseLpDirectoryQuery } from "@/lib/schemas/crm";
import { mapCrmDatabaseError } from "@/lib/services/crm-mutations";
import { listFunds } from "@/lib/services/funds";
import { getLpInstitutionDetail, listLpInstitutions } from "@/lib/services/lp-directory";

const USER_ID = "11111111-1111-4111-8111-111111111103";
const ORG_ID = "22222222-2222-4222-8222-222222222204";
const ID = "77777777-7777-4777-8777-000000000001";
const EMAIL = "avery.stone@yarrow.example";

interface FakeResponse {
  data?: unknown;
  error?: { code?: string; message?: string; details?: string } | null;
  count?: number | null;
}

interface Call {
  table: string;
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

/** Chainable PostgREST stand-in: records every builder call, resolves queued responses. */
function fakeFrom(table: string): unknown {
  const builder: Record<string, unknown> = {};
  for (const method of [
    "select", "insert", "update", "delete", "eq", "is", "ilike", "overlaps", "in",
    "lte", "gte", "order", "range", "limit",
  ]) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ table, method, args });
      return builder;
    };
  }
  builder["maybeSingle"] = () => Promise.resolve(nextResponse());
  builder["then"] = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve().then(nextResponse).then(resolve, reject);
  return builder;
}

const argsOf = (method: string): unknown[][] =>
  calls.filter((c) => c.method === method).map((c) => c.args);

const institutionRow = {
  id: ID,
  organization_id: ORG_ID,
  name: "Yarrow Trust",
  institution_type: "bank",
  country_code: null,
  mandate_strategies: ["buyout"],
  check_size_currency: null,
  check_size_min_cents: null,
  check_size_max_cents: null,
  archived_at: null,
  row_version: 2,
  created_at: "2026-02-02T09:00:00.123456+00:00",
  updated_at: "2026-02-02T09:00:00+00:00",
};

const contactRow = {
  id: ID,
  organization_id: ORG_ID,
  lp_institution_id: ID,
  full_name: "Avery Stone",
  title: null,
  email: EMAIL,
  phone: null,
  is_primary: false,
  archived_at: null,
  row_version: 1,
  created_at: "2026-02-02T09:00:00+00:00",
  updated_at: "2026-02-02T09:00:00+00:00",
};

const fundRow = {
  id: ID,
  organization_id: ORG_ID,
  name: "Yarrow Fund",
  strategy: "buyout",
  vintage_year: 2026,
  currency: "USD",
  target_size_cents: 25_000_000_000,
  hard_cap_cents: null,
  status: "raising",
  row_version: 4,
  created_at: "2026-02-02T09:00:00+00:00",
  updated_at: "2026-02-02T09:00:00+00:00",
};

const fundUpdate = {
  organizationId: ORG_ID,
  fundId: ID,
  expectedRowVersion: 3,
  name: "Yarrow Fund",
  strategy: "buyout" as const,
  vintageYear: 2026,
  targetSize: "250,000,000",
  hardCap: null,
  status: "raising" as const,
};

const contactInput = {
  organizationId: ORG_ID,
  institutionId: ID,
  fullName: "Avery Stone",
  email: EMAIL,
};

describe("Cycle 3 CRM actions and services", () => {
  const savedEnv = { ...process.env };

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

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("invalid payloads fail Zod before any client is created", async () => {
    const results = await Promise.all([
      createFundAction({ organizationId: "x", name: "A", strategy: "buyout", currency: "USD", targetSize: "-1" }),
      updateFundAction({ ...fundUpdate, expectedRowVersion: 0 }),
      createLpInstitutionAction({ organizationId: ORG_ID, name: "", institutionType: "bank" }),
      createLpContactAction({ ...contactInput, email: "not-an-email" }),
      deleteLpContactAction({ organizationId: ORG_ID, contactId: "nope" }),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    }
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
  });

  it("reports unconfigured environment and missing session", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect(await createLpContactAction(contactInput)).toMatchObject({ code: "UNAUTHENTICATED" });
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    expect(await createLpContactAction(contactInput)).toMatchObject({ code: "ENV_UNCONFIGURED" });
    expect(calls).toHaveLength(0);
  });

  it("maps database errors strictly by code, constraint name and message prefix", () => {
    const unique = (name: string) => ({
      code: "23505",
      message: `duplicate key value violates unique constraint "${name}"`,
    });
    expect(mapCrmDatabaseError(unique("funds_org_name_key"))).toBe("DUPLICATE_NAME");
    expect(mapCrmDatabaseError(unique("uq_lp_institutions_org_name_active"))).toBe("DUPLICATE_NAME");
    expect(mapCrmDatabaseError(unique("uq_lp_contacts_org_institution_email_active"))).toBe("DUPLICATE_EMAIL");
    expect(mapCrmDatabaseError(unique("uq_lp_contacts_one_primary"))).toBe("CONFLICT_RETRY");
    expect(mapCrmDatabaseError(unique("something_else"))).toBe("CONSTRAINT_VIOLATION");
    expect(mapCrmDatabaseError({ code: "27000" })).toBe("CONFLICT_RETRY");
    expect(mapCrmDatabaseError({ code: "40P01" })).toBe("CONFLICT_RETRY");
    expect(mapCrmDatabaseError({ code: "23503" })).toBe("NOT_FOUND");
    expect(mapCrmDatabaseError({ code: "23514" })).toBe("CONSTRAINT_VIOLATION");
    expect(mapCrmDatabaseError({ code: "42501", message: "SANDBOX_LOCKED: x" })).toBe("SANDBOX_LOCKED");
    expect(mapCrmDatabaseError({ code: "42501", message: "ARCHIVED_RECORD: x" })).toBe("ARCHIVED_RECORD");
    expect(mapCrmDatabaseError({ code: "42501", message: "FORBIDDEN: x" })).toBe("FORBIDDEN");
    // Prefix only: text elsewhere in a message cannot change the code.
    expect(mapCrmDatabaseError({ code: "42501", message: "row violates policy SANDBOX_LOCKED:" })).toBe("FORBIDDEN");
    expect(mapCrmDatabaseError({ code: "XX000" })).toBe("OPERATION_FAILED");
  });

  it("Cycle 4 guards on funds and institutions map to their own codes by SQLSTATE plus prefix only", async () => {
    const fundOpen = { code: "P0001", message: "OPEN_PIPELINE: fund still has deals with an open amount; release or decline them first" };
    const lpOpen = { code: "P0001", message: "OPEN_PIPELINE: institution still has deals with an open amount; release or decline them first" };
    const capBelow = { code: "P0001", message: "HARD_CAP_BELOW_CLOSED: hard cap cannot be lower than the money already closed" };
    expect(mapCrmDatabaseError(fundOpen)).toBe("FUND_HAS_OPEN_PIPELINE");
    expect(mapCrmDatabaseError(lpOpen)).toBe("LP_HAS_OPEN_PIPELINE");
    expect(mapCrmDatabaseError(capBelow)).toBe("HARD_CAP_BELOW_CLOSED");
    // Existing mappings are untouched and unknown P0001 text stays generic.
    expect(mapCrmDatabaseError({ code: "P0001", message: "something else" })).toBe("OPERATION_FAILED");
    expect(mapCrmDatabaseError({ code: "P0001", message: "see OPEN_PIPELINE: fund" })).toBe("OPERATION_FAILED");
    expect(mapCrmDatabaseError({ code: "XX000", message: fundOpen.message })).toBe("OPERATION_FAILED");
    expect(mapCrmDatabaseError({ code: "42501", message: fundOpen.message })).toBe("FORBIDDEN");

    // End to end through the existing Cycle 3 actions: safe fixed messages, no row values, no revalidate.
    responses = [{ error: fundOpen }, { error: capBelow }, { error: lpOpen }];
    const results = [
      await updateFundAction({ ...fundUpdate, status: "closed" }),
      await updateFundAction({ ...fundUpdate, hardCap: "300,000,000" }),
      await setLpInstitutionArchivedAction({
        organizationId: ORG_ID,
        institutionId: ID,
        archived: true,
        expectedRowVersion: 2,
      }),
    ];
    expect(results).toMatchObject([
      { success: false, code: "FUND_HAS_OPEN_PIPELINE" },
      { success: false, code: "HARD_CAP_BELOW_CLOSED" },
      { success: false, code: "LP_HAS_OPEN_PIPELINE" },
    ]);
    for (const result of results) {
      expect(result.success ? "" : result.error).toMatch(/^[A-Z][^0-9]*\.$/);
    }
    expect(JSON.stringify(results)).not.toMatch(/OPEN_PIPELINE:|HARD_CAP_BELOW_CLOSED:|P0001/);
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("error results never contain emails or raw database text", async () => {
    const leaky = {
      code: "23505",
      message: 'duplicate key value violates unique constraint "uq_lp_contacts_org_institution_email_active"',
      details: `Key (email)=(${EMAIL}) already exists.`,
    };
    responses = [{ error: leaky }, { error: leaky }, { error: { code: "XX000", message: `boom ${EMAIL}` } }];
    const results = [
      await createLpContactAction(contactInput),
      await setLpContactArchivedAction({
        organizationId: ORG_ID,
        contactId: ID,
        archived: false,
        expectedRowVersion: 1,
        newEmail: EMAIL,
      }),
      await createLpContactAction(contactInput),
    ];
    expect(results[0]).toMatchObject({ code: "DUPLICATE_EMAIL", fieldErrors: { email: [expect.any(String)] } });
    expect(results[1]).toMatchObject({ code: "DUPLICATE_EMAIL", fieldErrors: { newEmail: [expect.any(String)] } });
    expect(results[2]).toMatchObject({ code: "OPERATION_FAILED" });
    expect(JSON.stringify(results)).not.toMatch(/@|duplicate key|uq_|boom/);
  });

  it("successful create/update returns DTOs, scopes by organization and row_version, and revalidates", async () => {
    responses = [{ data: fundRow }];
    const result = await updateFundAction(fundUpdate);
    expect(result).toMatchObject({ success: true, data: { fund: { rowVersion: 4, targetSizeCents: 25_000_000_000 } } });
    expect(argsOf("eq")).toEqual([
      ["organization_id", ORG_ID],
      ["id", ID],
      ["row_version", 3],
    ]);
    expect(argsOf("update")[0]?.[0]).not.toHaveProperty("currency");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/app/[orgSlug]/funds", "layout");

    responses = [{ data: contactRow }];
    expect(await createLpContactAction(contactInput)).toMatchObject({ success: true });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/app/[orgSlug]/lps", "layout");
  });

  it("zero updated rows: STALE_WRITE, NOT_FOUND, FORBIDDEN or SANDBOX_LOCKED", async () => {
    const zero = { data: null };
    const exists = { data: { id: ID } };
    const role = (value: string) => ({ data: { role: value } });
    const sandbox = (value: boolean) => ({ data: { is_sandbox: value } });

    responses = [zero, exists, role("owner"), sandbox(false)];
    expect(await updateFundAction(fundUpdate)).toMatchObject({ code: "STALE_WRITE" });

    responses = [zero, { data: null }];
    expect(await updateFundAction(fundUpdate)).toMatchObject({ code: "NOT_FOUND" });

    responses = [zero, exists, role("deal_lead")];
    expect(await updateFundAction(fundUpdate)).toMatchObject({ code: "FORBIDDEN" });

    responses = [zero, exists, role("deal_lead")];
    expect(await deleteLpContactAction({ organizationId: ORG_ID, contactId: ID })).toMatchObject({ code: "FORBIDDEN" });

    responses = [zero, exists, role("owner"), sandbox(true)];
    expect(await deleteLpContactAction({ organizationId: ORG_ID, contactId: ID })).toMatchObject({ code: "SANDBOX_LOCKED" });

    responses = [zero, exists, role("owner"), sandbox(false)];
    expect(
      await updateLpContactAction({
        organizationId: ORG_ID,
        contactId: ID,
        expectedRowVersion: 9,
        fullName: "Avery Stone",
        title: null,
        email: null,
        phone: null,
        isPrimary: false,
      }),
    ).toMatchObject({ code: "STALE_WRITE" });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("archive actions send only archived_at, plus newName when restoring", async () => {
    responses = [{ data: institutionRow }, { data: institutionRow }];
    const base = { organizationId: ORG_ID, institutionId: ID, expectedRowVersion: 2 };
    await setLpInstitutionArchivedAction({ ...base, archived: true });
    await setLpInstitutionArchivedAction({ ...base, archived: false, newName: "Yarrow Trust II" });
    const [archive, restore] = argsOf("update").map((args) => args[0]);
    expect(Object.keys(archive as object)).toEqual(["archived_at"]);
    expect(restore).toEqual({ archived_at: null, name: "Yarrow Trust II" });
  });

  it("directory service applies org scope, escaped name search, overlap and ticket predicates", async () => {
    responses = [{ data: [institutionRow, { ...institutionRow, name: 7 }], count: 2 }];
    const page = await listLpInstitutions(
      ORG_ID,
      parseLpDirectoryQuery({
        q: "50%_Trust",
        strategies: "buyout",
        types: "bank",
        country: "US",
        ticket: "10,000,000",
        currency: "EUR",
      }),
    );
    expect(page).toMatchObject({ page: 1, pageSize: 25, totalCount: 2, totalPages: 1, droppedRowCount: 1 });
    expect(page.items).toHaveLength(1);
    expect(argsOf("eq")).toEqual([
      ["organization_id", ORG_ID],
      ["country_code", "US"],
      ["check_size_currency", "EUR"],
    ]);
    expect(argsOf("is")).toEqual([["archived_at", null]]);
    expect(argsOf("ilike")).toEqual([["name_key", "%50\\%\\_Trust%"]]);
    expect(argsOf("overlaps")).toEqual([["mandate_strategies", ["buyout"]]]);
    expect(argsOf("in")).toEqual([["institution_type", ["bank"]]]);
    expect(argsOf("lte")).toEqual([["check_size_min_eff", 1_000_000_000]]);
    expect(argsOf("gte")).toEqual([["check_size_max_eff", 1_000_000_000]]);
    expect(argsOf("order").map((a) => a[0])).toEqual(["name_key", "id"]);
    expect(argsOf("range")).toEqual([[0, 24]]);

    calls = [];
    responses = [{ data: [], count: 0 }];
    await listLpInstitutions(ORG_ID, parseLpDirectoryQuery({ includeArchived: "true" }));
    for (const method of ["is", "ilike", "overlaps", "in", "lte", "gte"]) {
      expect(argsOf(method)).toEqual([]);
    }
  });

  it("pagination clamps to the last page on PGRST103 or an empty overshoot, and throws on other errors", async () => {
    responses = [
      { error: { code: "PGRST103" } },
      { data: null, count: 30 },
      { data: [fundRow], count: 30 },
    ];
    expect(await listFunds(ORG_ID, { page: 9 })).toMatchObject({ page: 2, totalPages: 2, totalCount: 30 });
    expect(argsOf("range")).toEqual([
      [200, 224],
      [25, 49],
    ]);

    responses = [{ data: [], count: 25 }, { data: [fundRow], count: 25 }];
    expect(await listFunds(ORG_ID, { page: 2 })).toMatchObject({ page: 1, totalPages: 1 });

    responses = [{ error: { code: "XX000", message: "secret" } }];
    await expect(listFunds(ORG_ID, { page: 1 })).rejects.toThrow("Unable to load funds.");

    calls = [];
    expect(await listFunds("not-a-uuid", { page: 1 })).toMatchObject({ items: [], totalCount: 0 });
    expect(calls).toHaveLength(0);
  });

  it("detail embeds contacts through the explicit FK with a limit and truncation indicator", async () => {
    responses = [
      { data: { ...institutionRow, lp_contacts: Array.from({ length: 201 }, () => contactRow) } },
    ];
    const detail = await getLpInstitutionDetail(ORG_ID, ID);
    expect(detail?.contacts).toHaveLength(200);
    expect(detail).toMatchObject({ contactsTruncated: true, droppedContactCount: 0 });
    expect(String(argsOf("select")[0]?.[0])).toContain("lp_contacts!lp_contacts_institution_fk(");
    expect(argsOf("limit")).toEqual([[201, { referencedTable: "lp_contacts" }]]);
    expect(argsOf("eq")).toEqual([
      ["organization_id", ORG_ID],
      ["id", ID],
    ]);

    responses = [{ data: null }];
    expect(await getLpInstitutionDetail(ORG_ID, ID)).toBeNull();
    expect(await getLpInstitutionDetail(ORG_ID, "nope")).toBeNull();
  });

  it("detail returns null only for a missing row; an invalid row throws a generic error", async () => {
    responses = [{ data: null }];
    expect(await getLpInstitutionDetail(ORG_ID, ID)).toBeNull();

    responses = [{ data: { ...institutionRow, name: 7, lp_contacts: [contactRow] } }];
    // Anchored on both ends: no row values or validation details may be appended.
    await expect(getLpInstitutionDetail(ORG_ID, ID)).rejects.toThrow(
      /^Unable to load this LP institution\.$/,
    );
  });
});
