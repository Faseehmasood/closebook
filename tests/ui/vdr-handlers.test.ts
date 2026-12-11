import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("@/lib/supabase/client", () => ({
  createBrowserSupabaseClient: vi.fn(() => {
    throw new Error("the browser client must not be created in tests");
  }),
}));
vi.mock("@/actions/vdr", () => ({
  beginVdrUploadAction: vi.fn(),
  beginVdrReplacementAction: vi.fn(),
  finalizeVdrUploadAction: vi.fn(),
  discardVdrVersionAction: vi.fn(),
  requestVdrDocumentUrlAction: vi.fn(),
  createVdrFolderAction: vi.fn(),
  renameVdrFolderAction: vi.fn(),
  archiveVdrFolderAction: vi.fn(),
  shareVdrDocumentAction: vi.fn(),
  revokeVdrPermissionAction: vi.fn(),
  setVdrDocumentInternalOnlyAction: vi.fn(),
  archiveVdrDocumentAction: vi.fn(),
  grantLpPortalAccessAction: vi.fn(),
  revokeLpPortalAccessAction: vi.fn(),
}));

import {
  beginVdrReplacementAction,
  beginVdrUploadAction,
  discardVdrVersionAction,
  finalizeVdrUploadAction,
  requestVdrDocumentUrlAction,
} from "@/actions/vdr";
import { DraftActionButtons } from "@/components/vdr/draft-actions";
import { OpenPdfButton } from "@/components/vdr/open-pdf-button";
import { UploadDialog } from "@/components/vdr/upload-dialog";
import {
  VDR_DEAL_LEAD_VISIBILITY_NOTE,
  VDR_DISCARD_INCOMPLETE_MESSAGE,
  VDR_REPLACEMENT_NOTE,
  VDR_UPLOAD_HONEST_NOTE,
  describeVdrFailureReason,
  vdrActionMessage,
} from "@/components/vdr/vdr-copy";
import { discardFeedback, runDraftAction, uploadFeedback } from "@/components/vdr/vdr-feedback";
import { planDraftActions, shareBlockedReason } from "@/components/vdr/vdr-rows";
import {
  buildBeginUploadInput,
  openVdrDocument,
  retryVdrFinalize,
  runVdrDiscard,
  submitNewVdrUpload,
  submitVdrReplacement,
  type VdrUploadFile,
} from "@/components/vdr/vdr-runners";
import { NETWORK_FAILURE_MESSAGE } from "@/hooks/pipeline-action-runner";
import {
  type BeginVdrUploadDTO,
  type FinalizeVdrUploadDTO,
  VDR_MAX_BYTES,
  type VdrDocumentDTO,
  type VdrVersionDTO,
} from "@/lib/schemas/vdr";
import type { VdrStorageClient } from "@/lib/supabase/vdr-upload";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FUND = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const DOC = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const VER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const TS = "2026-03-15T14:30:00Z";
const SIGNED_URL = "https://storage.example/object/sign/vdr-documents/x.pdf?token=secret-token";

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/"/g, "&quot;");
}

const documentDto: VdrDocumentDTO = {
  id: DOC,
  organizationId: ORG,
  fundId: FUND,
  folderId: null,
  title: "Pitch Deck",
  internalOnly: true,
  currentVersionId: null,
  archivedAt: null,
  discardedAt: null,
  rowVersion: 1,
  createdBy: USER,
  createdAt: TS,
  updatedAt: TS,
};

function versionDto(overrides: Partial<VdrVersionDTO> = {}): VdrVersionDTO {
  return {
    id: VER,
    organizationId: ORG,
    documentId: DOC,
    versionNumber: 1,
    originalFilename: "pitch-deck.pdf",
    declaredSizeBytes: 2048,
    status: "pending",
    effectiveStatus: "pending",
    uploadedBy: USER,
    uploadExpiresAt: "2099-01-01T00:00:00Z",
    finalizedAt: null,
    sizeBytes: null,
    failureReason: null,
    createdAt: TS,
    ...overrides,
  };
}

const beginDto: BeginVdrUploadDTO = {
  document: documentDto,
  version: versionDto(),
  bucket: "vdr-documents",
  storagePath: `org/${ORG}/doc/${DOC}/v/${VER}.pdf`,
  uploadExpiresAt: "2099-01-01T00:00:00Z",
};

