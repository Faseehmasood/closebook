"use client";

import * as React from "react";
import { Archive, FolderPlus, Loader2, Pencil } from "lucide-react";

import { archiveVdrFolderAction, createVdrFolderAction, renameVdrFolderAction } from "@/actions/vdr";
import { ConfirmButtons, FormButtons, TextField } from "@/components/crm/form-fields";
import { Button } from "@/components/ui/button";
import { VdrActionAlert } from "@/components/vdr/vdr-action-alert";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import {
  archiveVdrFolderSchema,
  createVdrFolderSchema,
  renameVdrFolderSchema,
} from "@/lib/schemas/vdr";

export interface FolderRowData {
  id: string;
  name: string;
  rowVersion: number;
  /** Open documents and drafts filed in this folder (what blocks archiving). */
  itemCount: number;
}

function CreateFolderForm({
  organizationId,
  fundId,
}: {
  organizationId: string;
  fundId: string;
}): React.JSX.Element {
  const action = usePipelineAction();
  const [name, setName] = React.useState("");
  const [created, setCreated] = React.useState<string | null>(null);

  return (
    <form
      noValidate
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        setCreated(null);
        action.submit({
          schema: createVdrFolderSchema,
          input: { organizationId, fundId, name },
          action: createVdrFolderAction,
          onSuccess: (folder) => {
            setName("");
            setCreated(folder.name);
          },
        });
      }}
    >
      <div className="min-w-[14rem] flex-1">
        <TextField
          label="New folder name"
          name="name"
          value={name}
          maxLength={120}
          disabled={action.isPending}
          error={action.fieldErrors.name?.[0]}
          placeholder="Legal"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <Button type="submit" size="sm" className="h-9" disabled={action.isPending} aria-busy={action.isPending}>
        {action.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <FolderPlus aria-hidden="true" />}
        <span>Create folder</span>
      </Button>
      <div className="w-full space-y-2">
        <VdrActionAlert failure={action.failure} />
        {created ? <VdrNotice tone="success">Folder “{created}” created.</VdrNotice> : null}
      </div>
    </form>
  );
}

function FolderRow({
  organizationId,
  folder,
  canManage,
}: {
  organizationId: string;
  folder: FolderRowData;
  canManage: boolean;
}): React.JSX.Element {
  const action = usePipelineAction();
  const [mode, setMode] = React.useState<"view" | "rename" | "archive">("view");
  const [name, setName] = React.useState(folder.name);

  return (
    <li className="space-y-2 px-4 py-3">
      {mode === "rename" ? (
        <form
          noValidate
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            action.submit({
              schema: renameVdrFolderSchema,
              input: { organizationId, folderId: folder.id, name, expectedRowVersion: folder.rowVersion },
              action: renameVdrFolderAction,
              onSuccess: () => setMode("view"),
            });
          }}
        >
          <TextField
            label={`Rename folder ${folder.name}`}
            name="name"
            value={name}
            maxLength={120}
            disabled={action.isPending}
            error={action.fieldErrors.name?.[0]}
            onChange={(event) => setName(event.target.value)}
          />
          <FormButtons
            isPending={action.isPending}
            submitLabel="Save name"
            onCancel={() => {
              action.reset();
              setName(folder.name);
              setMode("view");
            }}
          />
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">{folder.name}</p>
            <p className="text-[11px] text-muted-foreground tabular-nums">
              {folder.itemCount} {folder.itemCount === 1 ? "item" : "items"}
            </p>
          </div>
          {canManage && mode === "view" ? (
            <div className="flex gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Rename folder ${folder.name}`}
                onClick={() => {
                  action.reset();
                  setMode("rename");
                }}
              >
                <Pencil aria-hidden="true" />
                <span>Rename</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Archive folder ${folder.name}`}
                onClick={() => {
                  action.reset();
                  setMode("archive");
                }}
              >
                <Archive aria-hidden="true" />
                <span>Archive</span>
              </Button>
            </div>
          ) : null}
        </div>
      )}

      {mode === "archive" ? (
        <div className="space-y-2 rounded-md border border-border bg-secondary/40 p-3">
          <p className="text-xs text-foreground">
            Archive “{folder.name}”? Only an empty folder can be archived: archive or discard its
            documents and drafts first.
          </p>
          <ConfirmButtons
            isPending={action.isPending}
            confirmLabel="Archive folder"
            destructive
            onConfirm={() =>
              action.submit({
                schema: archiveVdrFolderSchema,
                input: { organizationId, folderId: folder.id },
                action: archiveVdrFolderAction,
                onSuccess: () => setMode("view"),
              })
            }
            onCancel={() => {
              action.reset();
              setMode("view");
            }}
          />
        </div>
      ) : null}

      <VdrActionAlert failure={action.failure} />
    </li>
  );
}

export function FolderPanel({
  organizationId,
  fundId,
  folders,
  canManage,
}: {
  organizationId: string;
  fundId: string;
  folders: readonly FolderRowData[];
  canManage: boolean;
}): React.JSX.Element {
  return (
    <section aria-labelledby="vdr-folders-heading" className="space-y-3">
      <h2 id="vdr-folders-heading" className="text-base font-semibold text-foreground">
        Folders <span className="tabular-nums text-muted-foreground">({folders.length})</span>
      </h2>
      {canManage ? <CreateFolderForm organizationId={organizationId} fundId={fundId} /> : null}
      {folders.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-card px-4 py-3 text-xs text-muted-foreground">
          No folders in this fund. Documents can still be filed at the top level.
          {canManage ? " Create a folder above to group them." : ""}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {folders.map((folder) => (
            <FolderRow
              key={`${folder.id}:${folder.rowVersion}`}
              organizationId={organizationId}
              folder={folder}
              canManage={canManage}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
