import {
  formatCompactCurrencyFromCents,
  formatInstitutionalUtcDate,
} from "@/lib/schemas/common";
import type {
  FundStatus,
  InvestmentStrategy,
  LpInstitutionDTO,
  LpInstitutionType,
} from "@/lib/schemas/crm";

export const STRATEGY_LABELS: Record<InvestmentStrategy, string> = {
  buyout: "Buyout",
  growth_equity: "Growth Equity",
  venture_capital: "Venture Capital",
  private_credit: "Private Credit",
  infrastructure: "Infrastructure",
  real_estate: "Real Estate",
  secondaries: "Secondaries",
  fund_of_funds: "Fund of Funds",
  natural_resources: "Natural Resources",
  special_situations: "Special Situations",
};

export const FUND_STATUS_LABELS: Record<FundStatus, string> = {
  planning: "Planning",
  raising: "Raising",
  closed: "Closed",
  archived: "Archived",
};

export const INSTITUTION_TYPE_LABELS: Record<LpInstitutionType, string> = {
  public_pension: "Public Pension",
  corporate_pension: "Corporate Pension",
  endowment: "Endowment",
  foundation: "Foundation",
  sovereign_wealth_fund: "Sovereign Wealth Fund",
  insurance_company: "Insurance Company",
  family_office: "Family Office",
  fund_of_funds: "Fund of Funds",
  bank: "Bank",
  outsourced_cio: "Outsourced CIO",
  other: "Other",
};

export function formatTicketRange(institution: LpInstitutionDTO): string {
  const {
    checkSizeCurrency: currency,
    checkSizeMinCents: min,
    checkSizeMaxCents: max,
  } = institution;
  if (currency !== null && min !== null && max !== null) {
    return `${formatCompactCurrencyFromCents(min, currency)} to ${formatCompactCurrencyFromCents(max, currency)} ${currency}`;
  }
  if (currency !== null && min !== null) {
    return `From ${formatCompactCurrencyFromCents(min, currency)} ${currency}`;
  }
  if (currency !== null && max !== null) {
    return `Up to ${formatCompactCurrencyFromCents(max, currency)} ${currency}`;
  }
  return "Not disclosed";
}

export function safeUtcDate(isoTimestamp: string): string {
  try {
    return formatInstitutionalUtcDate(isoTimestamp);
  } catch {
    return "Date unavailable";
  }
}

/** Kept outside "use client" modules so Server Components receive real strings. */
export const CREATE_PANEL_IDS = {
  fund: "create-fund",
  institution: "create-lp-institution",
  contact: "create-lp-contact",
} as const;