function finalizeDto(outcome: "available" | "failed", failureReason: string | null): FinalizeVdrUploadDTO {
  return {
    outcome,
    failureReason,
    document: { ...documentDto, currentVersionId: outcome === "available" ? VER : null },
    version: versionDto({
      status: outcome,
      effectiveStatus: outcome,
      failureReason,
      finalizedAt: outcome === "available" ? TS : null,
      sizeBytes: outcome === "available" ? 2048 : null,
    }),
  };
}

function pdf(name = "Pitch Deck.pdf"): VdrUploadFile {
  return new File([new Uint8Array(2048)], name, { type: "application/pdf" });
}

function fakeStorage(error: { message: string } | null = null): {
  client: VdrStorageClient;
  upload: ReturnType<typeof vi.fn>;
} {
  const upload = vi.fn(async () => ({ error }));
  return { client: { storage: { from: () => ({ upload }) } }, upload };
}

const ctx = { organizationId: ORG, fundId: FUND, canChooseVisibility: true };
const values = { title: "Pitch Deck", folderId: "", internalOnly: true };

beforeEach(() => {
  vi.mocked(beginVdrUploadAction).mockResolvedValue({ success: true, data: beginDto });
  vi.mocked(beginVdrReplacementAction).mockResolvedValue({ success: true, data: beginDto });
  vi.mocked(finalizeVdrUploadAction).mockResolvedValue({ success: true, data: finalizeDto("available", null) });
});

