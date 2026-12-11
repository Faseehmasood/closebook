import { describe, expect, it } from "vitest";
import {
  beginVdrUploadSchema,
  createVdrFolderSchema,
  deriveVdrCapabilities,
  effectiveVersionStatus,
  mapBeginVdrUploadRpc,
  mapFinalizeVdrUploadRpc,
  mapLpSharedDocumentRow,
  requestVdrDocumentUrlSchema,
  sanitizeVdrFilename,
  setVdrDocumentInternalOnlySchema,
  VDR_BUCKET,
  VDR_MAX_BYTES,
  VDR_MIME,
  VDR_SIGNED_URL_TTL_SECONDS,
  vdrAccessErrorResponseSchema,
  vdrAccessRequestSchema,
  vdrAccessSignResponseSchema,
} from "@/lib/schemas/vdr";

const ORG = "22222222-2222-4222-8222-222222222204";
const FUND = "66666666-6666-4666-8666-000000000001";
const DOC = "44444444-4444-4444-8444-000000000001";
const VER = "45454545-4545-4545-8545-000000000001";
const USER = "11111111-1111-4111-8111-111111111103";
const TS = "2026-12-10T10:00:00.000+00:00";

const documentRow = {
  id: DOC,
  organization_id: ORG,
  fund_id: FUND,
  folder_id: null,
  title: "Pitch Deck",
  internal_only: false,
  current_version_id: null,
  archived_at: null,
  discarded_at: null,
  row_version: 1,
  created_by: USER,
  created_at: TS,
  updated_at: TS,
};
const versionRow = {
  id: VER,
  organization_id: ORG,
  document_id: DOC,
  version_number: 1,
  original_filename: "pitch-deck.pdf",
  declared_size_bytes: 2_000_000,
  status: "pending",
  uploaded_by: USER,
  upload_expires_at: "2026-12-10T11:00:00.000+00:00",
  finalized_at: null,
  size_bytes: null,
  failure_reason: null,
  created_at: TS,
};

