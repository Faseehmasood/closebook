"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FileUp, Loader2, Upload } from "lucide-react";

import { SelectField, TextField } from "@/components/crm/form-fields";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { DraftActionButtons } from "@/components/vdr/draft-actions";
import {
  VDR_DEAL_LEAD_VISIBILITY_NOTE,
  VDR_REPLACEMENT_NOTE,
  VDR_UPLOAD_HONEST_NOTE,
} from "@/components/vdr/vdr-copy";
import {
  draftVersionIdOf,
  type DraftFeedbackResult,
  uploadFeedback,
} from "@/components/vdr/vdr-feedback";
import { VdrNotice } from "@/components/vdr/vdr-notice";
import {
  submitNewVdrUpload,
  submitVdrReplacement,
  type VdrUploadEnv,
  type VdrUploadFile,
  type VdrUploadOutcome,
  type VdrUploadStage,
} from "@/components/vdr/vdr-runners";
import { VDR_MIME } from "@/lib/schemas/vdr";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

const STAGE_LABELS: Record<VdrUploadStage, string> = {
  preparing: "Creating draft...",
  uploading: "Uploading file...",
  verifying: "Checking upload...",
};

export interface FolderChoice {
  id: string;
  name: string;
}

export type UploadDialogTarget =
  | {
      mode: "new";
      organizationId: string;
      fundId: string;
      fundName: string;
      folders: readonly FolderChoice[];
      canChooseVisibility: boolean;
    }
  | {
      mode: "replace";
      organizationId: string;
      documentId: string;
      documentTitle: string;
      expectedRowVersion: number;
    };

function browserEnv(onStage: (stage: VdrUploadStage) => void): VdrUploadEnv {
  return { createStorageClient: () => createBrowserSupabaseClient(), onStage };
}

function fileError(fieldErrors: Record<string, string[]>, key: string): string | undefined {
  return fieldErrors[key]?.[0];
}

