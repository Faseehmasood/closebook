"use client";

import * as React from "react";

import { disableSyncConnectionAction } from "@/actions/sync-connections";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import type { ConnectionTarget } from "@/components/sync/rotate-key-dialog";
import { SyncAlert } from "@/components/sync/sync-alert";
import { DISABLE_PERMANENT_COPY } from "@/components/sync/sync-view";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import { disableSyncConnectionSchema } from "@/lib/schemas/communications";

export function DisableConnectionDialog({
  organizationId,
  target,
  onClose,
  onDisabled,
}: {
  organizationId: string;
  target: ConnectionTarget;
  onClose: () => void;
  onDisabled: (alreadyDisabled: boolean) => void;
}): React.JSX.Element {
  const { failure, isPending, submit } = usePipelineAction();

  function onSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    submit({
      schema: disableSyncConnectionSchema,
      input: { organizationId, connectionId: target.id },
      action: disableSyncConnectionAction,
      onSuccess: (data) => onDisabled(data.alreadyDisabled),
    });
  }

  return (
    <ModalDialog
      title={`Disable ${target.label}?`}
      description={DISABLE_PERMANENT_COPY}
      preventClose={isPending}
      onClose={onClose}
    >
      <form onSubmit={onSubmit} className="space-y-4">
        {failure ? <SyncAlert>{failure.message}</SyncAlert> : null}
        <DialogFooter
          isPending={isPending}
          submitLabel="Disable permanently"
          pendingLabel="Disabling..."
          destructive
          onCancel={onClose}
        />
      </form>
    </ModalDialog>
  );
}
