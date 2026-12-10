import {
  formatCompactCurrencyFromCents,
  formatExactCurrencyFromCents,
  formatInstitutionalUtcDate,
  formatInstitutionalUtcDateTime,
  type SupportedCurrency,
} from "@/lib/schemas/common";
import { percentOfTarget } from "@/lib/schemas/pipeline-ui";

/**
 * Deterministic, never-throwing display helpers. They wrap the shared pure formatters so one
 * malformed value cannot take down a whole table (no clock, locale or time-zone dependence).
 */
export function safeExactMoney(cents: number, currency: SupportedCurrency): string {
  try {
    return formatExactCurrencyFromCents(cents, currency);
  } catch {
    return "Amount unavailable";
  }
}

export function safeCompactMoney(cents: number, currency: SupportedCurrency): string {
  try {
    return formatCompactCurrencyFromCents(cents, currency);
  } catch {
    return "Amount unavailable";
  }
}

export function safeUtcDate(value: string): string {
  try {
    return formatInstitutionalUtcDate(value);
  } catch {
    return "Date unavailable";
  }
}

export function safeUtcDateTime(value: string): string {
  try {
    return formatInstitutionalUtcDateTime(value);
  } catch {
    return "Time unavailable";
  }
}

export function formatPercent(numeratorCents: number, targetCents: number): string {
  return `${percentOfTarget(numeratorCents, targetCents).toFixed(1)}%`;
}

/** First 8 characters of an id; `System` when there is no actor. */
export function shortActorId(id: string | null): string {
  if (id === null) return "System";
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}
