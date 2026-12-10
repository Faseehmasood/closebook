import { z } from "zod";
import {
  type SupportedCurrency,
  supportedCurrencySchema,
  uuidSchema,
} from "@/lib/schemas/common";
import {
  explicitTimezoneTimestampSchema,
  type OrgMemberRole,
} from "@/lib/schemas/organizations";

/**
 * Cycle 3 contracts: Funds & LP CRM. Pure module (safe to import from Client Components).
 * Enum order mirrors the PostgreSQL enum declaration order.
 */

// -----------------------------------------------------------------------------
// Enums
// -----------------------------------------------------------------------------
export const investmentStrategySchema = z.enum([
  "buyout",
  "growth_equity",
  "venture_capital",
  "private_credit",
  "infrastructure",
  "real_estate",
  "secondaries",
  "fund_of_funds",
  "natural_resources",
  "special_situations",
]);
export type InvestmentStrategy = z.infer<typeof investmentStrategySchema>;

export const fundStatusSchema = z.enum(["planning", "raising", "closed", "archived"]);
export type FundStatus = z.infer<typeof fundStatusSchema>;

export const lpInstitutionTypeSchema = z.enum([
  "public_pension",
  "corporate_pension",
  "endowment",
  "foundation",
  "sovereign_wealth_fund",
  "insurance_company",
  "family_office",
  "fund_of_funds",
  "bank",
  "outsourced_cio",
  "other",
]);
export type LpInstitutionType = z.infer<typeof lpInstitutionTypeSchema>;

// -----------------------------------------------------------------------------
// Money
// -----------------------------------------------------------------------------
export const positiveCentsSchema = z.number().int().positive().safe();

const MAX_SAFE_CENTS_DIGITS = String(Number.MAX_SAFE_INTEGER);
const MAJOR_UNITS_PATTERN = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

/**
 * Converts a major-units string ("2,500,000.50") into integer cents using string arithmetic only
 * (no floating point). Returns `null` for signs, exponents, more than 2 decimals, bad comma
 * grouping, zero, or values above `Number.MAX_SAFE_INTEGER` cents.
 */
export function parseMajorUnitsToCents(input: string): number | null {
  const match = MAJOR_UNITS_PATTERN.exec(input.trim());
  if (!match) {
    return null;
  }

  const whole = (match[1] ?? "").replace(/,/g, "");
  const fraction = (match[2] ?? "").padEnd(2, "0");
  const digits = `${whole}${fraction}`.replace(/^0+/, "");

  if (
    digits.length === 0 ||
    digits.length > MAX_SAFE_CENTS_DIGITS.length ||
    (digits.length === MAX_SAFE_CENTS_DIGITS.length && digits > MAX_SAFE_CENTS_DIGITS)
  ) {
    return null;
  }

  return Number(digits);
}

/** Inverse of `parseMajorUnitsToCents` for form default values and URLs ("2500000.50"). */
export function centsToMajorUnitsString(cents: number): string {
  const digits = String(positiveCentsSchema.parse(cents)).padStart(3, "0");
  const whole = digits.slice(0, -2);
  const fraction = digits.slice(-2);
  return fraction === "00" ? whole : `${whole}.${fraction}`;
}

const MONEY_MESSAGE =
  "Enter a positive amount with at most 2 decimals, for example 2,500,000";

/** Major-units string -> integer cents (shared with the Cycle 4 pipeline schemas). */
export const majorUnitsToCentsSchema = z
  .string({ required_error: "Amount is required", invalid_type_error: MONEY_MESSAGE })
  .transform((value, ctx): number => {
    const cents = parseMajorUnitsToCents(value);
    if (cents === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: MONEY_MESSAGE });
      return z.NEVER;
    }
    return cents;
  });

// -----------------------------------------------------------------------------
// Field schemas
// -----------------------------------------------------------------------------
function blankToNull(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? null : value;
}

function blankToUndefined(value: unknown): unknown {
  return value === null || (typeof value === "string" && value.trim() === "")
    ? undefined
    : value;
}

