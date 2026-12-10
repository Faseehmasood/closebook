"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { z } from "zod";

import {
  type PipelineActionFailure,
  type PipelineSubmitOptions,
  reportInvalidFields,
  runPipelineSubmit,
  toFieldErrors,
} from "@/hooks/pipeline-action-runner";

export type { PipelineActionFailure, PipelineSubmitOptions } from "@/hooks/pipeline-action-runner";

export interface PipelineActionState {
  fieldErrors: Record<string, string[]>;
  failure: PipelineActionFailure | null;
  isPending: boolean;
  reset: () => void;
  /** Surfaces client-side field errors (for example before a request id is generated). */
  reportInvalid: (error: z.ZodError) => void;
  reportFieldErrors: (errors: Record<string, string[]>) => void;
  /** `true` only when the Server Action was actually called (not blocked or invalid). */
  submit: <TInput, TData>(options: PipelineSubmitOptions<TInput, TData>) => boolean;
}

/**
 * Pending/error state for the pipeline Server Actions. Double submits are blocked twice: a
 * synchronous ref (two clicks in the same tick) and `isPending` (disabled + aria-busy in the
 * UI). The submit logic itself lives in `runPipelineSubmit` (React-free, unit tested).
 */
export function usePipelineAction(): PipelineActionState {
  const router = useRouter();
  const inFlight = React.useRef(false);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string[]>>({});
  const [failure, setFailure] = React.useState<PipelineActionFailure | null>(null);
  const [isPending, startTransition] = React.useTransition();

  const reset = React.useCallback((): void => {
    setFieldErrors({});
    setFailure(null);
  }, []);

  const reportFieldErrors = React.useCallback((errors: Record<string, string[]>): void => {
    reportInvalidFields({ setFieldErrors, setFailure }, errors);
  }, []);

  const reportInvalid = React.useCallback(
    (error: z.ZodError): void => reportFieldErrors(toFieldErrors(error)),
    [reportFieldErrors],
  );

  function submit<TInput, TData>(options: PipelineSubmitOptions<TInput, TData>): boolean {
    return runPipelineSubmit(
      {
        inFlight,
        isPending,
        setFieldErrors,
        setFailure,
        refresh: () => router.refresh(),
        startTransition,
      },
      options,
    );
  }

  return { fieldErrors, failure, isPending, reset, reportInvalid, reportFieldErrors, submit };
}
