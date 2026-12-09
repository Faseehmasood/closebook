import type { z } from "zod";

import { recordDealCloseAction } from "@/actions/pipeline";
import type { HostNotice } from "@/components/pipeline/types";
import type { PipelineSubmitOptions } from "@/hooks/pipeline-action-runner";
import { recordDealCloseSchema } from "@/lib/schemas/pipeline";
import {
  type CloseAttempt,
  closeFingerprint,
  resolveCloseAttempt,
} from "@/lib/schemas/pipeline-ui";

/**
 * The record-close dialog's submit handler, React-free so tests drive the exact code the
 * dialog runs (with a mocked `recordDealCloseAction`).
 *
 * Request-id rules:
 * - an identical payload (double click, unchanged retry after a failure) reuses the id, so the
 *   server replays instead of double-recording;
 * - a changed payload gets a fresh id;
 * - a newly opened dialog starts with `attemptRef.current = null`, so it gets a fresh id;
 * - a successful close clears the attempt.
 * The id is generated only here (an event handler), never during render.
 */
export interface CloseFormValues {
  amount: string;
  closeNumber: string;
  closedOn: string;
}

export interface RecordCloseSubmitContext {
  organizationId: string;
  deal: { id: string; rowVersion: number };
  attemptRef: { current: CloseAttempt | null };
  generateId: () => string;
  reportInvalid: (error: z.ZodError) => void;
  /** Returns `true` only when the request was actually sent. */
  submit: <TInput, TData>(options: PipelineSubmitOptions<TInput, TData>) => boolean;
  onComplete: (notice: HostNotice) => void;
}

const FIELDS_SCHEMA = recordDealCloseSchema.pick({
  amount: true,
  closeNumber: true,
  closedOn: true,
});

export function submitRecordClose(ctx: RecordCloseSubmitContext, values: CloseFormValues): void {
  const fields = FIELDS_SCHEMA.safeParse(values);
  if (!fields.success) {
    ctx.reportInvalid(fields.error);
    return;
  }

  const attempt = resolveCloseAttempt(
    ctx.attemptRef.current,
    closeFingerprint({
      dealId: ctx.deal.id,
      expectedRowVersion: ctx.deal.rowVersion,
      amountCents: fields.data.amount,
      closeNumber: fields.data.closeNumber,
      closedOn: fields.data.closedOn,
    }),
    ctx.generateId,
  );

  const sent = ctx.submit({
    schema: recordDealCloseSchema,
    input: {
      organizationId: ctx.organizationId,
      dealId: ctx.deal.id,
      expectedRowVersion: ctx.deal.rowVersion,
      amount: values.amount,
      closeNumber: values.closeNumber,
      closedOn: values.closedOn,
      clientRequestId: attempt.requestId,
    },
    action: recordDealCloseAction,
    onSuccess: (result) => {
      ctx.attemptRef.current = null;
      // The notice component runs `interpretCloseResult`: a replay of a since-voided close is
      // informational, never a "closed" success.
      ctx.onComplete({ type: "close", result });
    },
  });
  // Remember the attempt only for a request that was actually sent: a submit blocked by the
  // in-flight guard (or invalid) must not replace the pending attempt's id. `onSuccess` runs
  // after an await, so it always clears the attempt AFTER this assignment.
  if (sent) {
    ctx.attemptRef.current = attempt;
  }
}