/** Create forms: an omitted or blank field means "not set". */
function optionalField<TOutput, TInput>(
  schema: z.ZodType<TOutput, z.ZodTypeDef, TInput>,
): z.ZodType<TOutput | null, z.ZodTypeDef, TInput | null | undefined> {
  return z.preprocess(
    (value) => (value === undefined ? null : blankToNull(value)),
    schema.nullable(),
  ) as z.ZodType<TOutput | null, z.ZodTypeDef, TInput | null | undefined>;
}

/**
 * Update forms replace every editable field, so the key must be present (blank or null clears it);
 * an omitted key is rejected instead of silently wiping stored data.
 */
function clearableField<TOutput, TInput>(
  schema: z.ZodType<TOutput, z.ZodTypeDef, TInput>,
): z.ZodType<TOutput | null, z.ZodTypeDef, TInput | null> {
  return z.preprocess(blankToNull, schema.nullable()) as z.ZodType<
    TOutput | null,
    z.ZodTypeDef,
    TInput | null
  >;
}

const fundNameSchema = z
  .string({ required_error: "Fund name is required" })
  .trim()
  .min(2, "Fund name must be at least 2 characters")
  .max(160, "Fund name must be at most 160 characters");

const institutionNameSchema = z
  .string({ required_error: "Institution name is required" })
  .trim()
  .min(2, "Institution name must be at least 2 characters")
  .max(200, "Institution name must be at most 200 characters");

const VINTAGE_MESSAGE = "Vintage year must be between 1980 and 2100";

const vintageYearSchema = z
  .union([z.number(), z.string().trim().regex(/^\d{4}$/, VINTAGE_MESSAGE)], {
    errorMap: () => ({ message: VINTAGE_MESSAGE }),
  })
  .transform((value) => Number(value))
  .pipe(
    z.number().int(VINTAGE_MESSAGE).min(1980, VINTAGE_MESSAGE).max(2100, VINTAGE_MESSAGE),
  );

const countryCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, "Use a 2-letter country code, for example US");

const mandateStrategiesSchema = z
  .array(investmentStrategySchema)
  .max(50, "Too many strategies selected")
  .transform((values): InvestmentStrategy[] =>
    investmentStrategySchema.options.filter((option) => values.includes(option)),
  );

const fullNameSchema = z
  .string({ required_error: "Contact name is required" })
  .trim()
  .min(1, "Contact name is required")
  .max(160, "Contact name must be at most 160 characters");

const titleSchema = z.string().trim().max(120, "Title must be at most 120 characters");

const contactEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Enter a valid email address")
  .max(254, "Email address must be at most 254 characters")
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter a valid email address");

const phoneSchema = z
  .string()
  .trim()
  .min(4, "Phone number must be at least 4 characters")
  .max(40, "Phone number must be at most 40 characters")
  .regex(/^[0-9+(). -]+$/, "Phone may contain only digits, spaces and + ( ) . -");

const rowVersionSchema = z.number().int().positive().max(2147483647);

// -----------------------------------------------------------------------------
// Action input schemas
// -----------------------------------------------------------------------------
function checkHardCap(
  value: { targetSize: number; hardCap: number | null },
  ctx: z.RefinementCtx,
): void {
  if (value.hardCap !== null && value.hardCap < value.targetSize) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["hardCap"],
      message: "Hard cap must be at least the target size",
    });
  }
}

export const createFundSchema = z
  .object({
    organizationId: uuidSchema,
    name: fundNameSchema,
    strategy: investmentStrategySchema,
    vintageYear: optionalField(vintageYearSchema),
    currency: supportedCurrencySchema,
    targetSize: majorUnitsToCentsSchema,
    hardCap: optionalField(majorUnitsToCentsSchema),
    status: fundStatusSchema.default("planning"),
  })
  .superRefine(checkHardCap);
export type CreateFundInput = z.input<typeof createFundSchema>;

