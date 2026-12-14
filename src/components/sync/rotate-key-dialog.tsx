"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { rotateSyncConnectionKeyAction } from "@/actions/sync-connections";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { SecretRevealPanel } from "@/components/sync/secret-reveal-panel";
import { SyncAlert } from "@/components/sync/sync-alert";
import { secretFailureMessage } from "@/components/sync/sync-view";
import {
  isRotateSubmitBlocked,
  isSecretDialogLocked,
  submitRotation,
} from "@/hooks/sync-secret-state";
import { useSyncSecretDialog } from "@/hooks/use-sync-secret-dialog";
import type { RotationGrace } from "@/lib/schemas/communications";

/** Snapshot taken when the dialog opens: `keyVersion` is sent as `expectedKeyVersion`. */
export interface ConnectionTarget {
  id: string;
  label: string;
  keyVersion: number;
}

const GRACE_OPTIONS: readonly { value: RotationGrace; title: string; hint: string }[] = [
  {
    value: "24h",
    title: "Keep the old key for 24 hours",
    hint: "Recommended for planned rotation: your sender keeps working while you update it.",
  },
  {
    value: "none",
    title: "Revoke the old key immediately",
    hint: "Use for a suspected leak. Deliveries fail until the sender has the new secret.",
  },
];

export function RotateKeyDialog({
  organizationId,
  target,
  ingestUrl,
  onClose,
}: {
  organizationId: string;
  target: ConnectionTarget;
  ingestUrl: string | null;
  onClose: () => void;
}): React.JSX.Element {
  const router = useRouter();
  const { state, dispatch, submit } = useSyncSecretDialog();
  const [grace, setGrace] = React.useState<RotationGrace>("24h");
  const [opened] = React.useState(target);
  const isPending = state.phase === "submitting";
  const failure = state.phase === "form" ? state.failure : null;

  function close(): void {
    dispatch({ type: "closed" });
    onClose();
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    submitRotation(
      submit,
      () =>
        rotateSyncConnectionKeyAction({
          organizationId,
          connectionId: opened.id,
          expectedKeyVersion: opened.keyVersion,
          grace,
        }),
      () => router.refresh(),
    );
  }

  return (
    <ModalDialog
      title={state.phase === "revealed" ? "Copy your new signing secret" : "Rotate signing key"}
      description={`${opened.label}, current key version ${opened.keyVersion}.`}
      preventClose={isSecretDialogLocked(state)}
      onClose={close}
    >
      {state.phase === "revealed" ? (
        <SecretRevealPanel secret={state.secret} ingestUrl={ingestUrl} onDone={close} />
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          {failure ? <SyncAlert>{secretFailureMessage("rotate", failure)}</SyncAlert> : null}
          <fieldset disabled={isPending} className="space-y-2">
            <legend className="text-sm font-medium">What happens to the old key?</legend>
            {GRACE_OPTIONS.map((option) => (
              <label
                key={option.value}
                className="flex items-start gap-2.5 rounded-md border border-border p-3 text-sm"
              >
                <input
                  type="radio"
                  name="grace"
                  value={option.value}
                  checked={grace === option.value}
                  onChange={() => setGrace(option.value)}
                  className="mt-1"
                />
                <span>
                  <span className="block font-medium">{option.title}</span>
                  <span className="block text-xs text-muted-foreground">{option.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <DialogFooter
            isPending={isPending}
            submitLabel="Rotate key"
            pendingLabel="Rotating..."
            submitDisabled={isRotateSubmitBlocked(state)}
            destructive={grace === "none"}
            onCancel={close}
          />
        </form>
      )}
    </ModalDialog>
  );
}
