"use client";

import * as React from "react";
import type { z } from "zod";

import type { ActionResult } from "@/lib/schemas/common";

export interface CrmActionFailure {
  code?: string;
  message: string;
}

export interface CrmSubmitOptions<TInput, TData> {
  /** Shared Zod contract. Used for field feedback only; the action re-validates. */
  schema: z.ZodTypeAny;
  /** Raw form input (major-unit strings are sent as typed, never pre-converted). */
  input: TInput;
  action: (input: TInput) => Promise<ActionResult<TData>>;
  onSuccess: (data: TData) => void;
}

export interface CrmActionState {
  fieldErrors: Record<string, string[]>;
  failure: CrmActionFailure | null;
  isPending: boolean;
  reset: () => void;
  submit: <TInput, TData>(options: CrmSubmitOptions<TInput, TData>) => void;
}

export function useCrmAction(): CrmActionState {
  const [fieldErrors, setFieldErrors] = React.useState<
    Record<string, string[]>
  >({});
  const [failure, setFailure] = React.useState<CrmActionFailure | null>(null);
  const [isPending, startTransition] = React.useTransition();

  const reset = React.useCallback((): void => {
    setFieldErrors({});
    setFailure(null);
  }, []);

  function submit<TInput, TData>({
    schema,
    input,
    action,
    onSuccess,
  }: CrmSubmitOptions<TInput, TData>): void {
    if (isPending) {
      return;
    }
    reset();

    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      const errors: Record<string, string[]> = {};
      for (const [key, messages] of Object.entries(
        parsed.error.flatten().fieldErrors,
      )) {
        if (Array.isArray(messages) && messages.length > 0) {
          errors[key] = messages as string[];
        }
      }
      setFieldErrors(errors);
      setFailure({
        code: "VALIDATION_ERROR",
        message: "Please review the highlighted fields.",
      });
      return;
    }

    startTransition(async () => {
      try {
        const result = await action(input);
        if (!result.success) {
          setFieldErrors(result.fieldErrors ?? {});
          setFailure({ code: result.code, message: result.error });
          return;
        }
        onSuccess(result.data);
      } catch {
        setFailure({
          message:
            "The request did not complete. Check your connection, reload the page, and confirm the current values before retrying.",
        });
      }
    });
  }

  return { fieldErrors, failure, isPending, reset, submit };
}