// -----------------------------------------------------------------------------
// Upload pipeline (the exact handler the dialog calls)
// -----------------------------------------------------------------------------
describe("upload pipeline", () => {
  it("rejects a non-PDF before any request", async () => {
    const storage = fakeStorage();
    const notPdf = new File(["hello"], "notes.txt", { type: "text/plain" }) as VdrUploadFile;
    const outcome = await submitNewVdrUpload(ctx, values, notPdf, { createStorageClient: () => storage.client });
    expect(outcome.kind).toBe("invalid");
    expect(outcome.kind === "invalid" && outcome.fieldErrors.file?.[0]).toBe("Only PDF files can be uploaded.");
    expect(beginVdrUploadAction).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("rejects a file over 25 MB before any request", async () => {
    const big = { name: "Legal Memo.pdf", type: "application/pdf", size: VDR_MAX_BYTES + 1 } as unknown as VdrUploadFile;
    const outcome = await submitNewVdrUpload(ctx, values, big, { createStorageClient: () => fakeStorage().client });
    expect(outcome.kind).toBe("invalid");
    expect(outcome.kind === "invalid" && outcome.message).toBe("PDF files must be 25 MB or smaller.");
    expect(beginVdrUploadAction).not.toHaveBeenCalled();
  });

  it("asks for a file when none is chosen and flags an empty title", async () => {
    const none = await submitNewVdrUpload(ctx, values, null, { createStorageClient: () => fakeStorage().client });
    expect(none.kind === "invalid" && none.fieldErrors.file?.[0]).toBe("Choose a PDF file to upload.");
    const noTitle = await submitNewVdrUpload(ctx, { ...values, title: "  " }, pdf(), {
      createStorageClient: () => fakeStorage().client,
    });
    expect(noTitle.kind === "invalid" && noTitle.fieldErrors.title?.[0]).toBe("A title is required");
    expect(beginVdrUploadAction).not.toHaveBeenCalled();
  });

  it("stops when begin fails and shows a readable message (nothing uploaded)", async () => {
    vi.mocked(beginVdrUploadAction).mockResolvedValue({
      success: false,
      error: "You do not have permission to perform this action.",
      code: "FORBIDDEN",
    });
    const storage = fakeStorage();
    const outcome = await submitNewVdrUpload(ctx, values, pdf(), { createStorageClient: () => storage.client });
    expect(outcome).toMatchObject({ kind: "begin_failed", code: "FORBIDDEN", message: vdrActionMessage("FORBIDDEN", "") });
    expect(storage.upload).not.toHaveBeenCalled();
    expect(finalizeVdrUploadAction).not.toHaveBeenCalled();
  });

  it("keeps the draft and offers Discard when the storage upload fails", async () => {
    const storage = fakeStorage({ message: "network down" });
    const outcome = await submitNewVdrUpload(ctx, values, pdf(), { createStorageClient: () => storage.client });
    expect(outcome).toMatchObject({ kind: "upload_failed", versionId: VER });
    expect(finalizeVdrUploadAction).not.toHaveBeenCalled();
    const feedback = uploadFeedback(outcome);
    expect(feedback.next).toBe("discard");
    expect(feedback.feedback.tone).toBe("error");
    expect(JSON.stringify(outcome)).not.toContain("network down");
  });

  it("treats finalize success:true with outcome 'failed' as a rejection and offers Discard", async () => {
    vi.mocked(finalizeVdrUploadAction).mockResolvedValue({ success: true, data: finalizeDto("failed", "wrong_mime") });
    const outcome = await submitNewVdrUpload(ctx, values, pdf(), { createStorageClient: () => fakeStorage().client });
    expect(outcome).toMatchObject({ kind: "rejected", reason: "wrong_mime", versionId: VER });
    expect(outcome.kind === "rejected" && outcome.message).toBe(describeVdrFailureReason("wrong_mime"));
    const feedback = uploadFeedback(outcome);
    expect(feedback.feedback.tone).toBe("error");
    expect(feedback.feedback.title).toBe("Upload rejected");
    expect(feedback.next).toBe("discard");
  });

  it.each(["object_missing", "too_large", "wrong_mime", "empty", "expired", "invalid_metadata"])(
    "explains failure reason %s in plain words",
    (reason) => {
      const text = describeVdrFailureReason(reason);
      expect(text).not.toContain("_");
      expect(text).toMatch(/^[A-Z].+\.$/);
      expect(text).not.toBe(describeVdrFailureReason("something_unknown"));
    },
  );

  it("publishes on success: begin -> upload (insert-only PDF) -> finalize", async () => {
    const storage = fakeStorage();
    const stages: string[] = [];
    const outcome = await submitNewVdrUpload(ctx, values, pdf(), {
      createStorageClient: () => storage.client,
      onStage: (stage) => stages.push(stage),
    });
    expect(outcome).toEqual({ kind: "available", documentId: DOC, versionNumber: 1 });
    expect(stages).toEqual(["preparing", "uploading", "verifying"]);
    expect(storage.upload).toHaveBeenCalledWith(beginDto.storagePath, expect.anything(), {
      upsert: false,
      contentType: "application/pdf",
      cacheControl: "0",
    });
    expect(finalizeVdrUploadAction).toHaveBeenCalledWith({ organizationId: ORG, versionId: VER });
    expect(uploadFeedback(outcome).feedback.title).toBe("Upload confirmed");
  });

  it("offers a retry of the check when finalize does not complete", async () => {
    vi.mocked(finalizeVdrUploadAction).mockRejectedValue(new Error("fetch failed"));
    const outcome = await submitNewVdrUpload(ctx, values, pdf(), { createStorageClient: () => fakeStorage().client });
    expect(outcome).toEqual({ kind: "finalize_error", message: NETWORK_FAILURE_MESSAGE, versionId: VER });
    expect(uploadFeedback(outcome).next).toBe("retry_finalize");
    vi.mocked(finalizeVdrUploadAction).mockResolvedValue({ success: true, data: finalizeDto("failed", "object_missing") });
    expect((await retryVdrFinalize(ORG, VER)).kind).toBe("rejected");
  });

  it("forces internal-only for a deal lead even if the form says otherwise", async () => {
    const dealLeadCtx = { ...ctx, canChooseVisibility: false };
    expect(buildBeginUploadInput(dealLeadCtx, { ...values, internalOnly: false }, pdf()).internalOnly).toBe(true);
    await submitNewVdrUpload(dealLeadCtx, { ...values, internalOnly: false }, pdf(), {
      createStorageClient: () => fakeStorage().client,
    });
    expect(beginVdrUploadAction).toHaveBeenCalledWith(expect.objectContaining({ internalOnly: true }));
  });

  it("lets an owner/admin choose shareable", () => {
    expect(buildBeginUploadInput(ctx, { ...values, internalOnly: false }, pdf()).internalOnly).toBe(false);
  });

  it("replacement sends the document row version and never begins a new document", async () => {
    const outcome = await submitVdrReplacement(
      { organizationId: ORG, documentId: DOC, expectedRowVersion: 7 },
      pdf("Pitch Deck v2.pdf"),
      { createStorageClient: () => fakeStorage().client },
    );
    expect(outcome.kind).toBe("available");
    expect(beginVdrReplacementAction).toHaveBeenCalledWith({
      organizationId: ORG,
      documentId: DOC,
      originalFilename: "Pitch Deck v2.pdf",
      declaredSizeBytes: 2048,
      expectedRowVersion: 7,
    });
    expect(beginVdrUploadAction).not.toHaveBeenCalled();
  });
});

// -----------------------------------------------------------------------------
// Discard: success:true with status 'failed' is NOT a success
// -----------------------------------------------------------------------------
describe("discard", () => {
  it("reports cleanup_incomplete for status 'failed' and offers Retry discard without success text", async () => {
    vi.mocked(discardVdrVersionAction).mockResolvedValue({
      success: true,
      data: { versionId: VER, status: "failed", documentDiscarded: false },
    });
    const outcome = await runVdrDiscard(ORG, VER);
    expect(outcome).toEqual({ kind: "cleanup_incomplete", message: VDR_DISCARD_INCOMPLETE_MESSAGE });
    const feedback = discardFeedback(outcome);
    expect(feedback.feedback.tone).toBe("warning");
    expect(feedback.next).toBe("retry_discard");

    const html = renderToStaticMarkup(
      React.createElement(DraftActionButtons, {
        organizationId: ORG,
        versionId: VER,
        label: "Pitch Deck, version 1",
        actions: [],
        initialResult: feedback,
      }),
    );
    expect(html).toContain("Retry discard");
    expect(html).toContain("Cleanup not finished");
    expect(html).not.toContain("Draft discarded");
    expect(html).not.toMatch(/were removed|was removed/);
  });

  it("runDraftAction drives the same path the button uses", async () => {
    vi.mocked(discardVdrVersionAction).mockResolvedValue({
      success: true,
      data: { versionId: VER, status: "failed", documentDiscarded: false },
    });
    const result = await runDraftAction("retry_discard", ORG, VER);
    expect(result.next).toBe("retry_discard");
    expect(result.feedback.tone).not.toBe("success");
    expect(discardVdrVersionAction).toHaveBeenCalledWith(ORG, VER);
  });

  it("shows success only for status 'discarded'", async () => {
    vi.mocked(discardVdrVersionAction).mockResolvedValue({
      success: true,
      data: { versionId: VER, status: "discarded", documentDiscarded: true },
    });
    const feedback = discardFeedback(await runVdrDiscard(ORG, VER));
    expect(feedback.feedback).toMatchObject({ tone: "success", title: "Draft discarded" });
    expect(feedback.next).toBeNull();
  });

  it("maps action error codes to readable messages", async () => {
    vi.mocked(discardVdrVersionAction).mockResolvedValue({
      success: false,
      error: "This upload can no longer be changed in its current state.",
      code: "INVALID_STATE",
    });
    const outcome = await runVdrDiscard(ORG, VER);
    expect(outcome).toMatchObject({ kind: "error", code: "INVALID_STATE" });
    expect(outcome.kind === "error" && outcome.message).toBe(vdrActionMessage("INVALID_STATE", ""));
    for (const code of ["INVALID_STATE", "FORBIDDEN", "NOT_FOUND", "SANDBOX_LOCKED", "FOLDER_NOT_EMPTY", "STALE_WRITE"]) {
      expect(vdrActionMessage(code, "fallback")).not.toBe("fallback");
    }
    expect(vdrActionMessage("FOLDER_NOT_EMPTY", "x")).toContain("Archive or discard them first");
    expect(vdrActionMessage("SOMETHING_NEW", "Server fixed message.")).toBe("Server fixed message.");
  });
});

describe("draft action plan", () => {
  const viewer = { userId: USER, canDiscardAnyVersion: false, canDiscardOwnVersion: true };

  it("deal lead: own pending upload can be re-checked or cancelled; another member's cannot", () => {
    expect(planDraftActions(versionDto(), viewer).actions).toEqual(["retry_finalize", "discard"]);
    const others = planDraftActions(versionDto({ uploadedBy: OTHER }), viewer);
    expect(others.actions).toEqual([]);
    expect(others.note).toContain("still in progress");
  });

  it("failed and expired drafts offer Discard; a stuck cleanup offers Retry discard", () => {
    expect(planDraftActions(versionDto({ status: "failed", effectiveStatus: "failed" }), viewer).actions).toEqual(["discard"]);
    expect(planDraftActions(versionDto({ effectiveStatus: "expired" }), viewer).actions).toEqual(["discard"]);
    expect(planDraftActions(versionDto({ status: "discarding", effectiveStatus: "discarding" }), viewer).actions).toEqual([
      "retry_discard",
    ]);
  });

  it("sandbox (no discard capability) offers nothing", () => {
    const sandbox = { userId: USER, canDiscardAnyVersion: false, canDiscardOwnVersion: false };
    expect(planDraftActions(versionDto({ status: "failed", effectiveStatus: "failed" }), sandbox).actions).toEqual([]);
  });

  it("share is disabled with a reason for internal-only or unpublished documents", () => {
    const base = { internalOnly: false, hasAvailableVersion: true, isWritable: true, eligibleCount: 2 };
    expect(shareBlockedReason(base)).toBeNull();
    expect(shareBlockedReason({ ...base, internalOnly: true })).toContain("internal only");
    expect(shareBlockedReason({ ...base, hasAvailableVersion: false })).toContain("no available version");
  });
});

// -----------------------------------------------------------------------------
// Open PDF: action only on click, URL never rendered, stored or returned
// -----------------------------------------------------------------------------
describe("open PDF", () => {
  it("renders a button with no href and does not request a link during render", () => {
    const html = renderToStaticMarkup(
      React.createElement(OpenPdfButton, { organizationId: ORG, documentId: DOC, title: "Pitch Deck" }),
    );
    expect(html).toContain("<button");
    expect(html).toContain("Open PDF");
    expect(html).not.toContain("href");
    expect(html).not.toContain("https://");
    expect(requestVdrDocumentUrlAction).not.toHaveBeenCalled();
  });

  it("calls the action, hands the URL straight to the opener and never returns it", async () => {
    vi.mocked(requestVdrDocumentUrlAction).mockResolvedValue({
      success: true,
      data: { signedUrl: SIGNED_URL, expiresAt: TS },
    });
    const opener = vi.fn();
    const result = await openVdrDocument(ORG, DOC, opener);
    expect(requestVdrDocumentUrlAction).toHaveBeenCalledTimes(1);
    expect(requestVdrDocumentUrlAction).toHaveBeenCalledWith(ORG, DOC);
    expect(opener).toHaveBeenCalledWith(SIGNED_URL);
    expect(result).toEqual({ ok: true });
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });

  it("does not open anything on failure and shows a readable message", async () => {
    vi.mocked(requestVdrDocumentUrlAction).mockResolvedValue({
      success: false,
      error: "The document link could not be created. Please try again.",
      code: "SIGN_FAILED",
    });
    const opener = vi.fn();
    const result = await openVdrDocument(ORG, DOC, opener);
    expect(opener).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, code: "SIGN_FAILED", message: vdrActionMessage("SIGN_FAILED", "") });
  });
});

