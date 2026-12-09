import { z } from "zod";

export type ActionResult<T> =
  | { success: true; data: T }
  | {
      success: false;
      error: string;
      code?: string;
      fieldErrors?: Record<string, string[]>;
    };

export const uuidSchema = z.string().uuid("Must be a valid UUID");

export const orgSlugSchema = z
  .string()
  .min(3, "Organization slug must be at least 3 characters")
  .max(48, "Organization slug must be at most 48 characters")
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Organization slug must contain only lowercase letters, numbers, and single internal hyphens",
  );

export const centsSchema = z
  .number()
  .int()
  .nonnegative()
  .safe()
  .refine((val) => !Object.is(val, -0), {
    message: "Cents amount cannot be negative zero",
  });

export const supportedCurrencySchema = z.enum(["USD", "EUR", "GBP"]);

export type SupportedCurrency = z.infer<typeof supportedCurrencySchema>;

const CURRENCY_SYMBOLS: Record<SupportedCurrency, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
};

const COMPACT_NUMBER_FORMATTER = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 2,
  useGrouping: true,
});

const INSTITUTIONAL_UTC_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "2-digit",
  year: "numeric",
  timeZone: "UTC",
});

const ISO_DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const ISO_DATE_TIME_WITH_TZ_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:(Z|z)|([+-])(\d{2})(?::?(\d{2}))?)$/;

function assertValidCentsAndCurrency(
  cents: number,
  currency: SupportedCurrency,
): void {
  if (Object.is(cents, -0)) {
    throw new Error(
      "Invalid cents amount: negative zero (-0) is not permitted",
    );
  }

  const centsParsed = centsSchema.safeParse(cents);
  if (!centsParsed.success) {
    throw new Error(
      `Invalid cents amount: expected a safe non-negative integer, received ${String(cents)}`,
    );
  }

  const currencyParsed = supportedCurrencySchema.safeParse(currency);
  if (!currencyParsed.success) {
    throw new Error(`Unsupported currency: ${String(currency)}`);
  }
}

export function formatExactCurrencyFromCents(
  cents: number,
  currency: SupportedCurrency = "USD",
): string {
  assertValidCentsAndCurrency(cents, currency);

  const normalizedCents = cents === 0 ? 0 : cents;
  const hasFractionalCents = normalizedCents % 100 !== 0;
  const majorUnits = normalizedCents === 0 ? 0 : normalizedCents / 100;

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: hasFractionalCents ? 2 : 0,
    maximumFractionDigits: hasFractionalCents ? 2 : 0,
  }).format(majorUnits);
}

export function formatCompactCurrencyFromCents(
  cents: number,
  currency: SupportedCurrency = "USD",
): string {
  assertValidCentsAndCurrency(cents, currency);

  const normalizedCents = cents === 0 ? 0 : cents;
  const symbol = CURRENCY_SYMBOLS[currency];
  if (normalizedCents === 0) {
    return `${symbol}0`;
  }

  const majorUnits = normalizedCents / 100;
  const roundedThousands = Math.round((majorUnits / 1_000) * 100) / 100;
  const roundedMillions = Math.round((majorUnits / 1_000_000) * 100) / 100;

  if (majorUnits >= 1_000_000_000 || roundedMillions >= 1_000) {
    const billions = majorUnits / 1_000_000_000;
    return `${symbol}${COMPACT_NUMBER_FORMATTER.format(billions)}B`;
  }

  if (majorUnits >= 1_000_000 || roundedThousands >= 1_000) {
    const millions = majorUnits / 1_000_000;
    return `${symbol}${COMPACT_NUMBER_FORMATTER.format(millions)}M`;
  }

  if (majorUnits >= 1_000) {
    const thousands = majorUnits / 1_000;
    return `${symbol}${COMPACT_NUMBER_FORMATTER.format(thousands)}K`;
  }

  return formatExactCurrencyFromCents(normalizedCents, currency);
}

function getDaysInMonth(year: number, month: number): number {
  const probe = new Date(0);
  probe.setUTCFullYear(year, month, 0);
  probe.setUTCHours(0, 0, 0, 0);
  return probe.getUTCDate();
}

function assertValidCalendarDate(
  year: number,
  month: number,
  day: number,
  rawInput: string,
): void {
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > getDaysInMonth(year, month)
  ) {
    throw new Error(
      `Invalid ISO timestamp: "${rawInput}" contains an out-of-range calendar date.`,
    );
  }
}

function computeUtcTimestampMs(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
  seconds: number,
  milliseconds: number,
  signedOffsetMinutes: number,
): number {
  const utcDate = new Date(0);
  utcDate.setUTCFullYear(year, month - 1, day);
  utcDate.setUTCHours(hours, minutes, seconds, milliseconds);
  return utcDate.getTime() - signedOffsetMinutes * 60_000;
}

