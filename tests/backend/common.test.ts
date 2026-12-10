import { describe, expect, it } from "vitest";
import {
  type ActionResult,
  centsSchema,
  formatCompactCurrencyFromCents,
  formatExactCurrencyFromCents,
  formatInstitutionalUtcDate,
  formatInstitutionalUtcDateTime,
  orgSlugSchema,
  type SupportedCurrency,
  uuidSchema,
} from "@/lib/schemas/common";

describe("ActionResult contract & base Zod schemas (common.ts)", () => {
  it("narrows ActionResult<T> cleanly across success and failure branches", () => {
    const okResult: ActionResult<{ fundName: string }> = {
      success: true,
      data: { fundName: "Redwood Crest Growth Fund IV" },
    };
    const errResult: ActionResult<{ fundName: string }> = {
      success: false,
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      fieldErrors: { slug: ["Invalid organization slug"] },
    };

    expect(okResult.success && okResult.data.fundName).toBe(
      "Redwood Crest Growth Fund IV",
    );
    expect(!errResult.success && errResult.code).toBe("VALIDATION_ERROR");
  });

  it("validates UUID strings strictly via uuidSchema", () => {
    expect(
      uuidSchema.safeParse("550e8400-e29b-41d4-a716-446655440000").success,
    ).toBe(true);
    expect(uuidSchema.safeParse("not-a-uuid").success).toBe(false);
    expect(uuidSchema.safeParse("").success).toBe(false);
  });

  it("validates institutional workspace slugs via orgSlugSchema", () => {
    const validSlugs = [
      "rcc",
      "redwood-crest-capital",
      "borealis-university-endowment-2026",
      "a".repeat(48),
    ];
    for (const slug of validSlugs) {
      expect(orgSlugSchema.safeParse(slug).success).toBe(true);
    }

    const invalidSlugs = [
      "ab",
      "a".repeat(49),
      "Redwood-Crest",
      "redwood_crest",
      "-redwood-crest",
      "redwood-crest-",
      "redwood--crest",
      "redwood crest",
      "",
    ];
    for (const slug of invalidSlugs) {
      expect(orgSlugSchema.safeParse(slug).success).toBe(false);
    }
  });

  it("validates safe non-negative integer cents via centsSchema and rejects IEEE-754 -0", () => {
    expect(centsSchema.safeParse(0).success).toBe(true);
    expect(centsSchema.safeParse(50_000_000_000).success).toBe(true);
    expect(centsSchema.safeParse(Number.MAX_SAFE_INTEGER).success).toBe(true);

    expect(centsSchema.safeParse(-0).success).toBe(false);
    expect(centsSchema.safeParse(-1).success).toBe(false);
    expect(centsSchema.safeParse(99.5).success).toBe(false);
    expect(centsSchema.safeParse(Number.NaN).success).toBe(false);
    expect(centsSchema.safeParse(Number.POSITIVE_INFINITY).success).toBe(false);
    expect(centsSchema.safeParse(Number.MAX_SAFE_INTEGER + 1).success).toBe(
      false,
    );
  });
});

