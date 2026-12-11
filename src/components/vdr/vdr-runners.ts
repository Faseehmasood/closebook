import {
  beginVdrReplacementAction,
  beginVdrUploadAction,
  discardVdrVersionAction,
  finalizeVdrUploadAction,
  requestVdrDocumentUrlAction,
} from "@/actions/vdr";
import { NETWORK_FAILURE_MESSAGE, toFieldErrors } from "@/hooks/pipeline-action-runner";
import type { ActionResult } from "@/lib/schemas/common";
import {
  type BeginVdrUploadDTO,
  type BeginVdrUploadInput,
  beginVdrUploadSchema,
  type FinalizeVdrUploadDTO,
} from "@/lib/schemas/vdr";
import { checkVdrFile, uploadVdrFile, type VdrStorageClient } from "@/lib/supabase/vdr-upload";
import {
  describeVdrFailureReason,
  VDR_DISCARD_INCOMPLETE_MESSAGE,
  vdrActionMessage,
} from "@/components/vdr/vdr-copy";

/**
 * React-free VDR submit handlers. The dialogs and buttons call exactly these functions, so the
 * node tests drive the real code with mocked Server Actions and a fake storage client.
 *
 * Trust rules:
 * - `finalizeVdrUploadAction` can SUCCEED with `outcome: 'failed'`: that is a rejected upload,
 *   never a success.
 * - `discardVdrVersionAction` can SUCCEED with `status: 'failed'`: the file still needs another
 *   cleanup pass, so no success message is shown.
 * - A signed URL is handed straight to `openUrl` and never returned, stored or logged.
 */

export type VdrUploadFile = Blob & { readonly name: string };

export type VdrUploadStage = "preparing" | "uploading" | "verifying";

export type VdrUploadOutcome =
  /** Client-side check failed; nothing was created. */
  | { kind: "invalid"; message: string; fieldErrors: Record<string, string[]> }
  /** The draft could not be created; nothing was created. */
  | { kind: "begin_failed"; code?: string; message: string; fieldErrors: Record<string, string[]> }
  /** A draft exists but its file did not reach storage. */
  | { kind: "upload_failed"; message: string; versionId: string }
  /** The file may be in storage, but the check did not complete (retry or discard). */
  | { kind: "finalize_error"; code?: string; message: string; versionId: string }
  /** The check ran and rejected the upload (`outcome: 'failed'`). */
  | { kind: "rejected"; reason: string | null; message: string; versionId: string }
  | { kind: "available"; documentId: string; versionNumber: number };

export interface VdrUploadEnv {
  createStorageClient: () => VdrStorageClient;
  onStage?: (stage: VdrUploadStage) => void;
}

export interface NewUploadContext {
  organizationId: string;
  fundId: string;
  /** From `deriveVdrCapabilities`: false for a deal lead, whose uploads are always internal-only. */
  canChooseVisibility: boolean;
}

export interface NewUploadValues {
  title: string;
  /** Empty string = no folder. */
  folderId: string;
  internalOnly: boolean;
}

const UPLOAD_FAILED_MESSAGE =
  "The file could not be uploaded. The draft was kept so you can discard it, then try again.";

/** The begin payload. A deal lead's request is ALWAYS internal-only (the database enforces it too). */
export function buildBeginUploadInput(
  ctx: NewUploadContext,
  values: NewUploadValues,
  file: Pick<VdrUploadFile, "name" | "size">,
): BeginVdrUploadInput {
  return {
    organizationId: ctx.organizationId,
    fundId: ctx.fundId,
    folderId: values.folderId === "" ? null : values.folderId,
    title: values.title,
    internalOnly: ctx.canChooseVisibility ? values.internalOnly : true,
    originalFilename: file.name,
    declaredSizeBytes: file.size,
  };
}

const NO_FILE: VdrUploadOutcome = {
  kind: "invalid",
  message: "Choose a PDF file to upload.",
  fieldErrors: { file: ["Choose a PDF file to upload."] },
};

function checkFileOrInvalid(file: VdrUploadFile): VdrUploadOutcome | null {
  const check = checkVdrFile(file);
  if (!check.ok) {
    return { kind: "invalid", message: check.message, fieldErrors: { file: [check.message] } };
  }
  return null;
}

/** Maps a finalize result. `success: true` with `outcome: 'failed'` is a REJECTION. */
export function interpretFinalizeResult(
  result: ActionResult<FinalizeVdrUploadDTO>,
  versionId: string,
): VdrUploadOutcome {
  if (!result.success) {
    return {
      kind: "finalize_error",
      code: result.code,
      message: vdrActionMessage(result.code, result.error),
      versionId,
    };
  }
  if (result.data.outcome !== "available") {
    return {
      kind: "rejected",
      reason: result.data.failureReason,
      message: describeVdrFailureReason(result.data.failureReason),
      versionId: result.data.version.id,
    };
  }
  return {
    kind: "available",
    documentId: result.data.document.id,
    versionNumber: result.data.version.versionNumber,
  };
}

async function finalize(organizationId: string, versionId: string): Promise<VdrUploadOutcome> {
  let result: ActionResult<FinalizeVdrUploadDTO>;
  try {
    result = await finalizeVdrUploadAction({ organizationId, versionId });
  } catch {
    return { kind: "finalize_error", message: NETWORK_FAILURE_MESSAGE, versionId };
  }
  return interpretFinalizeResult(result, versionId);
}