/** `currency` is immutable and therefore not accepted. */
export const updateFundSchema = z
  .object({
    organizationId: uuidSchema,
    fundId: uuidSchema,
    expectedRowVersion: rowVersionSchema,
    name: fundNameSchema,
    strategy: investmentStrategySchema,
    vintageYear: clearableField(vintageYearSchema),
    targetSize: majorUnitsToCentsSchema,
    hardCap: clearableField(majorUnitsToCentsSchema),
    status: fundStatusSchema,
  })
  .superRefine(checkHardCap);
export type UpdateFundInput = z.input<typeof updateFundSchema>;

function checkTicketRange(
  value: {
    checkSizeCurrency: SupportedCurrency | null;
    checkSizeMin: number | null;
    checkSizeMax: number | null;
  },
  ctx: z.RefinementCtx,
): void {
  const hasBound = value.checkSizeMin !== null || value.checkSizeMax !== null;
  if (hasBound && value.checkSizeCurrency === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["checkSizeCurrency"],
      message: "Select a currency for the ticket size",
    });
  }
  if (!hasBound && value.checkSizeCurrency !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["checkSizeCurrency"],
      message: "Enter a minimum or maximum ticket, or clear the currency",
    });
  }
  if (
    value.checkSizeMin !== null &&
    value.checkSizeMax !== null &&
    value.checkSizeMax < value.checkSizeMin
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["checkSizeMax"],
      message: "Maximum ticket must be at least the minimum",
    });
  }
}

export const createLpInstitutionSchema = z
  .object({
    organizationId: uuidSchema,
    name: institutionNameSchema,
    institutionType: lpInstitutionTypeSchema,
    countryCode: optionalField(countryCodeSchema),
    mandateStrategies: mandateStrategiesSchema.default([]),
    checkSizeCurrency: optionalField(supportedCurrencySchema),
    checkSizeMin: optionalField(majorUnitsToCentsSchema),
    checkSizeMax: optionalField(majorUnitsToCentsSchema),
  })
  .superRefine(checkTicketRange);
export type CreateLpInstitutionInput = z.input<typeof createLpInstitutionSchema>;

export const updateLpInstitutionSchema = z
  .object({
    organizationId: uuidSchema,
    institutionId: uuidSchema,
    expectedRowVersion: rowVersionSchema,
    name: institutionNameSchema,
    institutionType: lpInstitutionTypeSchema,
    countryCode: clearableField(countryCodeSchema),
    mandateStrategies: mandateStrategiesSchema,
    checkSizeCurrency: clearableField(supportedCurrencySchema),
    checkSizeMin: clearableField(majorUnitsToCentsSchema),
    checkSizeMax: clearableField(majorUnitsToCentsSchema),
  })
  .superRefine(checkTicketRange);
export type UpdateLpInstitutionInput = z.input<typeof updateLpInstitutionSchema>;

export const setLpInstitutionArchivedSchema = z
  .object({
    organizationId: uuidSchema,
    institutionId: uuidSchema,
    archived: z.boolean(),
    expectedRowVersion: rowVersionSchema,
    newName: z.preprocess(blankToUndefined, institutionNameSchema.optional()),
  })
  .superRefine((value, ctx) => {
    if (value.archived && value.newName !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["newName"],
        message: "A new name can only be set when restoring",
      });
    }
  });
export type SetLpInstitutionArchivedInput = z.input<typeof setLpInstitutionArchivedSchema>;

export const createLpContactSchema = z.object({
  organizationId: uuidSchema,
  institutionId: uuidSchema,
  fullName: fullNameSchema,
  title: optionalField(titleSchema),
  email: optionalField(contactEmailSchema),
  phone: optionalField(phoneSchema),
  isPrimary: z.boolean().default(false),
});
export type CreateLpContactInput = z.input<typeof createLpContactSchema>;