describe("Currency formatters (formatCompactCurrencyFromCents & formatExactCurrencyFromCents)", () => {
  it("formats institutional compact currency amounts deterministically", () => {
    expect(formatCompactCurrencyFromCents(50_000_000_000)).toBe("$500.0M");
    expect(formatCompactCurrencyFromCents(125_000_000_000)).toBe("$1.25B");
    expect(formatCompactCurrencyFromCents(2_500_000_000)).toBe("$25.0M");
    expect(formatCompactCurrencyFromCents(0)).toBe("$0");
    expect(formatCompactCurrencyFromCents(2_500_000)).toBe("$25.0K");
    expect(formatCompactCurrencyFromCents(125_000)).toBe("$1.25K");
    expect(formatCompactCurrencyFromCents(50_000)).toBe("$500");
    expect(formatCompactCurrencyFromCents(1_250)).toBe("$12.50");
  });

  it("handles tier boundary rounding and EUR / GBP currencies", () => {
    expect(formatCompactCurrencyFromCents(99_999_999)).toBe("$1.0M");
    expect(formatCompactCurrencyFromCents(50_000_000_000, "EUR")).toBe(
      "€500.0M",
    );
    expect(formatCompactCurrencyFromCents(125_000_000_000, "GBP")).toBe(
      "£1.25B",
    );
    expect(formatCompactCurrencyFromCents(0, "EUR")).toBe("€0");
  });

  it("formats exact currency amounts omitting .00 for whole units and preserving 2 decimals for cents", () => {
    expect(formatExactCurrencyFromCents(0)).toBe("$0");
    expect(formatExactCurrencyFromCents(50_000_000_000)).toBe("$500,000,000");
    expect(formatExactCurrencyFromCents(250_000_00, "EUR")).toBe("€250,000");
    expect(formatExactCurrencyFromCents(123_456)).toBe("$1,234.56");
    expect(formatExactCurrencyFromCents(123_450)).toBe("$1,234.50");
    expect(formatExactCurrencyFromCents(5, "GBP")).toBe("£0.05");
  });

  it("rejects negative zero (-0), non-integer, negative, unsafe, or unsupported currency inputs", () => {
    expect(() => formatExactCurrencyFromCents(-0)).toThrow(/Invalid cents/);
    expect(() => formatCompactCurrencyFromCents(-0)).toThrow(/Invalid cents/);
    expect(() => formatCompactCurrencyFromCents(-500)).toThrow(/Invalid cents/);
    expect(() => formatCompactCurrencyFromCents(10.25)).toThrow(
      /Invalid cents/,
    );
    expect(() => formatExactCurrencyFromCents(Number.NaN)).toThrow(
      /Invalid cents/,
    );
    expect(() =>
      formatExactCurrencyFromCents(1000, "CHF" as SupportedCurrency),
    ).toThrow(/Unsupported currency/);
  });
});

describe("formatInstitutionalUtcDate", () => {
  it("formats ISO 8601 and PostgreSQL TIMESTAMPTZ timestamps in UTC deterministically", () => {
    expect(formatInstitutionalUtcDate("2026-03-15T14:30:00.000Z")).toBe(
      "Mar 15, 2026 UTC",
    );
    expect(formatInstitutionalUtcDate("2026-03-15 14:30:00.123456+00")).toBe(
      "Mar 15, 2026 UTC",
    );
    expect(formatInstitutionalUtcDate("2026-01-05T00:00:00z")).toBe(
      "Jan 05, 2026 UTC",
    );
    // 01:30 in UTC+5 rolls backward to the previous UTC calendar day (Mar 14)
    expect(formatInstitutionalUtcDate("2026-03-15T01:30:00+05:00")).toBe(
      "Mar 14, 2026 UTC",
    );
    // 23:30 in UTC-5 rolls forward to the next UTC calendar day (Mar 16)
    expect(formatInstitutionalUtcDate("2026-03-15T23:30:00-05:00")).toBe(
      "Mar 16, 2026 UTC",
    );
    expect(formatInstitutionalUtcDate("2026-03-15T01:30:00+0500")).toBe(
      "Mar 14, 2026 UTC",
    );
    expect(formatInstitutionalUtcDate("2026-09-30")).toBe("Sep 30, 2026 UTC");
  });

  it("rejects timezone-less date-time strings to prevent host-timezone hydration drift", () => {
    expect(() => formatInstitutionalUtcDate("2026-03-15T01:30:00")).toThrow(
      /Invalid ISO timestamp/,
    );
    expect(() => formatInstitutionalUtcDate("2026-03-15 01:30:00")).toThrow(
      /Invalid ISO timestamp/,
    );
  });

  it("throws on empty, non-ISO, out-of-range time/offset, or impossible calendar dates", () => {
    expect(() => formatInstitutionalUtcDate("")).toThrow(
      /Invalid ISO timestamp/,
    );
    expect(() => formatInstitutionalUtcDate("March 15, 2026")).toThrow(
      /Invalid ISO timestamp/,
    );
    expect(() => formatInstitutionalUtcDate("12345")).toThrow(
      /Invalid ISO timestamp/,
    );
    expect(() => formatInstitutionalUtcDate("2026-02-30T00:00:00Z")).toThrow(
      /Invalid ISO timestamp/,
    );
    expect(() => formatInstitutionalUtcDate("2026-13-01T00:00:00Z")).toThrow(
      /Invalid ISO timestamp/,
    );
    expect(() => formatInstitutionalUtcDate("2026-03-15T25:00:00Z")).toThrow(
      /Invalid ISO timestamp/,
    );
    expect(() => formatInstitutionalUtcDate("2026-03-15T14:60:00Z")).toThrow(
      /Invalid ISO timestamp/,
    );
    expect(() => formatInstitutionalUtcDate("2026-03-15T14:30:60Z")).toThrow(
      /Invalid ISO timestamp/,
    );
    expect(() =>
      formatInstitutionalUtcDate("2026-03-15T14:30:00+25:00"),
    ).toThrow(/Invalid ISO timestamp/);
    expect(() =>
      formatInstitutionalUtcDate("2026-03-15T14:30:00+05:60"),
    ).toThrow(/Invalid ISO timestamp/);
  });
});

