import type { z } from "zod";

import type { ActionResult } from "@/lib/schemas/common";

/**
 * React-free core of `usePipelineAction` (no hooks, no DOM), so the exact submit path the
 * dialogs use can be exercised in node tests. The hook supplies real state setters, the router
 * refresh and `startTransition`.
 */
export interface PipelineActionFailure {
  code?: string;
  message: string;
}

export interface PipelineSubmitOptions<TInput, TData> {
  /** Shared Zod contract. Used for field feedback only; the Server Action re-validates. */
  schema: z.ZodTypeAny;
  input: TInput;
  action: (input: TInput) => Promise<ActionResult<TData>>;
  onSuccess: (data: TData) => void;
}

export interface PipelineRunnerContext {
  /** Synchronous guard: blocks a second submit in the same tick (double click). */
  inFlight: { current: boolean };
  /** React pending state, for a submit after a re-render while still pending. */
  isPending: boolean;
  setFieldErrors: (errors: Record<string, string[]>) => void;
  setFailure: (failure: PipelineActionFailure | null) => void;
  refresh: () => void;
  startTransition: (callback: () => Promise<void>) => void;
}

export const NETWORK_FAILURE_MESSAGE =
  "The request did not complete. Check your connection, reload the page, and confirm the current values before retrying.";

export function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const [key, messages] of Object.entries(error.flatten().fieldErrors)) {
    if (Array.isArray(messages) && messages.length > 0) {
      errors[key] = messages as string[];
    }
  }
  return errors;
}

export function reportInvalidFields(
  ctx: Pick<PipelineRunnerContext, "setFieldErrors" | "setFailure">,
  errors: Record<string, string[]>,
): void {
  ctx.setFieldErrors(errors);
  ctx.setFailure({ code: "VALIDATION_ERROR", message: "Please review the highlighted fields." });
}

/**
 * Runs one Server Action submit. Returns `false` when the submit was not dispatched (already
 * in flight, or invalid input), `true` when the action was called. A stale or successful write
 * refreshes the route so the page shows the truth.
 */
export function runPipelineSubmit<TInput, TData>(
  ctx: PipelineRunnerContext,
  { schema, input, action, onSuccess }: PipelineSubmitOptions<TInput, TData>,
): boolean {
  if (ctx.inFlight.current || ctx.isPending) {
    return false;
  }
  ctx.setFieldErrors({});
  ctx.setFailure(null);

  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    reportInvalidFields(ctx, toFieldErrors(parsed.error));
    return false;
  }

  ctx.inFlight.current = true;
  ctx.startTransition(async () => {
    try {
      const result = await action(input);
      if (!result.success) {
        ctx.setFieldErrors(result.fieldErrors ?? {});
        ctx.setFailure({ code: result.code, message: result.error });
        if (result.code === "STALE_WRITE") {
          ctx.refresh();
        }
        return;
      }
      onSuccess(result.data);
      ctx.refresh();
    } catch {
      ctx.setFailure({ message: NETWORK_FAILURE_MESSAGE });
    } finally {
      ctx.inFlight.current = false;
    }
  });
  return true;
}
