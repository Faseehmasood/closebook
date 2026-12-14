"use client";

import * as React from "react";

import { createSyncConnectionAction } from "@/actions/sync-connections";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { SecretRevealPanel } from "@/components/sync/secret-reveal-panel";
import { SyncAlert } from "@/components/sync/sync-alert";
import { secretFailureMessage } from "@/components/sync/sync-view";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toFieldErrors } from "@/hooks/pipeline-action-runner";
import { isSecretDialogLocked } from "@/hooks/sync-secret-state";
import { useSyncSecretDialog } from "@/hooks/use-sync-secret-dialog";
import { createSyncConnectionSchema, SYNC_LABEL_MAX } from "@/lib/schemas/communications";

export function CreateConnectionDialog({
  organizationId,
  ingestUrl,
  onClose,
}: {
  organizationId: string;
  ingestUrl: string | null;
  onClose: () => void;
}): React.JSX.Element {
  const { state, dispatch, submit } = useSyncSecretDialog();
  const [label, setLabel] = React.useState("");
  const labelId = React.useId();
  const errorId = React.useId();
  const isPending = state.phase === "submitting";
  const fieldError = state.phase === "form" ? state.fieldErrors["label"]?.[0] : undefined;

  function close(): void {
    dispatch({ type: "closed" });
    onClose();
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const input = { organizationId, label };
    const parsed = createSyncConnectionSchema.safeParse(input);
    if (!parsed.success) {
      dispatch({ type: "invalid", fieldErrors: toFieldErrors(parsed.error) });
      return;
    }
    submit(() => createSyncConnectionAction(input));
  }

  return (
    <ModalDialog
      title={state.phase === "revealed" ? "Copy your signing secret" : "Create sync connection"}
      description={
        state.phase === "revealed"
          ? "The connection was created. Store the secret in your sender now."
          : "A connection issues the signing secret your sender uses to deliver emails and meetings."
      }
      preventClose={isSecretDialogLocked(state)}
      onClose={close}
    >
      {state.phase === "revealed" ? (
        <SecretRevealPanel secret={state.secret} ingestUrl={ingestUrl} onDone={close} />
      ) : (
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          {state.phase === "form" && state.failure ? (
            <SyncAlert>{secretFailureMessage("create", state.failure)}</SyncAlert>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor={labelId}>Label</Label>
            <Input
              id={labelId}
              value={label}
              maxLength={SYNC_LABEL_MAX}
              autoComplete="off"
              disabled={isPending}
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={fieldError ? errorId : undefined}
              placeholder="Redwood Crest IR mailbox"
              onChange={(event) => setLabel(event.target.value)}
            />
            {fieldError ? (
              <p id={errorId} className="text-xs text-destructive">
                {fieldError}
              </p>
            ) : null}
          </div>
          <DialogFooter
            isPending={isPending}
            submitLabel="Create connection"
            pendingLabel="Creating..."
            onCancel={close}
          />
        </form>
      )}
    </ModalDialog>
  );
}
