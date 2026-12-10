import type { DraftActionKind } from "@/components/vdr/vdr-rows";
import {
  retryVdrFinalize,
  runVdrDiscard,
  type VdrDiscardOutcome,
  type VdrUploadOutcome,
} from "@/components/vdr/vdr-runners";

/**
 * Pure mapping from runner outcomes to what the UI shows (no React). A call that "succeeded"
 * but did not do the job (finalize `outcome: 'failed'`, discard `status: 'failed'`) is never
 * shown as a success.
 */

export type VdrNoticeTone = "success" | "warning" | "error" | "info";

export interface VdrFeedback {
  tone: VdrNoticeTone;
  title: string;
  message: string;
}

export interface DraftFeedbackResult {
  feedback: VdrFeedback;
  /** Follow-up button to show next; `null` after a clean success or when no retry applies. */
  next: DraftActionKind | null;
  /** Whether the route should be refreshed so the page shows the database truth. */
  refresh: boolean;
}

export function discardFeedback(outcome: VdrDiscardOutcome): DraftFeedbackResult {
  switch (outcome.kind) {
    case "discarded":
      return {
        feedback: {
          tone: "success",
          title: "Draft discarded",
          message: outcome.documentDiscarded
            ? "The draft and its file were removed."
            : "This upload attempt was removed. The document's current version is unchanged.",
        },
        next: null,
        refresh: true,
      };
    case "cleanup_incomplete":
      return {
        feedback: { tone: "warning", title: "Cleanup not finished", message: outcome.message },
        next: "retry_discard",
        refresh: true,
      };
    case "error":
      return {
        feedback: { tone: "error", title: "Discard did not run", message: outcome.message },
        next: "retry_discard",
        refresh: outcome.code === "INVALID_STATE" || outcome.code === "NOT_FOUND",
      };
  }
}

/** After an upload, a replacement, or a re-run of the storage check. */
export function uploadFeedback(outcome: VdrUploadOutcome): DraftFeedbackResult {
  switch (outcome.kind) {
    case "available":
      return {
        feedback: {
          tone: "success",
          title: "Upload confirmed",
          message: `Version ${outcome.versionNumber} is now available.`,
        },
        next: null,
        refresh: true,
      };
    case "rejected":
      return {
        feedback: { tone: "error", title: "Upload rejected", message: outcome.message },
        next: "discard",
        refresh: true,
      };
    case "upload_failed":
      return {
        feedback: { tone: "error", title: "File not uploaded", message: outcome.message },
        next: "discard",
        refresh: true,
      };
    case "finalize_error":
      return {
        feedback: { tone: "error", title: "Upload check did not complete", message: outcome.message },
        next: outcome.code === "INVALID_STATE" ? null : "retry_finalize",
        refresh: true,
      };
    case "begin_failed":
      return {
        feedback: { tone: "error", title: "Upload not started", message: outcome.message },
        next: null,
        refresh: outcome.code === "STALE_WRITE",
      };
    case "invalid":
      return {
        feedback: { tone: "error", title: "Check the form", message: outcome.message },
        next: null,
        refresh: false,
      };
  }
}

/** Runs one draft action through the runners (the exact handler the buttons call). */
export async function runDraftAction(
  kind: Exclude<DraftActionKind, "none">,
  organizationId: string,
  versionId: string,
): Promise<DraftFeedbackResult> {
  return kind === "retry_finalize"
    ? uploadFeedback(await retryVdrFinalize(organizationId, versionId))
    : discardFeedback(await runVdrDiscard(organizationId, versionId));
}

/** Version id of a draft left behind by an unfinished upload (to discard or re-check it). */
export function draftVersionIdOf(outcome: VdrUploadOutcome): string | null {
  switch (outcome.kind) {
    case "upload_failed":
    case "finalize_error":
    case "rejected":
      return outcome.versionId;
    default:
      return null;
  }
}