async function uploadThenFinalize(
  organizationId: string,
  begin: BeginVdrUploadDTO,
  file: VdrUploadFile,
  env: VdrUploadEnv,
): Promise<VdrUploadOutcome> {
  const versionId = begin.version.id;
  env.onStage?.("uploading");
  let uploaded: Awaited<ReturnType<typeof uploadVdrFile>>;
  try {
    uploaded = await uploadVdrFile(env.createStorageClient(), begin, file);
  } catch {
    return { kind: "upload_failed", message: UPLOAD_FAILED_MESSAGE, versionId };
  }
  if (!uploaded.ok) {
    return {
      kind: "upload_failed",
      message: `${uploaded.message} The draft was kept so you can discard it.`,
      versionId,
    };
  }
  env.onStage?.("verifying");
  return finalize(organizationId, versionId);
}

async function callBegin(
  run: () => Promise<ActionResult<BeginVdrUploadDTO>>,
): Promise<{ ok: true; data: BeginVdrUploadDTO } | { ok: false; outcome: VdrUploadOutcome }> {
  try {
    const result = await run();
    if (!result.success) {
      return {
        ok: false,
        outcome: {
          kind: "begin_failed",
          code: result.code,
          message: vdrActionMessage(result.code, result.error),
          fieldErrors: result.fieldErrors ?? {},
        },
      };
    }
    return { ok: true, data: result.data };
  } catch {
    return { ok: false, outcome: { kind: "begin_failed", message: NETWORK_FAILURE_MESSAGE, fieldErrors: {} } };
  }
}

/** New document: check file -> begin -> upload -> finalize. */
export async function submitNewVdrUpload(
  ctx: NewUploadContext,
  values: NewUploadValues,
  file: VdrUploadFile | null,
  env: VdrUploadEnv,
): Promise<VdrUploadOutcome> {
  if (file === null) return NO_FILE;
  const invalidFile = checkFileOrInvalid(file);
  if (invalidFile) return invalidFile;

  const input = buildBeginUploadInput(ctx, values, file);
  const parsed = beginVdrUploadSchema.safeParse(input);
  if (!parsed.success) {
    return {
      kind: "invalid",
      message: "Please review the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  env.onStage?.("preparing");
  const begin = await callBegin(() => beginVdrUploadAction(input));
  if (!begin.ok) return begin.outcome;
  return uploadThenFinalize(ctx.organizationId, begin.data, file, env);
}

export interface ReplacementContext {
  organizationId: string;
  documentId: string;
  expectedRowVersion: number;
}

/** New version of an existing document (owner/admin). The current version stays until finalize. */
export async function submitVdrReplacement(
  ctx: ReplacementContext,
  file: VdrUploadFile | null,
  env: VdrUploadEnv,
): Promise<VdrUploadOutcome> {
  if (file === null) return NO_FILE;
  const invalidFile = checkFileOrInvalid(file);
  if (invalidFile) return invalidFile;

  env.onStage?.("preparing");
  const begin = await callBegin(() =>
    beginVdrReplacementAction({
      organizationId: ctx.organizationId,
      documentId: ctx.documentId,
      originalFilename: file.name,
      declaredSizeBytes: file.size,
      expectedRowVersion: ctx.expectedRowVersion,
    }),
  );
  if (!begin.ok) return begin.outcome;
  return uploadThenFinalize(ctx.organizationId, begin.data, file, env);
}

/** Re-runs only the storage check for a pending draft (e.g. after a dropped connection). */
export async function retryVdrFinalize(
  organizationId: string,
  versionId: string,
): Promise<VdrUploadOutcome> {
  return finalize(organizationId, versionId);
}

// -----------------------------------------------------------------------------
// Discard
// -----------------------------------------------------------------------------
export type VdrDiscardOutcome =
  | { kind: "discarded"; documentDiscarded: boolean }
  /** The call succeeded but the file is not gone yet (`status: 'failed'`). Retry discard. */
  | { kind: "cleanup_incomplete"; message: string }
  | { kind: "error"; code?: string; message: string };

export async function runVdrDiscard(
  organizationId: string,
  versionId: string,
): Promise<VdrDiscardOutcome> {
  try {
    const result = await discardVdrVersionAction(organizationId, versionId);
    if (!result.success) {
      return { kind: "error", code: result.code, message: vdrActionMessage(result.code, result.error) };
    }
    if (result.data.status !== "discarded") {
      return { kind: "cleanup_incomplete", message: VDR_DISCARD_INCOMPLETE_MESSAGE };
    }
    return { kind: "discarded", documentDiscarded: result.data.documentDiscarded };
  } catch {
    return { kind: "error", message: NETWORK_FAILURE_MESSAGE };
  }
}

// -----------------------------------------------------------------------------
// Open PDF
// -----------------------------------------------------------------------------
export type VdrOpenOutcome = { ok: true } | { ok: false; code?: string; message: string };

/**
 * Called ONLY from a click handler. Requests a fresh short-lived link (POST Server Action) and
 * hands it straight to `openUrl`; the URL is never returned, stored in state or logged.
 */
export async function openVdrDocument(
  organizationId: string,
  documentId: string,
  openUrl: (url: string) => void,
): Promise<VdrOpenOutcome> {
  try {
    const result = await requestVdrDocumentUrlAction(organizationId, documentId);
    if (!result.success) {
      return { ok: false, code: result.code, message: vdrActionMessage(result.code, result.error) };
    }
    openUrl(result.data.signedUrl);
    return { ok: true };
  } catch {
    return { ok: false, message: NETWORK_FAILURE_MESSAGE };
  }
}
