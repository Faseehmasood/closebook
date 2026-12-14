"use client";

import * as React from "react";
import { Check, Copy } from "lucide-react";

import { safeUtcDateTime } from "@/components/pipeline/format";
import { SECRET_ONCE_COPY } from "@/components/sync/sync-view";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { RevealedSecret } from "@/hooks/sync-secret-state";

export function SecretRevealPanel({
  secret,
  ingestUrl,
  onDone,
}: {
  secret: RevealedSecret;
  ingestUrl: string | null;
  onDone: () => void;
}): React.JSX.Element {
  const inputId = React.useId();
  const noteId = React.useId();
  const [copyState, setCopyState] = React.useState<"idle" | "copied" | "failed">("idle");

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(secret.signingSecret);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Signing secret (key version {secret.keyVersion})</Label>
        <div className="flex gap-2">
          <Input
            id={inputId}
            readOnly
            autoFocus
            autoComplete="off"
            spellCheck={false}
            aria-describedby={noteId}
            value={secret.signingSecret}
            className="font-mono text-xs"
            onFocus={(event) => event.currentTarget.select()}
          />
          <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
            {copyState === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span>{copyState === "copied" ? "Copied" : "Copy"}</span>
          </Button>
        </div>
        <p id={noteId} className="text-xs font-semibold text-amber-900">
          {SECRET_ONCE_COPY}
        </p>
        <p role="status" className="text-xs text-muted-foreground">
          {copyState === "copied" ? "Secret copied to the clipboard." : null}
          {copyState === "failed" ? "Copy failed. Select the secret and copy it manually." : null}
        </p>
      </div>

      <dl className="space-y-2 text-xs">
        <div>
          <dt className="text-muted-foreground">Connection ID</dt>
          <dd className="break-all font-mono">{secret.connectionId}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Ingest URL</dt>
          <dd className="break-all font-mono">{ingestUrl ?? "Unavailable"}</dd>
        </div>
        {secret.previousKeyExpiresAt !== undefined ? (
          <div>
            <dt className="text-muted-foreground">Previous key</dt>
            <dd className="tabular-nums">
              {secret.previousKeyExpiresAt === null
                ? "Stopped working immediately."
                : `Still accepted until ${safeUtcDateTime(secret.previousKeyExpiresAt)}.`}
            </dd>
          </div>
        ) : null}
      </dl>

      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={onDone}>
          I have saved the secret, close
        </Button>
      </div>
    </div>
  );
}
