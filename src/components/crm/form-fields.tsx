"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input, type InputProps } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, type SelectProps } from "@/components/ui/select";

interface FieldMeta {
  label: string;
  error?: string;
  hint?: string;
}

interface FieldIds {
  id: string;
  errorId: string;
  hintId: string;
  describedBy: string | undefined;
}

function useFieldIds(error?: string, hint?: string): FieldIds {
  const id = React.useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy =
    [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") ||
    undefined;
  return { id, errorId, hintId, describedBy };
}

function FieldNotes({
  error,
  hint,
  ids,
}: {
  error?: string;
  hint?: string;
  ids: FieldIds;
}): React.JSX.Element {
  return (
    <>
      {hint ? (
        <p id={ids.hintId} className="text-[11px] text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={ids.errorId} className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function TextField({
  label,
  error,
  hint,
  ...props
}: FieldMeta & Omit<InputProps, "id">): React.JSX.Element {
  const ids = useFieldIds(error, hint);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={ids.id}>{label}</Label>
      <Input
        id={ids.id}
        autoComplete="off"
        aria-invalid={Boolean(error)}
        aria-describedby={ids.describedBy}
        {...props}
      />
      <FieldNotes error={error} hint={hint} ids={ids} />
    </div>
  );
}

export function SelectField({
  label,
  error,
  hint,
  children,
  ...props
}: FieldMeta & Omit<SelectProps, "id">): React.JSX.Element {
  const ids = useFieldIds(error, hint);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={ids.id}>{label}</Label>
      <Select
        id={ids.id}
        aria-invalid={Boolean(error)}
        aria-describedby={ids.describedBy}
        {...props}
      >
        {children}
      </Select>
      <FieldNotes error={error} hint={hint} ids={ids} />
    </div>
  );
}

export interface CheckboxGroupProps<TValue extends string> {
  legend: string;
  name: string;
  options: readonly TValue[];
  labels: Record<TValue, string>;
  selected: readonly TValue[];
  onChange: (next: TValue[]) => void;
  disabled?: boolean;
  error?: string;
}

export function CheckboxGroup<TValue extends string>({
  legend,
  name,
  options,
  labels,
  selected,
  onChange,
  disabled,
  error,
}: CheckboxGroupProps<TValue>): React.JSX.Element {
  const errorId = React.useId();
  return (
    <fieldset
      className="space-y-2"
      aria-describedby={error ? errorId : undefined}
    >
      <legend className="text-sm font-medium text-foreground">{legend}</legend>
      <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
        {options.map((option) => (
          <label
            key={option}
            className="flex items-center gap-2 text-xs text-foreground"
          >
            <input
              type="checkbox"
              name={name}
              value={option}
              checked={selected.includes(option)}
              disabled={disabled}
              onChange={(event) =>
                onChange(
                  options.filter((candidate) =>
                    candidate === option
                      ? event.target.checked
                      : selected.includes(candidate),
                  ),
                )
              }
              className="h-4 w-4 rounded border-input accent-primary"
            />
            <span>{labels[option]}</span>
          </label>
        ))}
      </div>
      {error ? (
        <p id={errorId} className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

export function FormButtons({
  isPending,
  submitLabel,
  onCancel,
}: {
  isPending: boolean;
  submitLabel: string;
  onCancel: () => void;
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="submit" size="sm" disabled={isPending}>
        {isPending ? (
          <Loader2 aria-hidden="true" className="animate-spin" />
        ) : null}
        <span>{isPending ? "Saving..." : submitLabel}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={isPending}
        onClick={onCancel}
      >
        Cancel
      </Button>
    </div>
  );
}

/** Inline confirmation buttons for archive and delete flows. */
export function ConfirmButtons({
  isPending,
  confirmLabel,
  destructive = false,
  onConfirm,
  onCancel,
}: {
  isPending: boolean;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  return (
    <div className="flex gap-2">
      <Button
        type="button"
        size="sm"
        variant={destructive ? "destructive" : "default"}
        disabled={isPending}
        onClick={onConfirm}
      >
        {isPending ? (
          <Loader2 aria-hidden="true" className="animate-spin" />
        ) : null}
        <span>{confirmLabel}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        autoFocus
        disabled={isPending}
        onClick={onCancel}
      >
        Cancel
      </Button>
    </div>
  );
}
