"use client";

import * as React from "react";

import { createFundAction, updateFundAction } from "@/actions/funds";
import { CreatePanel } from "@/components/crm/create-panel";
import { FormAlert, SuccessNote } from "@/components/crm/form-feedback";
import {
  FormButtons,
  SelectField,
  TextField,
} from "@/components/crm/form-fields";
import { FUND_STATUS_LABELS, STRATEGY_LABELS } from "@/components/crm/labels";
import { useCrmAction } from "@/hooks/use-crm-action";
import {
  type SupportedCurrency,
  supportedCurrencySchema,
} from "@/lib/schemas/common";
import {
  centsToMajorUnitsString,
  createFundSchema,
  type FundDTO,
  type FundStatus,
  fundStatusSchema,
  type InvestmentStrategy,
  investmentStrategySchema,
  updateFundSchema,
} from "@/lib/schemas/crm";

/** Archiving is a separate, confirmed action, so forms never offer "archived". */
export const EDITABLE_FUND_STATUSES: readonly FundStatus[] =
  fundStatusSchema.options.filter((status) => status !== "archived");

interface FundFormProps {
  organizationId: string;
  /** Present for edits; omitted for creation. */
  fund?: FundDTO;
  defaultCurrency: SupportedCurrency;
  onSaved: (fund: FundDTO) => void;
  onCancel: () => void;
}

export function FundForm({
  organizationId,
  fund,
  defaultCurrency,
  onSaved,
  onCancel,
}: FundFormProps): React.JSX.Element {
  const { fieldErrors, failure, isPending, submit } = useCrmAction();
  // Snapshot the version the user started from so a background refresh cannot mask a stale edit.
  const [snapshot] = React.useState(fund);
  const [name, setName] = React.useState(snapshot?.name ?? "");
  const [strategy, setStrategy] = React.useState<InvestmentStrategy>(
    snapshot?.strategy ?? "buyout",
  );
  const [vintageYear, setVintageYear] = React.useState(
    snapshot?.vintageYear?.toString() ?? "",
  );
  const [currency, setCurrency] = React.useState<SupportedCurrency>(
    snapshot?.currency ?? defaultCurrency,
  );
  const [targetSize, setTargetSize] = React.useState(
    snapshot ? centsToMajorUnitsString(snapshot.targetSizeCents) : "",
  );
  const [hardCap, setHardCap] = React.useState(
    snapshot && snapshot.hardCapCents !== null
      ? centsToMajorUnitsString(snapshot.hardCapCents)
      : "",
  );
  const [status, setStatus] = React.useState<FundStatus>(
    snapshot?.status ?? "planning",
  );

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const shared = {
      organizationId,
      name,
      strategy,
      vintageYear,
      targetSize,
      hardCap,
      status,
    };
    if (snapshot) {
      submit({
        schema: updateFundSchema,
        input: {
          ...shared,
          fundId: snapshot.id,
          expectedRowVersion: snapshot.rowVersion,
        },
        action: updateFundAction,
        onSuccess: (data) => onSaved(data.fund),
      });
      return;
    }
    submit({
      schema: createFundSchema,
      input: { ...shared, currency },
      action: createFundAction,
      onSuccess: (data) => onSaved(data.fund),
    });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="max-w-[720px] space-y-4">
      <FormAlert failure={failure} onReload={snapshot ? onCancel : undefined} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <TextField
          label="Fund name"
          name="name"
          autoFocus
          placeholder="Redwood Crest Flagship IV"
          value={name}
          disabled={isPending}
          error={fieldErrors["name"]?.[0]}
          onChange={(event) => setName(event.target.value)}
        />
        <SelectField
          label="Strategy"
          name="strategy"
          value={strategy}
          disabled={isPending}
          error={fieldErrors["strategy"]?.[0]}
          onChange={(event) => {
            const parsed = investmentStrategySchema.safeParse(
              event.target.value,
            );
            if (parsed.success) setStrategy(parsed.data);
          }}
        >
          {investmentStrategySchema.options.map((option) => (
            <option key={option} value={option}>
              {STRATEGY_LABELS[option]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Status"
          name="status"
          value={status}
          disabled={isPending}
          error={fieldErrors["status"]?.[0]}
          onChange={(event) => {
            const parsed = fundStatusSchema.safeParse(event.target.value);
            if (parsed.success) setStatus(parsed.data);
          }}
        >
          {EDITABLE_FUND_STATUSES.map((option) => (
            <option key={option} value={option}>
              {FUND_STATUS_LABELS[option]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Currency"
          name="currency"
          value={currency}
          disabled={isPending || snapshot !== undefined}
          hint={
            snapshot
              ? "Currency cannot be changed after a fund is created."
              : "Cannot be changed later."
          }
          error={fieldErrors["currency"]?.[0]}
          onChange={(event) => {
            const parsed = supportedCurrencySchema.safeParse(
              event.target.value,
            );
            if (parsed.success) setCurrency(parsed.data);
          }}
        >
          {supportedCurrencySchema.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Target size"
          name="targetSize"
          inputMode="decimal"
          className="tabular-nums"
          placeholder="500,000,000"
          hint="Whole currency units, up to 2 decimals."
          value={targetSize}
          disabled={isPending}
          error={fieldErrors["targetSize"]?.[0]}
          onChange={(event) => setTargetSize(event.target.value)}
        />
        <TextField
          label="Hard cap (optional)"
          name="hardCap"
          inputMode="decimal"
          className="tabular-nums"
          value={hardCap}
          disabled={isPending}
          error={fieldErrors["hardCap"]?.[0]}
          onChange={(event) => setHardCap(event.target.value)}
        />
        <TextField
          label="Vintage year (optional)"
          name="vintageYear"
          inputMode="numeric"
          maxLength={4}
          className="tabular-nums"
          value={vintageYear}
          disabled={isPending}
          error={fieldErrors["vintageYear"]?.[0]}
          onChange={(event) => setVintageYear(event.target.value)}
        />
      </div>
      <FormButtons
        isPending={isPending}
        submitLabel={snapshot ? "Save changes" : "Create fund"}
        onCancel={onCancel}
      />
    </form>
  );
}

export function CreateFundPanel({
  toggleId,
  organizationId,
  defaultCurrency,
}: {
  toggleId: string;
  organizationId: string;
  defaultCurrency: SupportedCurrency;
}): React.JSX.Element {
  return (
    <CreatePanel toggleId={toggleId} buttonLabel="New fund" title="Create fund">
      {(close) => (
        <FundForm
          organizationId={organizationId}
          defaultCurrency={defaultCurrency}
          onCancel={() => close()}
          onSaved={(fund) =>
            close(<SuccessNote>Created {fund.name}.</SuccessNote>)
          }
        />
      )}
    </CreatePanel>
  );
}