// -----------------------------------------------------------------------------
// Upload dialog server output
// -----------------------------------------------------------------------------
describe("upload dialog", () => {
  const newTarget = {
    mode: "new" as const,
    organizationId: ORG,
    fundId: FUND,
    fundName: "QA Test Fund I",
    folders: [{ id: "99999999-9999-4999-8999-999999999999", name: "Legal" }],
  };

  it("deal lead: internal-only is checked, locked and explained", () => {
    const html = renderToStaticMarkup(
      React.createElement(UploadDialog, { target: { ...newTarget, canChooseVisibility: false }, onClose: () => undefined }),
    );
    expect(html).toContain(esc(VDR_DEAL_LEAD_VISIBILITY_NOTE));
    const checkbox = /<input type="checkbox"[^>]*name="internalOnly"[^>]*>/.exec(html)?.[0] ?? "";
    expect(checkbox).toContain('checked=""');
    expect(checkbox).toContain('disabled=""');
    expect(html).toContain(esc(VDR_UPLOAD_HONEST_NOTE));
    expect(html).toContain('accept="application/pdf,.pdf"');
  });

  it("owner/admin: the internal-only choice is editable", () => {
    const html = renderToStaticMarkup(
      React.createElement(UploadDialog, { target: { ...newTarget, canChooseVisibility: true }, onClose: () => undefined }),
    );
    expect(html).not.toContain(esc(VDR_DEAL_LEAD_VISIBILITY_NOTE));
    const checkbox = /<input type="checkbox"[^>]*name="internalOnly"[^>]*>/.exec(html)?.[0] ?? "";
    expect(checkbox).toContain('checked=""');
    expect(checkbox).not.toContain("disabled");
  });

  it("replacement explains that the current version stays if it fails", () => {
    const html = renderToStaticMarkup(
      React.createElement(UploadDialog, {
        target: { mode: "replace", organizationId: ORG, documentId: DOC, documentTitle: "Pitch Deck", expectedRowVersion: 3 },
        onClose: () => undefined,
      }),
    );
    expect(html).toContain(esc(VDR_REPLACEMENT_NOTE));
    expect(html).not.toContain('name="internalOnly"');
  });
});
