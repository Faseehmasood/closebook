import { describe, expect, it } from "vitest";
import {
  centsToMajorUnitsString,
  createFundSchema,
  createLpContactSchema,
  createLpInstitutionSchema,
  deriveCrmCapabilities,
  escapeLikePattern,
  normalizeSearchTerm,
  parseFundListQuery,
  parseLpDirectoryQuery,
  parseMajorUnitsToCents,
  positiveCentsSchema,
  setLpContactArchivedSchema,
  setLpInstitutionArchivedSchema,
  toLpDirectorySearchParams,
  updateFundSchema,
} from "@/lib/schemas/crm";

const ORG_ID = "22222222-2222-4222-8222-222222222204";
const RECORD_ID = "77777777-7777-4777-8777-000000000001";

describe("Cycle 3 money parsing", () => {
  it("converts major-unit strings to cents by string arithmetic", () => {
    expect(parseMajorUnitsToCents("1")).toBe(100);
    expect(parseMajorUnitsToCents(" 2,500,000 ")).toBe(250_000_000);
    expect(parseMajorUnitsToCents("0.01")).toBe(1);
    expect(parseMajorUnitsToCents("1.1")).toBe(110);
    expect(parseMajorUnitsToCents("4.35")).toBe(435); // 4.35 * 100 in floating point is 434.999...
    expect(parseMajorUnitsToCents("90,071,992,547,409.91")).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("rejects signs, exponents, NaN, extra decimals, bad grouping, zero and unsafe values", () => {
    for (const bad of [
      "", "  ", "0", "0.00", "-1", "+1", "1e6", "NaN", "Infinity", "1.234", "1,00", "12,34,567",
      ".5", "5.", "$5", "1 000", "90,071,992,547,409.92", "99999999999999999999",
    ]) {
      expect(parseMajorUnitsToCents(bad)).toBeNull();
    }
  });

  it("round-trips and validates positive cents", () => {
    for (const cents of [1, 99, 100, 110, 250_000_000, Number.MAX_SAFE_INTEGER]) {
      expect(parseMajorUnitsToCents(centsToMajorUnitsString(cents))).toBe(cents);
    }
    for (const bad of [0, -0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
      expect(positiveCentsSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("Cycle 3 search and searchParams", () => {
  it("normalises search terms and rejects control characters, '*' and over-long input", () => {
    expect(normalizeSearchTerm("  Borealis    Endowment  ")).toBe("Borealis Endowment");
    expect(normalizeSearchTerm("Ｂorealis")).toBe("Borealis"); // NFKC
    expect(normalizeSearchTerm("a".repeat(80))).toHaveLength(80);
    for (const bad of ["", "   ", "a".repeat(81), "bor*alis", "bor＊alis", "a\u0000b", "a\tb"]) {
      expect(normalizeSearchTerm(bad)).toBeNull();
    }
  });

  it("escapes LIKE metacharacters", () => {
    expect(escapeLikePattern("100%_a\\b")).toBe("100\\%\\_a\\\\b");
    expect(escapeLikePattern("plain, (name)")).toBe("plain, (name)");
  });

  it("falls back to defaults for invalid input and never throws", () => {
    const defaults = {
      q: null,
      strategies: [],
      types: [],
      country: null,
      ticketCents: null,
      currency: null,
      includeArchived: false,
      page: 1,
    };
    expect(parseLpDirectoryQuery({})).toEqual(defaults);
    expect(
      parseLpDirectoryQuery({
        q: "*",
        strategies: ["nope", ""],
        types: "tyrant",
        country: "USA",
        ticket: "-5",
        currency: "JPY",
        includeArchived: "maybe",
        page: "10001",
      }),
    ).toEqual(defaults);
    for (const page of ["0", "-1", "1.5", "abc", "", "999999999999"]) {
      expect(parseLpDirectoryQuery({ page }).page).toBe(1);
      expect(parseFundListQuery({ page }).page).toBe(1);
    }
    expect(parseFundListQuery({ page: ["3", "9"] }).page).toBe(3);
    expect(parseLpDirectoryQuery({ page: "10000" }).page).toBe(10000);
  });

  it("requires a currency for a ticket and builds a canonical query string", () => {
    expect(parseLpDirectoryQuery({ ticket: "5,000,000" })).toMatchObject({ ticketCents: null, currency: null });
    expect(parseLpDirectoryQuery({ currency: "EUR" })).toMatchObject({ ticketCents: null, currency: null });

    const query = parseLpDirectoryQuery({
      q: " Nordic ",
      strategies: ["secondaries", "buyout", "buyout", "junk"],
      types: ["bank"],
      country: "se",
      ticket: "5,000,000",
      currency: "EUR",
      includeArchived: "true",
      page: "2",
    });
    expect(query).toEqual({
      q: "Nordic",
      strategies: ["buyout", "secondaries"],
      types: ["bank"],
      country: "SE",
      ticketCents: 500_000_000,
      currency: "EUR",
      includeArchived: true,
      page: 2,
    });
    expect(toLpDirectorySearchParams(query)).toBe(
      "q=Nordic&strategies=buyout&strategies=secondaries&types=bank&country=SE&ticket=5000000&currency=EUR&includeArchived=true&page=2",
    );
    expect(toLpDirectorySearchParams(parseLpDirectoryQuery({}))).toBe("");
  });
});

describe("Cycle 3 action input schemas", () => {
  it("fund: converts money, defaults optional fields and enforces hard cap >= target", () => {
    const parsed = createFundSchema.parse({
      organizationId: ORG_ID,
      name: "  Cobalt Fund II ",
      strategy: "buyout",
      vintageYear: "",
      currency: "USD",
      targetSize: "250,000,000",
      hardCap: "",
    });
    expect(parsed).toMatchObject({
      name: "Cobalt Fund II",
      vintageYear: null,
      targetSize: 25_000_000_000,
      hardCap: null,
      status: "planning",
    });
    const bad = createFundSchema.safeParse({
      organizationId: ORG_ID,
      name: "X",
      strategy: "buyout",
      vintageYear: 1979,
      currency: "USD",
      targetSize: "100",
      hardCap: "99",
    });
    expect(bad.success).toBe(false);
    const hardCapOnly = createFundSchema.safeParse({
      organizationId: ORG_ID,
      name: "Valid",
      strategy: "buyout",
      currency: "USD",
      targetSize: "100",
      hardCap: "99",
    });
    expect(hardCapOnly.error?.flatten().fieldErrors.hardCap).toBeDefined();
  });

  it("update schemas require every editable key so an omission cannot wipe data", () => {
    const result = updateFundSchema.safeParse({
      organizationId: ORG_ID,
      fundId: RECORD_ID,
      expectedRowVersion: 1,
      name: "Cobalt Fund II",
      strategy: "buyout",
      targetSize: "100",
      status: "raising",
    });
    expect(result.success).toBe(false);
    expect(Object.keys(result.error?.flatten().fieldErrors ?? {}).sort()).toEqual(["hardCap", "vintageYear"]);
  });

  it("institution: ticket pairing, ordering, strategy dedupe and country normalisation", () => {
    const base = { organizationId: ORG_ID, name: "Yarrow Trust", institutionType: "bank" as const };
    expect(
      createLpInstitutionSchema.parse({
        ...base,
        countryCode: "gb",
        mandateStrategies: ["secondaries", "buyout", "secondaries"],
        checkSizeCurrency: "GBP",
        checkSizeMin: "1,000,000",
      }),
    ).toMatchObject({
      countryCode: "GB",
      mandateStrategies: ["buyout", "secondaries"],
      checkSizeMin: 100_000_000,
      checkSizeMax: null,
    });
    for (const bad of [
      { checkSizeMin: "1" },
      { checkSizeCurrency: "USD" as const },
      { checkSizeCurrency: "USD" as const, checkSizeMin: "2", checkSizeMax: "1" },
      { checkSizeCurrency: "USD" as const, checkSizeMin: "0" },
    ]) {
      expect(createLpInstitutionSchema.safeParse({ ...base, ...bad }).success).toBe(false);
    }
  });

  it("contact: lowercases email, blanks to null, validates phone; new name/email only when restoring", () => {
    expect(
      createLpContactSchema.parse({
        organizationId: ORG_ID,
        institutionId: RECORD_ID,
        fullName: " Avery Stone ",
        email: "  Avery.Stone@Yarrow.example ",
        title: " ",
      }),
    ).toMatchObject({ fullName: "Avery Stone", email: "avery.stone@yarrow.example", title: null, phone: null, isPrimary: false });
    expect(
      createLpContactSchema.safeParse({
        organizationId: ORG_ID,
        institutionId: RECORD_ID,
        fullName: "A",
        phone: "call me",
      }).success,
    ).toBe(false);

    const archive = { organizationId: ORG_ID, expectedRowVersion: 1, archived: true };
    expect(setLpInstitutionArchivedSchema.safeParse({ ...archive, institutionId: RECORD_ID, newName: "New" }).success).toBe(false);
    expect(setLpInstitutionArchivedSchema.safeParse({ ...archive, institutionId: RECORD_ID, newName: "" }).success).toBe(true);
    expect(setLpContactArchivedSchema.safeParse({ ...archive, contactId: RECORD_ID, newEmail: "a@b.example" }).success).toBe(false);
    expect(
      setLpContactArchivedSchema.safeParse({ ...archive, archived: false, contactId: RECORD_ID, newEmail: "a@b.example" }).success,
    ).toBe(true);
  });

  it("capability flags: no writes in a sandbox, funds/archive for owner and admin only, nothing for external_lp", () => {
    expect(deriveCrmCapabilities({ role: "deal_lead", isSandbox: false })).toEqual({
      canViewCrm: true,
      canManageFunds: false,
      canWriteLps: true,
      canArchive: false,
      canDeleteContacts: false,
      isReadOnlySandbox: false,
    });
    expect(deriveCrmCapabilities({ role: "admin", isSandbox: false })).toMatchObject({
      canManageFunds: true,
      canArchive: true,
      canDeleteContacts: true,
    });
    expect(deriveCrmCapabilities({ role: "owner", isSandbox: true })).toEqual({
      canViewCrm: true,
      canManageFunds: false,
      canWriteLps: false,
      canArchive: false,
      canDeleteContacts: false,
      isReadOnlySandbox: true,
    });
    expect(deriveCrmCapabilities({ role: "external_lp", isSandbox: false })).toMatchObject({
      canViewCrm: false,
      canWriteLps: false,
      canManageFunds: false,
    });
  });
});