describe("Cycle 5 VDR schemas", () => {
  it("constants match the bucket and migration", () => {
    expect(VDR_BUCKET).toBe("vdr-documents");
    expect(VDR_MAX_BYTES).toBe(26_214_400);
    expect(VDR_MIME).toBe("application/pdf");
    expect(VDR_SIGNED_URL_TTL_SECONDS).toBe(60);
  });

  it("begin upload: validates ids, size, title, defaults internal_only to true and sanitizes the filename", () => {
    const ok = beginVdrUploadSchema.parse({
      organizationId: ORG,
      fundId: FUND,
      title: "  Pitch Deck ",
      originalFilename: "../../etc/Pitch\u0000Deck.pdf",
      declaredSizeBytes: 1024,
    });
    expect(ok).toMatchObject({ title: "Pitch Deck", internalOnly: true, folderId: null, originalFilename: "PitchDeck.pdf" });

    const base = { organizationId: ORG, fundId: FUND, title: "Legal Memo", originalFilename: "memo.pdf", declaredSizeBytes: 10 };
    for (const bad of [
      { ...base, organizationId: "not-a-uuid" },
      { ...base, declaredSizeBytes: 0 },
      { ...base, declaredSizeBytes: VDR_MAX_BYTES + 1 },
      { ...base, declaredSizeBytes: 1.5 },
      { ...base, title: "   " },
      { ...base, title: "x".repeat(201) },
      { ...base, originalFilename: "folder/" },
      { ...base, folderId: "nope" },
    ]) {
      expect(beginVdrUploadSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("sanitizeVdrFilename keeps only a clean last segment of at most 200 characters", () => {
    expect(sanitizeVdrFilename("C:\\Deals\\Q4\\memo.pdf")).toBe("memo.pdf");
    expect(sanitizeVdrFilename("  a\tb.pdf  ")).toBe("ab.pdf");
    expect(sanitizeVdrFilename("x".repeat(300))).toHaveLength(200);
  });

  it("folder and visibility inputs are strict", () => {
    expect(createVdrFolderSchema.safeParse({ organizationId: ORG, fundId: FUND, name: "Diligence" }).success).toBe(true);
    expect(createVdrFolderSchema.safeParse({ organizationId: ORG, fundId: FUND, name: "a\nb" }).success).toBe(false);
    expect(
      setVdrDocumentInternalOnlySchema.safeParse({ organizationId: ORG, documentId: DOC, internalOnly: "yes", expectedRowVersion: 1 })
        .success,
    ).toBe(false);
    expect(requestVdrDocumentUrlSchema.safeParse({ organizationId: ORG, documentId: "x" }).success).toBe(false);
  });

  it("Edge Function contract: request union, https-only signed URL, code-only errors", () => {
    expect(vdrAccessRequestSchema.safeParse({ action: "sign", organizationId: ORG, documentId: DOC }).success).toBe(true);
    expect(vdrAccessRequestSchema.safeParse({ action: "discard", organizationId: ORG, versionId: VER }).success).toBe(true);
    expect(vdrAccessRequestSchema.safeParse({ action: "sign", organizationId: ORG, documentId: DOC, ttl: 3600 }).success).toBe(true);
    expect(vdrAccessRequestSchema.parse({ action: "sign", organizationId: ORG, documentId: DOC, ttl: 3600 })).not.toHaveProperty("ttl");
    expect(vdrAccessRequestSchema.safeParse({ action: "list", organizationId: ORG }).success).toBe(false);

    const sign = { signedUrl: "https://project.supabase.co/storage/v1/object/sign/x?token=t", expiresAt: TS, attemptId: VER };
    expect(vdrAccessSignResponseSchema.safeParse(sign).success).toBe(true);
    expect(vdrAccessSignResponseSchema.safeParse({ ...sign, signedUrl: "http://insecure.example/x" }).success).toBe(false);
    expect(vdrAccessSignResponseSchema.safeParse({ ...sign, signedUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(vdrAccessErrorResponseSchema.safeParse({ error: { code: "NOT_FOUND" } }).success).toBe(true);
    expect(vdrAccessErrorResponseSchema.safeParse({ error: { code: "token=abc" } }).success).toBe(false);
  });

  it("mappers validate RPC JSON and compute the effective status", () => {
    const begin = mapBeginVdrUploadRpc({
      document: documentRow,
      version: versionRow,
      upload: { bucket: VDR_BUCKET, storage_path: `org/${ORG}/doc/${DOC}/v/${VER}.pdf`, upload_expires_at: versionRow.upload_expires_at },
    });
    expect(begin).toMatchObject({ bucket: VDR_BUCKET, storagePath: `org/${ORG}/doc/${DOC}/v/${VER}.pdf` });
    expect(
      mapBeginVdrUploadRpc({
        document: documentRow,
        version: versionRow,
        upload: { bucket: "public-bucket", storage_path: "anything", upload_expires_at: TS },
      }),
    ).toBeNull();

    const finalize = mapFinalizeVdrUploadRpc({
      outcome: "failed",
      failure_reason: "wrong_mime",
      document: documentRow,
      version: { ...versionRow, status: "failed", failure_reason: "wrong_mime" },
    });
    expect(finalize).toMatchObject({ outcome: "failed", failureReason: "wrong_mime" });

    expect(effectiveVersionStatus("pending", "2026-12-10T11:00:00Z", Date.parse("2026-12-10T12:00:00Z"))).toBe("expired");
    expect(effectiveVersionStatus("pending", "2026-12-10T11:00:00Z", Date.parse("2026-12-10T10:30:00Z"))).toBe("pending");
    expect(effectiveVersionStatus("failed", "2026-12-10T11:00:00Z", Date.parse("2026-12-10T12:00:00Z"))).toBe("failed");

    expect(
      mapLpSharedDocumentRow({
        document_id: DOC,
        title: "Pitch Deck",
        fund_id: FUND,
        fund_name: "QA Test Fund I",
        version_number: 2,
        size_bytes: 1000,
        finalized_at: TS,
      }),
    ).toMatchObject({ title: "Pitch Deck", fundName: "QA Test Fund I", versionNumber: 2 });
  });

  it("deriveVdrCapabilities mirrors the approved role matrix", () => {
    const owner = deriveVdrCapabilities("owner", false);
    expect(Object.values(owner).filter((v) => v === false)).toEqual([false, false]); // LP list + sandbox flag
    expect(owner.canViewLpSharedList).toBe(false);
    expect(deriveVdrCapabilities("admin", false)).toEqual(owner);

    expect(deriveVdrCapabilities("deal_lead", false)).toMatchObject({
      canViewInternalVdr: true,
      canUploadDocument: true,
      canChooseVisibility: false,
      canReplaceDocument: false,
      canShareDocument: false,
      canRevokeShare: false,
      canSetInternalOnly: false,
      canManageFolders: false,
      canManagePortalLinks: false,
      canDiscardAnyVersion: false,
      canDiscardOwnVersion: true,
      canOpenDocuments: true,
    });
    expect(deriveVdrCapabilities("external_lp", false)).toMatchObject({
      canViewInternalVdr: false,
      canUploadDocument: false,
      canOpenDocuments: true,
      canViewLpSharedList: true,
    });
    const sandbox = deriveVdrCapabilities("owner", true);
    expect(sandbox.isReadOnlySandbox).toBe(true);
    expect(sandbox.canViewInternalVdr).toBe(true);
    expect(Object.entries(sandbox).filter(([k, v]) => v && k !== "canViewInternalVdr" && k !== "isReadOnlySandbox")).toEqual([]);
    expect(Object.values(deriveVdrCapabilities(null, false)).every((v) => v === false)).toBe(true);
  });
});
