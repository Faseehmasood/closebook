"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { CrmActionFailure } from "@/hooks/use-crm-action";
import { pipelineErrorGuidance } from "@/lib/schemas/pipeline-ui";

const FAILURE_COPY: Record<string, string> = {
  STALE_WRITE:
    "Someone else changed this record after you opened it, so nothing was saved. Load the latest version, then apply your change again.",
  CONFLICT_RETRY:
    "Another update collided with this one, for example two primary contacts being set at once. Nothing was saved. Please try again.",
  DUPLICATE_NAME:
    "That name is already in use in this workspace. Choose a different name.",
  DUPLICATE_EMAIL:
    "Another active contact at this institution already uses that email. Choose a different email.",
  ARCHIVED_RECORD:
    "This record, or the institution it belongs to, is archived and read-only. Load the latest version to see its current state.",
  SANDBOX_LOCKED:
    "This is a read-only sandbox workspace, so nothing was changed.",
  FORBIDDEN:
    "Your role does not allow this action. Ask a GP Owner or GP Admin.",
  NOT_FOUND: "This record no longer exists or you no longer have access to it.",
};

/** Cycle 3 actions that can be blocked by the Cycle 4 pipeline guards: show the next step. */
const PIPELINE_GUARD_CODES: readonly string[] = [
  "HARD_CAP_BELOW_CLOSED",
  "FUND_HAS_OPEN_PIPELINE",
  "LP_HAS_OPEN_PIPELINE",
];

const RELOADABLE_CODES: readonly string[] = [
  "STALE_WRITE",
  "ARCHIVED_RECORD",
  "NOT_FOUND",
];

export interface FormAlertProps {
  failure: CrmActionFailure | null;
  /** Called together with the refresh, e.g. to close a form holding outdated values. */
  onReload?: () => void;
}

export function FormAlert({
  failure,
  onReload,
}: FormAlertProps): React.JSX.Element | null {
  const router = useRouter();
  const [isReloading, startTransition] = React.useTransition();

  if (!failure) {
    return null;
  }

  const code = failure.code ?? "";
  const guardHint = PIPELINE_GUARD_CODES.includes(code)
    ? pipelineErrorGuidance(code)
    : null;

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive"
    >
      <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1">
        {FAILURE_COPY[code] ?? failure.message}
        {guardHint ? (
          <span className="mt-0.5 block font-medium">
            {guardHint.title}. {guardHint.hint}
          </span>
        ) : null}
      </span>
      {RELOADABLE_CODES.includes(code) ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isReloading}
          onClick={() =>
            startTransition(() => {
              router.refresh();
              onReload?.();
            })
          }
        >
          <RefreshCw aria-hidden="true" />
          <span>Load latest version</span>
        </Button>
      ) : null}
    </div>
  );
}

export function SuccessNote({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs text-emerald-950"
    >
      <CheckCircle2
        aria-hidden="true"
        className="h-4 w-4 shrink-0 text-emerald-800"
      />
      <span>{children}</span>
    </div>
  );
}
