"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2, Search } from "lucide-react";

import {
  CheckboxGroup,
  SelectField,
  TextField,
} from "@/components/crm/form-fields";
import {
  INSTITUTION_TYPE_LABELS,
  STRATEGY_LABELS,
} from "@/components/crm/labels";
import { Button } from "@/components/ui/button";
import {
  type SupportedCurrency,
  supportedCurrencySchema,
} from "@/lib/schemas/common";
import {
  centsToMajorUnitsString,
  type InvestmentStrategy,
  investmentStrategySchema,
  type LpDirectoryQuery,
  type LpInstitutionType,
  lpInstitutionTypeSchema,
  normalizeSearchTerm,
  parseLpDirectoryQuery,
  parseMajorUnitsToCents,
  SEARCH_TERM_MAX_LENGTH,
  toLpDirectorySearchParams,
} from "@/lib/schemas/crm";

interface FilterDraft {
  q: string;
  strategies: InvestmentStrategy[];
  types: LpInstitutionType[];
  country: string;
  ticket: string;
  currency: SupportedCurrency | "";
  includeArchived: boolean;
}

type FilterErrors = Partial<
  Record<"q" | "country" | "ticket" | "currency", string>
>;

function toDraft(query: LpDirectoryQuery): FilterDraft {
  return {
    q: query.q ?? "",
    strategies: query.strategies,
    types: query.types,
    country: query.country ?? "",
    ticket:
      query.ticketCents === null
        ? ""
        : centsToMajorUnitsString(query.ticketCents),
    currency: query.currency ?? "",
    includeArchived: query.includeArchived,
  };
}

/** Surfaces input the URL parser would otherwise drop silently. */
function validateDraft(draft: FilterDraft): FilterErrors {
  const errors: FilterErrors = {};
  if (draft.q.trim() !== "" && normalizeSearchTerm(draft.q) === null) {
    errors.q = `Use at most ${SEARCH_TERM_MAX_LENGTH} characters and no asterisks.`;
  }
  const country = draft.country.trim();
  if (country !== "" && !/^[A-Za-z]{2}$/.test(country)) {
    errors.country = "Use a 2-letter country code, for example US";
  }
  const hasTicket = draft.ticket.trim() !== "";
  if (hasTicket && parseMajorUnitsToCents(draft.ticket) === null) {
    errors.ticket = "Enter a positive amount with at most 2 decimals";
  }
  if (hasTicket && draft.currency === "") {
    errors.currency = "Choose a currency for the ticket amount";
  }
  if (!hasTicket && draft.currency !== "") {
    errors.ticket = "Enter a ticket amount, or clear the currency";
  }
  return errors;
}

export function LpFilterBar({
  query,
}: {
  query: LpDirectoryQuery;
}): React.JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = React.useTransition();
  const [errors, setErrors] = React.useState<FilterErrors>({});

  const urlKey = toLpDirectorySearchParams({ ...query, page: 1 });
  const [syncedKey, setSyncedKey] = React.useState(urlKey);
  const [draft, setDraft] = React.useState<FilterDraft>(() => toDraft(query));
  // Re-sync the inputs when the URL filters change (back/forward, "Clear filters" links).
  if (syncedKey !== urlKey) {
    setSyncedKey(urlKey);
    setDraft(toDraft(query));
    setErrors({});
  }

  function update(patch: Partial<FilterDraft>): void {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function navigate(search: string): void {
    startTransition(() => {
      router.push(search ? `${pathname}?${search}` : pathname);
    });
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const nextErrors = validateDraft(draft);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }
    const next = parseLpDirectoryQuery({
      q: draft.q,
      strategies: draft.strategies,
      types: draft.types,
      country: draft.country,
      ticket: draft.ticket,
      currency: draft.currency,
      includeArchived: draft.includeArchived ? "true" : undefined,
    });
    navigate(toLpDirectorySearchParams(next));
  }

  const appliedCount = query.strategies.length + query.types.length;

  return (
    <form
      method="get"
      role="search"
      aria-label="Filter LP directory"
      aria-busy={isPending}
      noValidate
      onSubmit={handleSubmit}
      className="space-y-4 rounded-lg border border-border bg-card p-4 shadow-sm"
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <TextField
          label="Institution name"
          name="q"
          type="search"
          placeholder="Search by name"
          value={draft.q}
          error={errors.q}
          onChange={(event) => update({ q: event.target.value })}
        />
        <TextField
          label="Country code"
          name="country"
          maxLength={2}
          placeholder="US"
          className="uppercase"
          value={draft.country}
          error={errors.country}
          onChange={(event) => update({ country: event.target.value })}
        />
        <TextField
          label="Ticket amount"
          name="ticket"
          inputMode="decimal"
          placeholder="10,000,000"
          className="tabular-nums"
          hint="While filtering by ticket, LPs with unknown sizes are excluded."
          value={draft.ticket}
          error={errors.ticket}
          onChange={(event) => update({ ticket: event.target.value })}
        />
        <SelectField
          label="Ticket currency"
          name="currency"
          value={draft.currency}
          error={errors.currency}
          onChange={(event) => {
            const parsed = supportedCurrencySchema.safeParse(
              event.target.value,
            );
            update({ currency: parsed.success ? parsed.data : "" });
          }}
        >
          <option value="">Select currency</option>
          {supportedCurrencySchema.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </SelectField>
      </div>

      <details>
        <summary className="cursor-pointer text-sm font-medium text-foreground">
          Mandate strategies and institution types
          {appliedCount > 0 ? (
            <span className="ml-1 tabular-nums">({appliedCount} applied)</span>
          ) : null}
        </summary>
        <div className="mt-3 space-y-4">
          <CheckboxGroup
            legend="Mandate strategies (matches any)"
            name="strategies"
            options={investmentStrategySchema.options}
            labels={STRATEGY_LABELS}
            selected={draft.strategies}
            onChange={(strategies) => update({ strategies })}
          />
          <CheckboxGroup
            legend="Institution types (matches any)"
            name="types"
            options={lpInstitutionTypeSchema.options}
            labels={INSTITUTION_TYPE_LABELS}
            selected={draft.types}
            onChange={(types) => update({ types })}
          />
        </div>
      </details>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            name="includeArchived"
            value="true"
            checked={draft.includeArchived}
            onChange={(event) =>
              update({ includeArchived: event.target.checked })
            }
            className="h-4 w-4 rounded border-input accent-primary"
          />
          <span>Include archived institutions</span>
        </label>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isPending}
            onClick={() => {
              setDraft(toDraft(parseLpDirectoryQuery({})));
              setErrors({});
              navigate("");
            }}
          >
            Clear
          </Button>
          <Button type="submit" size="sm" disabled={isPending}>
            {isPending ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <Search aria-hidden="true" />
            )}
            <span>{isPending ? "Applying..." : "Apply filters"}</span>
          </Button>
        </div>
      </div>
    </form>
  );
}
