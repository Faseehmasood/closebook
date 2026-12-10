"use client";

import * as React from "react";
import { ExternalLink, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { openVdrDocument } from "@/components/vdr/vdr-runners";

/** Opens a URL in a new tab without giving it a handle back to this page. */
export function openInNewTab(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

export interface OpenPdfButtonProps {
  organizationId: string;
  documentId: string;
  /** Accessible name suffix, e.g. the document title. */
  title: string;
  disabled?: boolean;
  disabledReason?: string;
}

/**
 * A button (never a link): the short-lived URL is requested by a POST Server Action ONLY inside
 * the click handler and handed straight to `window.open`. Nothing is prefetched, kept in state
 * or logged, and server HTML never contains a signing URL.
 */
export function OpenPdfButton({
  organizationId,
  documentId,
  title,
  disabled = false,
  disabledReason,
}: OpenPdfButtonProps): React.JSX.Element {
  const [isPending, setIsPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const inFlight = React.useRef(false);
  const errorId = React.useId();
  const reasonId = React.useId();

  async function handleClick(): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setIsPending(true);
    setError(null);
    const outcome = await openVdrDocument(organizationId, documentId, openInNewTab);
    inFlight.current = false;
    setIsPending(false);
    if (!outcome.ok) setError(outcome.message);
  }

  const describedBy =
    [error ? errorId : null, disabled && disabledReason ? reasonId : null].filter(Boolean).join(" ") ||
    undefined;

  return (
    <div className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || isPending}
        aria-busy={isPending}
        aria-label={`Open PDF: ${title}`}
        aria-describedby={describedBy}
        onClick={() => {
          void handleClick();
        }}
      >
        {isPending ? (
          <Loader2 aria-hidden="true" className="animate-spin" />
        ) : (
          <ExternalLink aria-hidden="true" />
        )}
        <span>{isPending ? "Preparing link..." : "Open PDF"}</span>
      </Button>
      {disabled && disabledReason ? (
        <span id={reasonId} className="text-[11px] text-muted-foreground">
          {disabledReason}
        </span>
      ) : null}
      {error ? (
        <span id={errorId} role="alert" className="max-w-xs text-[11px] font-medium text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}