export const updateLpContactSchema = z.object({
  organizationId: uuidSchema,
  contactId: uuidSchema,
  expectedRowVersion: rowVersionSchema,
  fullName: fullNameSchema,
  title: clearableField(titleSchema),
  email: clearableField(contactEmailSchema),
  phone: clearableField(phoneSchema),
  isPrimary: z.boolean(),
});
export type UpdateLpContactInput = z.input<typeof updateLpContactSchema>;

export const setLpContactArchivedSchema = z
  .object({
    organizationId: uuidSchema,
    contactId: uuidSchema,
    archived: z.boolean(),
    expectedRowVersion: rowVersionSchema,
    newEmail: z.preprocess(blankToUndefined, contactEmailSchema.optional()),
  })
  .superRefine((value, ctx) => {
    if (value.archived && value.newEmail !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["newEmail"],
        message: "A new email can only be set when restoring",
      });
    }
  });
export type SetLpContactArchivedInput = z.input<typeof setLpContactArchivedSchema>;

export const deleteLpContactSchema = z.object({
  organizationId: uuidSchema,
  contactId: uuidSchema,
});
export type DeleteLpContactInput = z.input<typeof deleteLpContactSchema>;

// -----------------------------------------------------------------------------
// Directory search & query-string contracts
// -----------------------------------------------------------------------------
export const SEARCH_TERM_MAX_LENGTH = 80;
export const CRM_PAGE_SIZE = 25;
export const CRM_MAX_PAGE = 10000;
export const LP_CONTACTS_DETAIL_LIMIT = 200;

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;

/**
 * Trim, NFKC, collapse whitespace. Returns `null` (no search) for empty, over-long, control
 * characters, or `*` (PostgREST rewrites `*` to a LIKE wildcard).
 */
export function normalizeSearchTerm(raw: string): string | null {
  const trimmed = raw.trim().normalize("NFKC");
  if (CONTROL_CHARACTER_PATTERN.test(trimmed) || trimmed.includes("*")) {
    return null;
  }
  const collapsed = trimmed.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0 || collapsed.length > SEARCH_TERM_MAX_LENGTH) {
    return null;
  }
  return collapsed;
}

/** Escapes LIKE/ILIKE metacharacters so user input only ever matches literally. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export type RawSearchParams = Record<string, string | string[] | undefined>;

export interface LpDirectoryQuery {
  q: string | null;
  strategies: InvestmentStrategy[];
  types: LpInstitutionType[];
  country: string | null;
  /** Set only together with `currency`. */
  ticketCents: number | null;
  currency: SupportedCurrency | null;
  includeArchived: boolean;
  page: number;
}

export interface FundListQuery {
  page: number;
}

function allValues(raw: string | string[] | undefined): string[] {
  if (raw === undefined) {
    return [];
  }
  return Array.isArray(raw) ? raw : [raw];
}

function firstValue(raw: string | string[] | undefined): string | undefined {
  return allValues(raw)[0];
}

function parsePage(raw: string | undefined): number {
  if (raw === undefined || !/^\d{1,5}$/.test(raw)) {
    return 1;
  }
  const page = Number(raw);
  return page >= 1 && page <= CRM_MAX_PAGE ? page : 1;
}

/** Normalises Next.js `searchParams` for the LP directory. Never throws. */
export function parseLpDirectoryQuery(params: RawSearchParams): LpDirectoryQuery {
  const strategyValues = allValues(params["strategies"]);
  const typeValues = allValues(params["types"]);
  const country = countryCodeSchema.safeParse(firstValue(params["country"]));
  const currency = supportedCurrencySchema.safeParse(firstValue(params["currency"]));
  const ticketCents = parseMajorUnitsToCents(firstValue(params["ticket"]) ?? "");
  const hasTicket = ticketCents !== null && currency.success;

  return {
    q: normalizeSearchTerm(firstValue(params["q"]) ?? ""),
    strategies: investmentStrategySchema.options.filter((option) =>
      strategyValues.includes(option),
    ),
    types: lpInstitutionTypeSchema.options.filter((option) => typeValues.includes(option)),
    country: country.success ? country.data : null,
    ticketCents: hasTicket ? ticketCents : null,
    currency: hasTicket ? currency.data : null,
    includeArchived: ["true", "1", "on"].includes(firstValue(params["includeArchived"]) ?? ""),
    page: parsePage(firstValue(params["page"])),
  };
}

