"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DRAFT_ACTION_LABELS } from "@/components/vdr/vdr-copy";
import { type DraftFeedbackResult, runDraftAction } from "@/components/vdr/vdr-feedback";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import type { DraftActionKind } from "@/components/vdr/vdr-rows";

export interface DraftActionButtonsProps {
  organizationId: string;
  versionId: string;
  /** For accessible names, e.g. "Pitch Deck, version 2". */
  label: string;
  actions: readonly DraftActionKind[];
  /** Initial feedback (e.g. from the upload dialog), shown above the buttons. */
  initialResult?: DraftFeedbackResult | null;
}

export function DraftActionButtons({
  organizationId,
  versionId,
  label,
  actions,
  initialResult = null,
}: DraftActionButtonsProps): React.JSX.Element | null {
  const router = useRouter();
  const [pending, setPending] = React.useState<DraftActionKind | null>(null);
  const [result, setResult] = React.useState<DraftFeedbackResult | null>(initialResult);
  const inFlight = React.useRef(false);

  async function run(kind: Exclude<DraftActionKind, "none">): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(kind);
    const next = await runDraftAction(kind, organizationId, versionId);
    inFlight.current = false;
    setPending(null);
    setResult(next);
    if (next.refresh) router.refresh();
  }

  const visible: Exclude<DraftActionKind, "none">[] = (
    result ? (result.next ? [result.next] : []) : actions
  ).filter((action): action is Exclude<DraftActionKind, "none"> => action !== "none");

  if (visible.length === 0 && !result) return null;

  return (
    <div className="space-y-2">
      {result ? (
        <VdrNotice tone={result.feedback.tone} title={result.feedback.title}>
          {result.feedback.message}
        </VdrNotice>
      ) : null}
      {visible.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {visible.map((kind) => {
            const isThis = pending === kind;
            return (
              <Button
                key={kind}
                type="button"
                size="sm"
                variant={kind === "retry_finalize" ? "outline" : "destructive"}
                disabled={pending !== null}
                aria-busy={isThis}
                aria-label={`${DRAFT_ACTION_LABELS[kind]}: ${label}`}
                onClick={() => {
                  void run(kind);
                }}
              >
                {isThis ? (
                  <Loader2 aria-hidden="true" className="animate-spin" />
                ) : kind === "retry_finalize" ? (
                  <RefreshCw aria-hidden="true" />
                ) : (
                  <Trash2 aria-hidden="true" />
                )}
                <span>{DRAFT_ACTION_LABELS[kind]}</span>
              </Button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