describe("formatInstitutionalUtcDateTime", () => {
  it("renders 24h minute-precision UTC", () => {
    expect(formatInstitutionalUtcDateTime("2026-03-15T14:30:59.999Z")).toBe("Mar 15, 2026, 14:30 UTC");
    expect(formatInstitutionalUtcDateTime("2026-01-05T00:00:00z")).toBe("Jan 05, 2026, 00:00 UTC");
    expect(formatInstitutionalUtcDateTime("  2026-03-15T09:05:00Z ")).toBe("Mar 15, 2026, 09:05 UTC");
  });

  it("parses PostgreSQL microsecond TIMESTAMPTZ strings", () => {
    expect(formatInstitutionalUtcDateTime("2026-12-09 14:41:29.083512+00")).toBe("Dec 09, 2026, 14:41 UTC");
    expect(formatInstitutionalUtcDateTime("2026-12-09T14:41:29.083+00:00")).toBe("Dec 09, 2026, 14:41 UTC");
  });

  it("shifts offsets to UTC and rolls the day boundary", () => {
    expect(formatInstitutionalUtcDateTime("2026-03-15T19:30:00+05:00")).toBe("Mar 15, 2026, 14:30 UTC");
    expect(formatInstitutionalUtcDateTime("2026-03-15T01:30:00+05:00")).toBe("Mar 14, 2026, 20:30 UTC");
    expect(formatInstitutionalUtcDateTime("2026-03-15T23:30:00-05:00")).toBe("Mar 16, 2026, 04:30 UTC");
    expect(formatInstitutionalUtcDateTime("2026-03-15T23:30:00-0530")).toBe("Mar 16, 2026, 05:00 UTC");
    expect(formatInstitutionalUtcDateTime("2026-12-31T23:59:00-01:00")).toBe("Jan 01, 2027, 00:59 UTC");
  });

  it("handles leap days", () => {
    expect(formatInstitutionalUtcDateTime("2028-02-29T12:00:00Z")).toBe("Feb 29, 2028, 12:00 UTC");
    expect(formatInstitutionalUtcDateTime("2028-02-29T23:30:00-01:00")).toBe("Mar 01, 2028, 00:30 UTC");
    expect(() => formatInstitutionalUtcDateTime("2026-02-29T12:00:00Z")).toThrow(/Invalid ISO timestamp/);
  });

  it("rejects timezone-less, date-only, impossible and garbage input", () => {
    for (const bad of [
      "2026-03-15T01:30:00",
      "2026-03-15 01:30:00",
      "2026-03-15",
      "",
      "March 15, 2026",
      "2026-13-01T00:00:00Z",
      "2026-04-31T00:00:00Z",
      "2026-03-15T24:00:00Z",
      "2026-03-15T12:60:00Z",
      "2026-03-15T12:00:00+24:00",
    ]) {
      expect(() => formatInstitutionalUtcDateTime(bad), bad).toThrow(/Invalid ISO timestamp/);
    }
  });

  it("leaves the date-only formatter behavior unchanged", () => {
    expect(formatInstitutionalUtcDate("2026-09-30")).toBe("Sep 30, 2026 UTC");
    expect(formatInstitutionalUtcDate("2026-03-15T23:30:00-05:00")).toBe("Mar 16, 2026 UTC");
  });
});