export function parseFundListQuery(params: RawSearchParams): FundListQuery {
  return { page: parsePage(firstValue(params["page"])) };
}

/** Canonical query string (stable key order) for pagination links and `<Suspense key>`. */
export function toLpDirectorySearchParams(query: LpDirectoryQuery): string {
  const params = new URLSearchParams();
  if (query.q !== null) params.set("q", query.q);
  for (const strategy of query.strategies) params.append("strategies", strategy);
  for (const type of query.types) params.append("types", type);
  if (query.country !== null) params.set("country", query.country);
  if (query.ticketCents !== null && query.currency !== null) {
    params.set("ticket", centsToMajorUnitsString(query.ticketCents));
    params.set("currency", query.currency);
  }
  if (query.includeArchived) params.set("includeArchived", "true");
  if (query.page > 1) params.set("page", String(query.page));
  return params.toString();
}

// -----------------------------------------------------------------------------
// Database row schemas
// -----------------------------------------------------------------------------
const dbCentsSchema = z.number().int().safe().positive();

export const fundRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  name: z.string(),
  strategy: investmentStrategySchema,
  vintage_year: z.number().int().nullable(),
  currency: supportedCurrencySchema,
  target_size_cents: dbCentsSchema,
  hard_cap_cents: dbCentsSchema.nullable(),
  status: fundStatusSchema,
  row_version: rowVersionSchema,
  created_at: explicitTimezoneTimestampSchema,
  updated_at: explicitTimezoneTimestampSchema,
});

export const lpInstitutionRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  name: z.string(),
  institution_type: lpInstitutionTypeSchema,
  country_code: z.string().nullable(),
  mandate_strategies: z.array(investmentStrategySchema),
  check_size_currency: supportedCurrencySchema.nullable(),
  check_size_min_cents: dbCentsSchema.nullable(),
  check_size_max_cents: dbCentsSchema.nullable(),
  archived_at: explicitTimezoneTimestampSchema.nullable(),
  row_version: rowVersionSchema,
  created_at: explicitTimezoneTimestampSchema,
  updated_at: explicitTimezoneTimestampSchema,
});

export const lpContactRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  lp_institution_id: uuidSchema,
  full_name: z.string(),
  title: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  is_primary: z.boolean(),
  archived_at: explicitTimezoneTimestampSchema.nullable(),
  row_version: rowVersionSchema,
  created_at: explicitTimezoneTimestampSchema,
  updated_at: explicitTimezoneTimestampSchema,
});

export const FUND_COLUMNS =
  "id, organization_id, name, strategy, vintage_year, currency, target_size_cents, hard_cap_cents, status, row_version, created_at, updated_at";
export const LP_INSTITUTION_COLUMNS =
  "id, organization_id, name, institution_type, country_code, mandate_strategies, check_size_currency, check_size_min_cents, check_size_max_cents, archived_at, row_version, created_at, updated_at";
export const LP_CONTACT_COLUMNS =
  "id, organization_id, lp_institution_id, full_name, title, email, phone, is_primary, archived_at, row_version, created_at, updated_at";

