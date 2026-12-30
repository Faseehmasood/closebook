"use client";

import * as React from "react";
import { KeyRound, Plus } from "lucide-react";

import { SuccessNote } from "@/components/crm/form-feedback";
import { claimDialogSlot } from "@/components/pipeline/dialog-slot";
import { CreateConnectionDialog } from "@/components/sync/create-connection-dialog";
import { DisableConnectionDialog } from "@/components/sync/disable-connection-dialog";
import { type ConnectionTarget, RotateKeyDialog } from "@/components/sync/rotate-key-dialog";
import { Button } from "@/components/ui/button";

type ActiveDialog =
  | { kind: "create" }
  | { kind: "rotate"; target: ConnectionTarget }
  | { kind: "disable"; target: ConnectionTarget };

const OpenDialogContext = React.createContext<((dialog: ActiveDialog) => void) | null>(null);

/**
 * Owns the one active dialog ABOVE the page content. Create / rotate revalidate this route, so
 * the dialog must not live inside anything that revalidation can replace (empty state, table
 * row): it would unmount before the one-time secret was seen.
 */
export function SyncActionsHost({
  organizationId,
  ingestUrl,
  children,
}: {
  organizationId: string;
  ingestUrl: string | null;
  children: React.ReactNode;
}): React.JSX.Element {
  const [active, setActive] = React.useState<ActiveDialog | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const slot = React.useRef(false);

  const open = React.useCallback((dialog: ActiveDialog): void => {
    if (!claimDialogSlot(slot)) return;
    setNotice(null);
    setActive(dialog);
  }, []);
  const close = React.useCallback((): void => {
    slot.current = false;
    setActive(null);
  }, []);

  return (
    <OpenDialogContext.Provider value={open}>
      <div className="space-y-6">
        {notice ? <SuccessNote>{notice}</SuccessNote> : null}
        {children}
      </div>
      {active?.kind === "create" ? (
        <CreateConnectionDialog
          organizationId={organizationId}
          ingestUrl={ingestUrl}
          onClose={close}
        />
      ) : null}
      {active?.kind === "rotate" ? (
        <RotateKeyDialog
          key={active.target.id}
          organizationId={organizationId}
          target={active.target}
          ingestUrl={ingestUrl}
          onClose={close}
        />
      ) : null}
      {active?.kind === "disable" ? (
        <DisableConnectionDialog
          key={active.target.id}
          organizationId={organizationId}
          target={active.target}
          onClose={close}
          onDisabled={(alreadyDisabled) => {
            close();
            setNotice(
              alreadyDisabled
                ? "This connection was already disabled. Nothing changed."
                : "Connection disabled.",
            );
          }}
        />
      ) : null}
    </OpenDialogContext.Provider>
  );
}

function useOpenDialog(): (dialog: ActiveDialog) => void {
  const open = React.useContext(OpenDialogContext);
  if (!open) throw new Error("Sync action buttons must be rendered inside SyncActionsHost.");
  return open;
}

export function CreateConnectionButton({
  disabled = false,
  label = "New connection",
}: {
  disabled?: boolean;
  label?: string;
}): React.JSX.Element {
  const open = useOpenDialog();
  return (
    <Button type="button" size="sm" disabled={disabled} onClick={() => open({ kind: "create" })}>
      <Plus aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );
}

export function ConnectionRowActions({
  target,
  disabled = false,
}: {
  target: ConnectionTarget;
  disabled?: boolean;
}): React.JSX.Element {
  const open = useOpenDialog();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        aria-label={`Rotate key for ${target.label}`}
        onClick={() => open({ kind: "rotate", target })}
      >
        <KeyRound aria-hidden="true" />
        <span>Rotate key</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        aria-label={`Disable ${target.label}`}
        onClick={() => open({ kind: "disable", target })}
      >
        Disable
      </Button>
    </div>
  );
}
