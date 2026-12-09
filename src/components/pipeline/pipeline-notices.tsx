import * as React from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, Info, ShieldAlert } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { PipelineMutationDTO } from "@/lib/schemas/pipeline";
import {
  interpretCloseResult,
  pipelineErrorGuidance,
} from "@/lib/schemas/pipeline-ui";

export function PipelineAccessRestricted({
  orgSlug,
}: {
  orgSlug: string;
}): React.JSX.Element {
  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader className="space-y-3">
        <ShieldAlert aria-hidden="true" className="h-6 w-6 text-primary" />
        <CardTitle as="h2" className="text-xl">
          Access Restricted
        </CardTitle>
        <CardDescription>
          The capital pipeline is internal to the GP team. External LP accounts
          cannot view deals or commitments.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Link
          href={`/app/${orgSlug}`}
          className={buttonVariants({ variant: "outline" })}
        >
          Back to Overview
        </Link>
      </CardContent>
    </Card>
  );
}

export interface PipelineFailureView {
  code?: string;
  message: string;
}

/**
 * Accessible error region for a failed pipeline action. The sentence comes from the server
 * action's fixed message and the hint from `pipelineErrorGuidance`; nothing is invented here.
 */
export function PipelineActionAlert({
  failure,
}: {
  failure: PipelineFailureView | null;
}): React.JSX.Element | null {
  if (!failure) return null;
  const guidance = pipelineErrorGuidance(failure.code);
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive"
    >
      <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 space-y-0.5">
        {guidance ? <p className="font-semibold">{guidance.title}</p> : null}
        <p>{failure.message}</p>
        {guidance ? <p>{guidance.hint}</p> : null}
        {failure.code === "STALE_WRITE" ? (
          <p>The latest data has been reloaded. Close this dialog, review it, then retry.</p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Result of a record-close action after `interpretCloseResult`. A replay of a close that was
 * voided since is shown as an informational notice and NEVER as a success or "closed" state.
 */
export function CloseResultNotice({
  result,
}: {
  result: PipelineMutationDTO;
}): React.JSX.Element {
  const { kind, message } = interpretCloseResult(result);

  if (kind === "recorded") {
    return (
      <div
        role="status"
        data-result-kind={kind}
        className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs text-emerald-950"
      >
        <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-800" />
        <p>{message}</p>
      </div>
    );
  }

  const isVoided = kind === "replayed_voided";
  return (
    <div
      role="status"
      data-result-kind={kind}
      className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-950"
    >
      <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="space-y-0.5">
        <p className="font-semibold">
          {isVoided ? "Already voided, nothing changed" : "Already on record, nothing changed"}
        </p>
        <p>{message}</p>
      </div>
    </div>
  );
}
