"use client";

import * as React from "react";
import { Archive, Loader2, Share2, ShieldOff } from "lucide-react";

import {
  archiveVdrDocumentAction,
  revokeVdrPermissionAction,
  setVdrDocumentInternalOnlyAction,
  shareVdrDocumentAction,
} from "@/actions/vdr";
import { ConfirmButtons, SelectField } from "@/components/crm/form-fields";
import { Button } from "@/components/ui/button";
import { VdrActionAlert } from "@/components/vdr/vdr-action-alert";
import { safeVdrDate, VDR_INTERNAL_ONLY_WARNING } from "@/components/vdr/vdr-copy";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import {
  archiveVdrDocumentSchema,
  revokeVdrPermissionSchema,
  setVdrDocumentInternalOnlySchema,
  shareVdrDocumentSchema,
} from "@/lib/schemas/vdr";

export interface GrantRow {
  id: string;
  lpInstitutionName: string;
  grantedAt: string;
}

export interface LpChoice {
  id: string;
  name: string;
}

function ShareForm({
  organizationId,
  documentId,
  lpOptions,
  blockedReason,
}: {
  organizationId: string;
  documentId: string;
  lpOptions: readonly LpChoice[];
  blockedReason: string | null;
}): React.JSX.Element {
  const action = usePipelineAction();
  const [lpInstitutionId, setLpInstitutionId] = React.useState("");
  const [shared, setShared] = React.useState<string | null>(null);
  const reasonId = React.useId();
  const disabled = blockedReason !== null || action.isPending;

  return (
    <form
      noValidate
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        setShared(null);
        const name = lpOptions.find((option) => option.id === lpInstitutionId)?.name ?? null;
        action.submit({
          schema: shareVdrDocumentSchema,
          input: { organizationId, documentId, lpInstitutionId },
          action: shareVdrDocumentAction,
          onSuccess: () => {
            setLpInstitutionId("");
            setShared(name);
          },
        });
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[16rem] flex-1">
          <SelectField
            label="Share with LP institution"
            name="lpInstitutionId"
            value={lpInstitutionId}
            disabled={disabled}
            error={action.fieldErrors.lpInstitutionId?.[0]}
            onChange={(event) => setLpInstitutionId(event.target.value)}
          >
            <option value="">Choose an institution</option>
            {lpOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </SelectField>
        </div>
        <Button
          type="submit"
          size="sm"
          className="h-9"
          disabled={disabled}
          aria-busy={action.isPending}
          aria-describedby={blockedReason ? reasonId : undefined}
        >
          {action.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Share2 aria-hidden="true" />}
          <span>Share</span>
        </Button>
      </div>
      {blockedReason ? (
        <p id={reasonId} className="text-[11px] text-muted-foreground">
          {blockedReason}
        </p>
      ) : null}
      <VdrActionAlert failure={action.failure} />
      {shared ? <VdrNotice tone="success">Shared with {shared}.</VdrNotice> : null}
    </form>
  );
}

function RevokeGrantButton({
  organizationId,
  grant,
}: {
  organizationId: string;
  grant: GrantRow;
}): React.JSX.Element {
  const action = usePipelineAction();
  const [confirming, setConfirming] = React.useState(false);
  return (
    <div className="space-y-1">
      {confirming ? (
        <ConfirmButtons
          isPending={action.isPending}
          confirmLabel="Revoke access"
          destructive
          onConfirm={() =>
            action.submit({
              schema: revokeVdrPermissionSchema,
              input: { organizationId, permissionId: grant.id },
              action: revokeVdrPermissionAction,
              onSuccess: () => setConfirming(false),
            })
          }
          onCancel={() => {
            action.reset();
            setConfirming(false);
          }}
        />
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Revoke access for ${grant.lpInstitutionName}`}
          onClick={() => setConfirming(true)}
        >
          <ShieldOff aria-hidden="true" />
          <span>Revoke</span>
        </Button>
      )}
      <VdrActionAlert failure={action.failure} />
    </div>
  );
}

export function SharingControls({
  organizationId,
  documentId,
  activeGrants,
  lpOptions,
  canShare,
  canRevoke,
  blockedReason,
}: {
  organizationId: string;
  documentId: string;
  activeGrants: readonly GrantRow[];
  lpOptions: readonly LpChoice[];
  canShare: boolean;
  canRevoke: boolean;
  blockedReason: string | null;
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      {activeGrants.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-card px-4 py-3 text-xs text-muted-foreground">
          No LP institution has access to this document.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {activeGrants.map((grant) => (
            <li key={grant.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">{grant.lpInstitutionName}</p>
                <p className="text-[11px] text-muted-foreground tabular-nums">
                  Shared {safeVdrDate(grant.grantedAt)}
                </p>
              </div>
              {canRevoke ? <RevokeGrantButton organizationId={organizationId} grant={grant} /> : null}
            </li>
          ))}
        </ul>
      )}
      {canShare ? (
        <ShareForm
          organizationId={organizationId}
          documentId={documentId}
          lpOptions={lpOptions}
          blockedReason={blockedReason}
        />
      ) : null}
    </div>
  );
}

export function InternalOnlyToggle({
  organizationId,
  documentId,
  internalOnly,
  rowVersion,
  activeGrantCount,
}: {
  organizationId: string;
  documentId: string;
  internalOnly: boolean;
  rowVersion: number;
  activeGrantCount: number;
}): React.JSX.Element {
  const action = usePipelineAction();
  const [confirming, setConfirming] = React.useState(false);
  const [done, setDone] = React.useState<string | null>(null);
  const warningId = React.useId();
  const next = !internalOnly;

  return (
    <div className="space-y-3">
      <p className="text-xs text-foreground">
        {internalOnly
          ? "Internal only is ON: LPs cannot be given access."
          : `Internal only is OFF: this document can be shared with LPs (${activeGrantCount} active ${activeGrantCount === 1 ? "grant" : "grants"}).`}
      </p>
      <p id={warningId} className="rounded-md border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-950">
        {VDR_INTERNAL_ONLY_WARNING}
      </p>
      {confirming ? (
        <ConfirmButtons
          isPending={action.isPending}
          confirmLabel={next ? "Turn on Internal only" : "Turn off Internal only"}
          destructive={next}
          onConfirm={() =>
            action.submit({
              schema: setVdrDocumentInternalOnlySchema,
              input: { organizationId, documentId, internalOnly: next, expectedRowVersion: rowVersion },
              action: setVdrDocumentInternalOnlyAction,
              onSuccess: (change) => {
                setConfirming(false);
                setDone(
                  change.document.internalOnly
                    ? `Internal only is on. ${change.revokedPermissionCount} LP ${change.revokedPermissionCount === 1 ? "grant was" : "grants were"} revoked.`
                    : "Internal only is off. No LP has access until you share the document again.",
                );
              },
            })
          }
          onCancel={() => {
            action.reset();
            setConfirming(false);
          }}
        />
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-describedby={warningId}
          onClick={() => {
            setDone(null);
            setConfirming(true);
          }}
        >
          {next ? "Turn on Internal only" : "Turn off Internal only"}
        </Button>
      )}
      <VdrActionAlert failure={action.failure} />
      {done ? <VdrNotice tone="success">{done}</VdrNotice> : null}
    </div>
  );
}

export function ArchiveDocumentControl({
  organizationId,
  documentId,
  title,
}: {
  organizationId: string;
  documentId: string;
  title: string;
}): React.JSX.Element {
  const action = usePipelineAction();
  const [confirming, setConfirming] = React.useState(false);
  return (
    <div className="space-y-2">
      {confirming ? (
        <div className="space-y-2 rounded-md border border-border bg-secondary/40 p-3">
          <p className="text-xs text-foreground">
            Archive “{title}”? It becomes read-only, leaves the document list and every active LP
            grant is revoked. Archiving cannot be undone from this screen.
          </p>
          <ConfirmButtons
            isPending={action.isPending}
            confirmLabel="Archive document"
            destructive
            onConfirm={() =>
              action.submit({
                schema: archiveVdrDocumentSchema,
                input: { organizationId, documentId },
                action: archiveVdrDocumentAction,
                onSuccess: () => setConfirming(false),
              })
            }
            onCancel={() => {
              action.reset();
              setConfirming(false);
            }}
          />
        </div>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)}>
          <Archive aria-hidden="true" />
          <span>Archive document</span>
        </Button>
      )}
      <VdrActionAlert failure={action.failure} />
    </div>
  );
}