function parseTimezoneAwareUtcMs(isoTimestamp: string): number {
  const trimmed = isoTimestamp.trim();
  const dateTimeMatch = ISO_DATE_TIME_WITH_TZ_PATTERN.exec(trimmed);
  if (!dateTimeMatch) {
    throw new Error(
      `Invalid ISO timestamp: "${isoTimestamp}". Expected YYYY-MM-DD or an ISO 8601 / PostgreSQL TIMESTAMPTZ string with an explicit UTC or numeric offset.`,
    );
  }

  const year = Number(dateTimeMatch[1]);
  const month = Number(dateTimeMatch[2]);
  const day = Number(dateTimeMatch[3]);
  const hours = Number(dateTimeMatch[4]);
  const minutes = Number(dateTimeMatch[5]);
  const seconds = dateTimeMatch[6] !== undefined ? Number(dateTimeMatch[6]) : 0;
  const fractionRaw = dateTimeMatch[7];
  const milliseconds =
    fractionRaw !== undefined
      ? Number(fractionRaw.slice(0, 3).padEnd(3, "0"))
      : 0;
  const zuluDesignator = dateTimeMatch[8];
  const offsetSign = dateTimeMatch[9];
  const offsetHoursRaw = dateTimeMatch[10];
  const offsetMinutesRaw = dateTimeMatch[11];

  assertValidCalendarDate(year, month, day, isoTimestamp);

  if (
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59 ||
    seconds < 0 ||
    seconds > 59
  ) {
    throw new Error(
      `Invalid ISO timestamp: "${isoTimestamp}" contains out-of-range time components.`,
    );
  }

  let signedOffsetMinutes = 0;
  if (zuluDesignator === undefined) {
    const offsetHours =
      offsetHoursRaw !== undefined ? Number(offsetHoursRaw) : 0;
    const offsetMinutes =
      offsetMinutesRaw !== undefined ? Number(offsetMinutesRaw) : 0;

    if (
      offsetHours < 0 ||
      offsetHours > 23 ||
      offsetMinutes < 0 ||
      offsetMinutes > 59
    ) {
      throw new Error(
        `Invalid ISO timestamp: "${isoTimestamp}" contains an out-of-range timezone offset.`,
      );
    }

    const signMultiplier = offsetSign === "-" ? -1 : 1;
    signedOffsetMinutes = signMultiplier * (offsetHours * 60 + offsetMinutes);
  }

  return computeUtcTimestampMs(
    year,
    month,
    day,
    hours,
    minutes,
    seconds,
    milliseconds,
    signedOffsetMinutes,
  );
}

export function formatInstitutionalUtcDate(isoTimestamp: string): string {
  const trimmed = isoTimestamp.trim();

  const dateOnlyMatch = ISO_DATE_ONLY_PATTERN.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);

    assertValidCalendarDate(year, month, day, isoTimestamp);

    const utcMs = computeUtcTimestampMs(year, month, day, 0, 0, 0, 0, 0);
    return `${INSTITUTIONAL_UTC_DATE_FORMATTER.format(new Date(utcMs))} UTC`;
  }

  const utcMs = parseTimezoneAwareUtcMs(trimmed);
  return `${INSTITUTIONAL_UTC_DATE_FORMATTER.format(new Date(utcMs))} UTC`;
}

const TIME_PART_PAD = 2;

/**
 * Deterministic UTC date and time, e.g. `Mar 15, 2026, 14:30 UTC` (24h, minute precision,
 * seconds truncated). Same strict parsing as `formatInstitutionalUtcDate` for date-times:
 * only ISO 8601 / PostgreSQL TIMESTAMPTZ strings with an explicit `Z`/offset are accepted and
 * the result is shifted to UTC. Timezone-less date-times and invalid calendar/time values throw.
 * A date-only `YYYY-MM-DD` input is REJECTED (throws): it has no time of day, so rendering
 * one would invent `00:00`; use `formatInstitutionalUtcDate` for date-only values.
 * No locale or host time zone dependence.
 */
export function formatInstitutionalUtcDateTime(isoTimestamp: string): string {
  const trimmed = isoTimestamp.trim();
  if (ISO_DATE_ONLY_PATTERN.test(trimmed)) {
    throw new Error(
      `Invalid ISO timestamp: "${isoTimestamp}". A date-only value has no time of day; use formatInstitutionalUtcDate.`,
    );
  }
  const utcMs = parseTimezoneAwareUtcMs(trimmed);
  const instant = new Date(utcMs);
  const hh = String(instant.getUTCHours()).padStart(TIME_PART_PAD, "0");
  const mm = String(instant.getUTCMinutes()).padStart(TIME_PART_PAD, "0");
  return `${INSTITUTIONAL_UTC_DATE_FORMATTER.format(instant)}, ${hh}:${mm} UTC`;
}