// -----------------------------------------------------------------------------
// DTOs
// -----------------------------------------------------------------------------
export interface FundDTO {
  id: string;
  organizationId: string;
  name: string;
  strategy: InvestmentStrategy;
  vintageYear: number | null;
  currency: SupportedCurrency;
  targetSizeCents: number;
  hardCapCents: number | null;
  status: FundStatus;
  rowVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface LpInstitutionDTO {
  id: string;
  organizationId: string;
  name: string;
  institutionType: LpInstitutionType;
  countryCode: string | null;
  mandateStrategies: InvestmentStrategy[];
  checkSizeCurrency: SupportedCurrency | null;
  checkSizeMinCents: number | null;
  checkSizeMaxCents: number | null;
  archivedAt: string | null;
  rowVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface LpContactDTO {
  id: string;
  organizationId: string;
  lpInstitutionId: string;
  fullName: string;
  title: string | null;
  email: string | null;
  phone: string | null;
  isPrimary: boolean;
  archivedAt: string | null;
  rowVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface LpInstitutionDetailDTO {
  institution: LpInstitutionDTO;
  /** Active contacts first, then primary first, then by name. */
  contacts: LpContactDTO[];
  contactsTruncated: boolean;
  droppedContactCount: number;
}

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  /** Rows on this page that failed validation and were not returned. */
  droppedRowCount: number;
}

export function mapFundRow(row: unknown): FundDTO | null {
  const parsed = fundRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    name: r.name,
    strategy: r.strategy,
    vintageYear: r.vintage_year,
    currency: r.currency,
    targetSizeCents: r.target_size_cents,
    hardCapCents: r.hard_cap_cents,
    status: r.status,
    rowVersion: r.row_version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function mapLpInstitutionRow(row: unknown): LpInstitutionDTO | null {
  const parsed = lpInstitutionRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    name: r.name,
    institutionType: r.institution_type,
    countryCode: r.country_code,
    mandateStrategies: r.mandate_strategies,
    checkSizeCurrency: r.check_size_currency,
    checkSizeMinCents: r.check_size_min_cents,
    checkSizeMaxCents: r.check_size_max_cents,
    archivedAt: r.archived_at,
    rowVersion: r.row_version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function mapLpContactRow(row: unknown): LpContactDTO | null {
  const parsed = lpContactRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    lpInstitutionId: r.lp_institution_id,
    fullName: r.full_name,
    title: r.title,
    email: r.email,
    phone: r.phone,
    isPrimary: r.is_primary,
    archivedAt: r.archived_at,
    rowVersion: r.row_version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// -----------------------------------------------------------------------------
// Capabilities & error codes
// -----------------------------------------------------------------------------
export interface CrmCapabilitiesDTO {
  /** false for `external_lp`: render the access-restricted state. */
  canViewCrm: boolean;
  canManageFunds: boolean;
  canWriteLps: boolean;
  canArchive: boolean;
  canDeleteContacts: boolean;
  isReadOnlySandbox: boolean;
}

/** UI affordances only; PostgreSQL grants, RLS and triggers remain the authority. */
export function deriveCrmCapabilities(input: {
  role: OrgMemberRole;
  isSandbox: boolean;
}): CrmCapabilitiesDTO {
  const isManager = input.role === "owner" || input.role === "admin";
  const isInternal = isManager || input.role === "deal_lead";
  const writable = !input.isSandbox;
  return {
    canViewCrm: isInternal,
    canManageFunds: writable && isManager,
    canWriteLps: writable && isInternal,
    canArchive: writable && isManager,
    canDeleteContacts: writable && isManager,
    isReadOnlySandbox: input.isSandbox,
  };
}

export type CrmErrorCode =
  | "VALIDATION_ERROR"
  | "ENV_UNCONFIGURED"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "SANDBOX_LOCKED"
  | "NOT_FOUND"
  | "STALE_WRITE"
  | "DUPLICATE_NAME"
  | "DUPLICATE_EMAIL"
  | "ARCHIVED_RECORD"
  | "CONFLICT_RETRY"
  | "CONSTRAINT_VIOLATION"
  /** Cycle 4: closing/archiving a fund while deals still carry an open amount. */
  | "FUND_HAS_OPEN_PIPELINE"
  /** Cycle 4: archiving an institution while deals still carry an open amount. */
  | "LP_HAS_OPEN_PIPELINE"
  /** Cycle 4: lowering a fund hard cap below the money already closed. */
  | "HARD_CAP_BELOW_CLOSED"
  | "OPERATION_FAILED";