export function UploadDialog({
  target,
  onClose,
}: {
  target: UploadDialogTarget;
  onClose: () => void;
}): React.JSX.Element {
  const router = useRouter();
  const inFlight = React.useRef(false);
  const fileInputId = React.useId();
  const fileHintId = React.useId();
  const fileErrorId = React.useId();
  const visibilityNoteId = React.useId();

  const [title, setTitle] = React.useState("");
  const [folderId, setFolderId] = React.useState("");
  const [internalOnly, setInternalOnly] = React.useState(true);
  const [file, setFile] = React.useState<VdrUploadFile | null>(null);
  const [stage, setStage] = React.useState<VdrUploadStage | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string[]>>({});
  const [outcome, setOutcome] = React.useState<VdrUploadOutcome | null>(null);

  const isPending = stage !== null;
  const lockedVisibility = target.mode === "new" && !target.canChooseVisibility;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setFieldErrors({});
    setOutcome(null);
    const env = browserEnv(setStage);
    const result =
      target.mode === "new"
        ? await submitNewVdrUpload(
            {
              organizationId: target.organizationId,
              fundId: target.fundId,
              canChooseVisibility: target.canChooseVisibility,
            },
            { title, folderId, internalOnly },
            file,
            env,
          )
        : await submitVdrReplacement(
            {
              organizationId: target.organizationId,
              documentId: target.documentId,
              expectedRowVersion: target.expectedRowVersion,
            },
            file,
            env,
          );
    inFlight.current = false;
    setStage(null);
    setOutcome(result);
    if (result.kind === "invalid" || result.kind === "begin_failed") {
      setFieldErrors(result.fieldErrors);
    }
    if (uploadFeedback(result).refresh) router.refresh();
  }

  const feedback: DraftFeedbackResult | null = outcome ? uploadFeedback(outcome) : null;
  const draftVersionId = outcome ? draftVersionIdOf(outcome) : null;
  const finished = outcome !== null && (outcome.kind === "available" || draftVersionId !== null);
  const fileErr = fileError(fieldErrors, "file") ?? fileError(fieldErrors, "declaredSizeBytes") ??
    fileError(fieldErrors, "originalFilename");

  const dialogTitle =
    target.mode === "new" ? `Upload a document to ${target.fundName}` : `Replace ${target.documentTitle}`;

  return (
    <ModalDialog
      title={dialogTitle}
      description={target.mode === "replace" ? VDR_REPLACEMENT_NOTE : "PDF files only, up to 25 MB."}
      onClose={onClose}
      preventClose={isPending}
    >
      {finished && feedback ? (
        <div className="space-y-4">
          {draftVersionId !== null ? (
            <DraftActionButtons
              organizationId={target.organizationId}
              versionId={draftVersionId}
              label={target.mode === "new" ? title : target.documentTitle}
              actions={[]}
              initialResult={feedback}
            />
          ) : (
            <VdrNotice tone={feedback.feedback.tone} title={feedback.feedback.title}>
              {feedback.feedback.message}
            </VdrNotice>
          )}
          <div className="flex justify-end">
            <Button type="button" size="sm" variant="outline" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      ) : (
        <form
          noValidate
          className="space-y-4"
          aria-busy={isPending}
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          {target.mode === "new" ? (
            <>
              <TextField
                label="Title"
                name="title"
                value={title}
                maxLength={200}
                required
                disabled={isPending}
                placeholder="Pitch Deck"
                error={fileError(fieldErrors, "title")}
                onChange={(event) => setTitle(event.target.value)}
              />
              <SelectField
                label="Folder"
                name="folderId"
                value={folderId}
                disabled={isPending}
                error={fileError(fieldErrors, "folderId")}
                hint={target.folders.length === 0 ? "No folders yet: the document is filed at the top level." : undefined}
                onChange={(event) => setFolderId(event.target.value)}
              >
                <option value="">No folder</option>
                {target.folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </SelectField>
            </>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor={fileInputId}>PDF file</Label>
            <input
              id={fileInputId}
              name="file"
              type="file"
              accept={`${VDR_MIME},.pdf`}
              required
              disabled={isPending}
              aria-invalid={Boolean(fileErr)}
              aria-describedby={[fileHintId, fileErr ? fileErrorId : null].filter(Boolean).join(" ")}
              className="block w-full text-sm text-foreground file:mr-3 file:rounded-md file:border file:border-border file:bg-secondary file:px-3 file:py-1.5 file:text-xs file:font-medium"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
            <p id={fileHintId} className="text-[11px] text-muted-foreground">
              PDF only, up to 25 MB. {VDR_UPLOAD_HONEST_NOTE}
            </p>
            {fileErr ? (
              <p id={fileErrorId} className="text-xs font-medium text-destructive">
                {fileErr}
              </p>
            ) : null}
          </div>

          {target.mode === "new" ? (
            <div className="space-y-1">
              <label className="flex items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  name="internalOnly"
                  checked={lockedVisibility ? true : internalOnly}
                  disabled={isPending || lockedVisibility}
                  aria-describedby={visibilityNoteId}
                  onChange={(event) => setInternalOnly(event.target.checked)}
                  className="h-4 w-4 rounded border-input accent-primary"
                />
                <span>Internal only (never visible to LPs)</span>
              </label>
              <p id={visibilityNoteId} className="text-[11px] text-muted-foreground">
                {lockedVisibility
                  ? VDR_DEAL_LEAD_VISIBILITY_NOTE
                  : "Leave this on unless the document is meant for LPs. Sharing is a separate step."}
              </p>
            </div>
          ) : null}

          {outcome && feedback && !finished ? (
            <VdrNotice tone={feedback.feedback.tone} title={feedback.feedback.title}>
              {feedback.feedback.message}
            </VdrNotice>
          ) : null}

          {isPending && stage ? (
            <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
              {STAGE_LABELS[stage]}
            </p>
          ) : null}

          <DialogFooter
            isPending={isPending}
            submitLabel={target.mode === "new" ? "Upload PDF" : "Upload new version"}
            pendingLabel="Uploading..."
            onCancel={onClose}
          />
        </form>
      )}
    </ModalDialog>
  );
}

/** Opener for a new upload. The dialog is mounted only while open (no dialog in server HTML). */
export function UploadDocumentButton(
  props: Extract<UploadDialogTarget, { mode: "new" }> & { label?: string; disabled?: boolean },
): React.JSX.Element {
  const { label = "Upload PDF", disabled = false, ...target } = props;
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button type="button" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        <Upload aria-hidden="true" />
        <span>{label}</span>
      </Button>
      {open ? <UploadDialog target={target} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function ReplaceVersionButton(
  props: Extract<UploadDialogTarget, { mode: "replace" }>,
): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <FileUp aria-hidden="true" />
        <span>Replace version</span>
      </Button>
      {open ? <UploadDialog target={props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
