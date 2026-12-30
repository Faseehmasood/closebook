"use client";

import * as React from "react";
import Link from "next/link";

import {
  createLpInstitutionAction,
  updateLpInstitutionAction,
} from "@/actions/lp-crm";
import { CreatePanel } from "@/components/crm/create-panel";
import { FormAlert, SuccessNote } from "@/components/crm/form-feedback";
import {
  CheckboxGroup,
  FormButtons,
  SelectField,
  TextField,
} from "@/components/crm/form-fields";
import {
  INSTITUTION_TYPE_LABELS,
  STRATEGY_LABELS,
} from "@/components/crm/labels";
import { useCrmAction } from "@/hooks/use-crm-action";
import {
  type SupportedCurrency,
  supportedCurrencySchema,
} from "@/lib/schemas/common";
import {
  centsToMajorUnitsString,
  createLpInstitutionSchema,
  type InvestmentStrategy,
  investmentStrategySchema,
  type LpInstitutionDTO,
  type LpInstitutionType,
  lpInstitutionTypeSchema,
  updateLpInstitutionSchema,
} from "@/lib/schemas/crm";

function centsToInput(cents: number | null | undefined): string {
  return typeof cents === "number" ? centsToMajorUnitsString(cents) : "";
}

interface LpInstitutionFormProps {
  organizationId: string;
  institution?: LpInstitutionDTO;
  onSaved: (institution: LpInstitutionDTO) => void;
  onCancel: () => void;
}

export function LpInstitutionForm({
  organizationId,
  institution,
  onSaved,
  onCancel,
}: LpInstitutionFormProps): React.JSX.Element {
  const { fieldErrors, failure, isPending, submit } = useCrmAction();
  // Snapshot the version the user started from so a background refresh cannot mask a stale edit.
  const [snapshot] = React.useState(institution);
  const [name, setName] = React.useState(snapshot?.name ?? "");
  const [institutionType, setInstitutionType] =
    React.useState<LpInstitutionType>(
      snapshot?.institutionType ?? "public_pension",
    );
  const [countryCode, setCountryCode] = React.useState(
    snapshot?.countryCode ?? "",
  );
  const [strategies, setStrategies] = React.useState<InvestmentStrategy[]>(
    snapshot?.mandateStrategies ?? [],
  );
  const [currency, setCurrency] = React.useState<SupportedCurrency | "">(
    snapshot?.checkSizeCurrency ?? "",
  );
  const [min, setMin] = React.useState(
    centsToInput(snapshot?.checkSizeMinCents),
  );
  const [max, setMax] = React.useState(
    centsToInput(snapshot?.checkSizeMaxCents),
  );

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const shared = {
      organizationId,
      name,
      institutionType,
      countryCode,
      mandateStrategies: strategies,
      checkSizeCurrency: currency === "" ? null : currency,
      checkSizeMin: min,
      checkSizeMax: max,
    };
    if (snapshot) {
      submit({
        schema: updateLpInstitutionSchema,
        input: {
          ...shared,
          institutionId: snapshot.id,
          expectedRowVersion: snapshot.rowVersion,
        },
        action: updateLpInstitutionAction,
        onSuccess: (data) => onSaved(data.institution),
      });
      return;
    }
    submit({
      schema: createLpInstitutionSchema,
      input: shared,
      action: createLpInstitutionAction,
      onSuccess: (data) => onSaved(data.institution),
    });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="max-w-[720px] space-y-4">
      <FormAlert failure={failure} onReload={snapshot ? onCancel : undefined} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <TextField
          label="Institution name"
          name="name"
          autoFocus
          placeholder="Borealis University Endowment"
          value={name}
          disabled={isPending}
          error={fieldErrors["name"]?.[0]}
          onChange={(event) => setName(event.target.value)}
        />
        <SelectField
          label="Institution type"
          name="institutionType"
          value={institutionType}
          disabled={isPending}
          error={fieldErrors["institutionType"]?.[0]}
          onChange={(event) => {
            const parsed = lpInstitutionTypeSchema.safeParse(
              event.target.value,
            );
            if (parsed.success) setInstitutionType(parsed.data);
          }}
        >
          {lpInstitutionTypeSchema.options.map((option) => (
            <option key={option} value={option}>
              {INSTITUTION_TYPE_LABELS[option]}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Country code (optional)"
          name="countryCode"
          maxLength={2}
          placeholder="US"
          className="uppercase"
          value={countryCode}
          disabled={isPending}
          error={fieldErrors["countryCode"]?.[0]}
          onChange={(event) => setCountryCode(event.target.value)}
        />
        <SelectField
          label="Ticket currency"
          name="checkSizeCurrency"
          value={currency}
          disabled={isPending}
          hint="Required when a minimum or maximum is entered."
          error={fieldErrors["checkSizeCurrency"]?.[0]}
          onChange={(event) => {
            const parsed = supportedCurrencySchema.safeParse(
              event.target.value,
            );
            setCurrency(parsed.success ? parsed.data : "");
          }}
        >
          <option value="">No ticket size</option>
          {supportedCurrencySchema.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Minimum ticket (optional)"
          name="checkSizeMin"
          inputMode="decimal"
          className="tabular-nums"
          placeholder="5,000,000"
          value={min}
          disabled={isPending}
          error={fieldErrors["checkSizeMin"]?.[0]}
          onChange={(event) => setMin(event.target.value)}
        />
        <TextField
          label="Maximum ticket (optional)"
          name="checkSizeMax"
          inputMode="decimal"
          className="tabular-nums"
          placeholder="25,000,000"
          value={max}
          disabled={isPending}
          error={fieldErrors["checkSizeMax"]?.[0]}
          onChange={(event) => setMax(event.target.value)}
        />
      </div>
      <CheckboxGroup
        legend="Mandate strategies"
        name="mandateStrategies"
        options={investmentStrategySchema.options}
        labels={STRATEGY_LABELS}
        selected={strategies}
        onChange={setStrategies}
        disabled={isPending}
        error={fieldErrors["mandateStrategies"]?.[0]}
      />
      <FormButtons
        isPending={isPending}
        submitLabel={snapshot ? "Save changes" : "Add institution"}
        onCancel={onCancel}
      />
    </form>
  );
}

export function CreateLpInstitutionPanel({
  toggleId,
  organizationId,
  orgSlug,
}: {
  toggleId: string;
  organizationId: string;
  orgSlug: string;
}): React.JSX.Element {
  return (
    <CreatePanel
      toggleId={toggleId}
      buttonLabel="New LP institution"
      title="Add LP institution"
    >
      {(close) => (
        <LpInstitutionForm
          organizationId={organizationId}
          onCancel={() => close()}
          onSaved={(institution) =>
            close(
              <SuccessNote>
                Added {institution.name}.{" "}
                <Link
                  href={`/app/${orgSlug}/lps/${institution.id}`}
                  className="font-semibold underline underline-offset-4"
                >
                  Open record and add contacts
                </Link>
              </SuccessNote>,
            )
          }
        />
      )}
    </CreatePanel>
  );
}
