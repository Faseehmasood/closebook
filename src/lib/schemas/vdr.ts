import { z } from "zod";
import { uuidSchema } from "@/lib/schemas/common";
import { httpUrlSchema } from "@/lib/schemas/env";
import { explicitTimezoneTimestampSchema, type OrgMemberRole } from "@/lib/schemas/organizations";

/**
 * Cycle 5 Virtual Data Room contracts. Pure module (safe for Client Components).
 * PostgreSQL (RPCs, RLS, triggers, the single storage INSERT policy) is the authority;
 * these schemas validate boundaries and shape DTOs only.
 */

// -----------------------------------------------------------------------------
// Constants (must match the migration and the `vdr-documents` bucket)
// -----------------------------------------------------------------------------
export const VDR_BUCKET = "vdr-documents";
export const VDR_MAX_BYTES = 26_214_400; // 25 MB
export const VDR_MIME = "application/pdf";
/** Server constant: authorize_vdr_access always uses this TTL; clients never send one. */
export const VDR_SIGNED_URL_TTL_SECONDS = 60;
export const VDR_EDGE_FUNCTION = "vdr-access";

// -----------------------------------------------------------------------------
// Enums
// -----------------------------------------------------------------------------
export const vdrVersionStatusSchema = z.enum(["pending", "available", "failed", "discarding", "discarded"]);
export type VdrVersionStatus = z.infer<typeof vdrVersionStatusSchema>;

/** Status as the UI should show it: a pending version past its upload window is `expired`. */
export type VdrEffectiveVersionStatus = VdrVersionStatus | "expired";

export const vdrFailureReasonSchema = z
  .string()
  .regex(/^[a-z_]{1,64}$/);
export type VdrFailureReason = z.infer<typeof vdrFailureReasonSchema>;

export const vdrLinkRevokeReasonSchema = z.enum([
  "manual",
  "member_removed",
  "member_suspended",
  "role_changed",
  "institution_archived",
]);
export const vdrPermissionRevokeReasonSchema = z.enum([
  "manual",
  "made_internal",
  "document_archived",
  "institution_archived",
  "fund_archived",
]);

// -----------------------------------------------------------------------------
// Field schemas
// -----------------------------------------------------------------------------
const rowVersionSchema = z.number().int().positive().max(2147483647);

const titleSchema = z
  .string({ required_error: "A title is required" })
  .trim()
  .min(1, "A title is required")
  .max(200, "Title must be at most 200 characters")
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "Title contains invalid characters");

const folderNameSchema = z
  .string({ required_error: "A folder name is required" })
  .trim()
  .min(1, "A folder name is required")
  .max(120, "Folder name must be at most 120 characters")
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "Folder name contains invalid characters");

/**
 * Display-only filename (mirrors `private.vdr_sanitize_filename`): last path segment,
 * control characters removed, trimmed, at most 200 characters. Never used as a storage path.
 */
export function sanitizeVdrFilename(raw: string): string {
  const lastSegment = raw.replace(/^.*[/\\]/, "");
  // eslint-disable-next-line no-control-regex
  const withoutControls = lastSegment.replace(/[\u0000-\u001f\u007f]/g, "");
  return withoutControls.trim().slice(0, 200).trim();
}

const originalFilenameSchema = z
  .string({ required_error: "A filename is required" })
  .transform(sanitizeVdrFilename)
  .pipe(z.string().min(1, "A filename is required").max(200));

const declaredSizeSchema = z
  .number({ required_error: "File size is required" })
  .int("File size must be a whole number of bytes")
  .min(1, "The file is empty")
  .max(VDR_MAX_BYTES, "PDF files must be 25 MB or smaller");

// -----------------------------------------------------------------------------
// Action input schemas
// -----------------------------------------------------------------------------
export const grantLpPortalAccessSchema = z.object({
  organizationId: uuidSchema,
  membershipId: uuidSchema,
  lpInstitutionId: uuidSchema,
});
export type GrantLpPortalAccessInput = z.input<typeof grantLpPortalAccessSchema>;

export const revokeLpPortalAccessSchema = z.object({
  organizationId: uuidSchema,
  linkId: uuidSchema,
});
export type RevokeLpPortalAccessInput = z.input<typeof revokeLpPortalAccessSchema>;

export const createVdrFolderSchema = z.object({
  organizationId: uuidSchema,
  fundId: uuidSchema,
  name: folderNameSchema,
});
export type CreateVdrFolderInput = z.input<typeof createVdrFolderSchema>;

export const renameVdrFolderSchema = z.object({
  organizationId: uuidSchema,
  folderId: uuidSchema,
  name: folderNameSchema,
  expectedRowVersion: rowVersionSchema,
});
export type RenameVdrFolderInput = z.input<typeof renameVdrFolderSchema>;

export const archiveVdrFolderSchema = z.object({
  organizationId: uuidSchema,
  folderId: uuidSchema,
});
export type ArchiveVdrFolderInput = z.input<typeof archiveVdrFolderSchema>;

export const beginVdrUploadSchema = z.object({
  organizationId: uuidSchema,
  fundId: uuidSchema,
  folderId: uuidSchema.nullable().optional().transform((value) => value ?? null),
  title: titleSchema,
  /** Ignored for deal leads: the database forces `true`. Defaults to `true` (safe). */
  internalOnly: z.boolean().optional().default(true),
  originalFilename: originalFilenameSchema,
  declaredSizeBytes: declaredSizeSchema,
});
export type BeginVdrUploadInput = z.input<typeof beginVdrUploadSchema>;

export const beginVdrReplacementSchema = z.object({
  organizationId: uuidSchema,
  documentId: uuidSchema,
  originalFilename: originalFilenameSchema,
  declaredSizeBytes: declaredSizeSchema,
  expectedRowVersion: rowVersionSchema,
});
export type BeginVdrReplacementInput = z.input<typeof beginVdrReplacementSchema>;

export const finalizeVdrUploadSchema = z.object({
  organizationId: uuidSchema,
  versionId: uuidSchema,
});
export type FinalizeVdrUploadInput = z.input<typeof finalizeVdrUploadSchema>;

export const shareVdrDocumentSchema = z.object({
  organizationId: uuidSchema,
  documentId: uuidSchema,
  lpInstitutionId: uuidSchema,
});
export type ShareVdrDocumentInput = z.input<typeof shareVdrDocumentSchema>;

export const revokeVdrPermissionSchema = z.object({
  organizationId: uuidSchema,
  permissionId: uuidSchema,
});
export type RevokeVdrPermissionInput = z.input<typeof revokeVdrPermissionSchema>;

export const setVdrDocumentInternalOnlySchema = z.object({
  organizationId: uuidSchema,
  documentId: uuidSchema,
  internalOnly: z.boolean(),
  expectedRowVersion: rowVersionSchema,
});
export type SetVdrDocumentInternalOnlyInput = z.input<typeof setVdrDocumentInternalOnlySchema>;

export const archiveVdrDocumentSchema = z.object({
  organizationId: uuidSchema,
  documentId: uuidSchema,
});
export type ArchiveVdrDocumentInput = z.input<typeof archiveVdrDocumentSchema>;

export const requestVdrDocumentUrlSchema = z.object({
  organizationId: uuidSchema,
  documentId: uuidSchema,
});

export const discardVdrVersionSchema = z.object({
  organizationId: uuidSchema,
  versionId: uuidSchema,
});

// -----------------------------------------------------------------------------
// Database row / RPC JSON schemas (snake_case, as PostgreSQL returns them)
// -----------------------------------------------------------------------------
const tsSchema = explicitTimezoneTimestampSchema;
const sizeSchema = z.number().int().min(1).max(VDR_MAX_BYTES);

export const vdrDocumentRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  fund_id: uuidSchema,
  folder_id: uuidSchema.nullable(),
  title: z.string(),
  internal_only: z.boolean(),
  current_version_id: uuidSchema.nullable(),
  archived_at: tsSchema.nullable(),
  discarded_at: tsSchema.nullable(),
  row_version: rowVersionSchema,
  created_by: uuidSchema.nullable(),
  created_at: tsSchema,
  updated_at: tsSchema,
});

export const vdrVersionRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  document_id: uuidSchema,
  version_number: z.number().int().min(1),
  original_filename: z.string(),
  declared_size_bytes: sizeSchema,
  status: vdrVersionStatusSchema,
  uploaded_by: uuidSchema,
  upload_expires_at: tsSchema,
  finalized_at: tsSchema.nullable(),
  size_bytes: sizeSchema.nullable(),
  failure_reason: vdrFailureReasonSchema.nullable(),
  created_at: tsSchema,
});

export const vdrFolderRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  fund_id: uuidSchema,
  name: z.string(),
  archived_at: tsSchema.nullable(),
  row_version: rowVersionSchema,
  created_at: tsSchema,
  updated_at: tsSchema,
});

export const vdrPermissionRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  document_id: uuidSchema,
  lp_institution_id: uuidSchema,
  granted_by: uuidSchema.nullable(),
  granted_at: tsSchema,
  revoked_at: tsSchema.nullable(),
  revoke_reason: vdrPermissionRevokeReasonSchema.nullable(),
});

export const lpPortalLinkRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  membership_id: uuidSchema,
  user_id: uuidSchema,
  lp_institution_id: uuidSchema,
  granted_by: uuidSchema.nullable(),
  granted_at: tsSchema,
  revoked_at: tsSchema.nullable(),
  revoke_reason: vdrLinkRevokeReasonSchema.nullable(),
});

/** Minimal active-link projection used to exclude already-linked members org-wide. */
export const activeLpPortalLinkRowSchema = z.object({
  id: uuidSchema,
  membership_id: uuidSchema,
  user_id: uuidSchema,
  lp_institution_id: uuidSchema,
});

/** Embedded parent document of a draft version (`!inner` embed; re-checked in TS). */
export const vdrDraftParentDocumentSchema = z.object({
  id: uuidSchema,
  fund_id: uuidSchema,
  archived_at: tsSchema.nullable(),
  discarded_at: tsSchema.nullable(),
});

/** Explicit column lists (never `select('*')`; storage_path is deliberately excluded). */
export const VDR_DOCUMENT_COLUMNS =
  "id, organization_id, fund_id, folder_id, title, internal_only, current_version_id, archived_at, discarded_at, row_version, created_by, created_at, updated_at";
export const VDR_VERSION_COLUMNS =
  "id, organization_id, document_id, version_number, original_filename, declared_size_bytes, status, uploaded_by, upload_expires_at, finalized_at, size_bytes, failure_reason, created_at";
export const VDR_FOLDER_COLUMNS =
  "id, organization_id, fund_id, name, archived_at, row_version, created_at, updated_at";
export const VDR_PERMISSION_COLUMNS =
  "id, organization_id, document_id, lp_institution_id, granted_by, granted_at, revoked_at, revoke_reason";
export const LP_PORTAL_LINK_COLUMNS =
  "id, organization_id, membership_id, user_id, lp_institution_id, granted_by, granted_at, revoked_at, revoke_reason";
export const ACTIVE_LP_PORTAL_LINK_COLUMNS = "id, membership_id, user_id, lp_institution_id";
/** Draft versions with their parent document embedded through the versions -> documents FK. */
export const VDR_DRAFT_VERSION_COLUMNS = `${VDR_VERSION_COLUMNS}, vdr_documents!vdr_document_versions_document_fk!inner(id, fund_id, archived_at, discarded_at)`;
/**
 * Document list: each document with its current version embedded through the
 * documents -> versions `vdr_documents_current_version_fk` (to-one). The hint is mandatory:
 * `vdr_document_versions_document_fk` links the same two tables in the other direction.
 */
export const VDR_DOCUMENT_LIST_COLUMNS = `${VDR_DOCUMENT_COLUMNS}, current_version:vdr_document_versions!vdr_documents_current_version_fk(${VDR_VERSION_COLUMNS})`;
/**
 * Active-grant counting: one row per grant with its document's fund embedded through
 * `vdr_permissions_document_fk` (`!inner`, so the fund filter on the embed filters grants).
 */
export const VDR_ACTIVE_PERMISSION_COUNT_COLUMNS =
  "document_id, vdr_documents!vdr_permissions_document_fk!inner(fund_id)";
/** Row shape of `VDR_ACTIVE_PERMISSION_COUNT_COLUMNS` (re-checked in TS). */
export const vdrActivePermissionCountRowSchema = z.object({
  document_id: uuidSchema,
  vdr_documents: z.object({ fund_id: uuidSchema }),
});
/** Version statuses that count as a draft (never `available` or `discarded`). */
export const VDR_DRAFT_VERSION_STATUSES = ["pending", "failed", "discarding"] as const satisfies readonly VdrVersionStatus[];

const vdrStoragePathSchema = z
  .string()
  .regex(
    /^org\/[0-9a-f-]{36}\/doc\/[0-9a-f-]{36}\/v\/[0-9a-f-]{36}\.pdf$/,
    "Unexpected storage path",
  );

export const beginVdrUploadRpcSchema = z.object({
  document: vdrDocumentRowSchema,
  version: vdrVersionRowSchema,
  upload: z.object({
    bucket: z.literal(VDR_BUCKET),
    storage_path: vdrStoragePathSchema,
    upload_expires_at: tsSchema,
  }),
});

export const finalizeVdrUploadRpcSchema = z.object({
  outcome: z.enum(["available", "failed"]),
  failure_reason: vdrFailureReasonSchema.nullable(),
  document: vdrDocumentRowSchema,
  version: vdrVersionRowSchema,
});

export const vdrFolderRpcSchema = z.object({ folder: vdrFolderRowSchema });
export const vdrPermissionRpcSchema = z.object({ permission: vdrPermissionRowSchema });
export const lpPortalLinkRpcSchema = z.object({ link: lpPortalLinkRowSchema });
export const vdrDocumentRevokeRpcSchema = z.object({
  document: vdrDocumentRowSchema,
  revoked_permission_count: z.number().int().nonnegative(),
});

export const lpSharedDocumentRowSchema = z.object({
  document_id: uuidSchema,
  title: z.string(),
  fund_id: uuidSchema,
  fund_name: z.string(),
  version_number: z.number().int().min(1),
  size_bytes: sizeSchema,
  finalized_at: tsSchema,
});

// -----------------------------------------------------------------------------
// `vdr-access` Edge Function contract (implemented by integrations-ai-builder)
// Request body: { action: 'sign', organizationId, documentId } | { action: 'discard', organizationId, versionId }
// -----------------------------------------------------------------------------
export const vdrAccessSignRequestSchema = z.object({
  action: z.literal("sign"),
  organizationId: uuidSchema,
  documentId: uuidSchema,
});
export const vdrAccessDiscardRequestSchema = z.object({
  action: z.literal("discard"),
  organizationId: uuidSchema,
  versionId: uuidSchema,
});
export const vdrAccessRequestSchema = z.discriminatedUnion("action", [
  vdrAccessSignRequestSchema,
  vdrAccessDiscardRequestSchema,
]);
export type VdrAccessRequest = z.infer<typeof vdrAccessRequestSchema>;

/** Success body for `sign`: the short-lived URL and its expiry. Only https URLs are accepted. */
export const vdrAccessSignResponseSchema = z.object({
  signedUrl: httpUrlSchema.refine((value) => value.startsWith("https://"), "Signed URLs must use https"),
  expiresAt: tsSchema,
  attemptId: uuidSchema,
});

/** Success body for `discard`. */
export const vdrAccessDiscardResponseSchema = z.object({
  versionId: uuidSchema,
  status: z.enum(["discarded", "failed"]),
  documentDiscarded: z.boolean(),
});

/** Error body (any non-2xx). Codes only; never messages that could hold tokens. */
export const vdrAccessErrorResponseSchema = z.object({
  error: z.object({ code: z.string().regex(/^[A-Z_]{2,40}$/) }),
});

// -----------------------------------------------------------------------------
// DTOs
// -----------------------------------------------------------------------------
export interface VdrDocumentDTO {
  id: string;
  organizationId: string;
  fundId: string;
  folderId: string | null;
  title: string;
  internalOnly: boolean;
  /** `null` until the first upload is finalized (hidden from LPs, unshareable). */
  currentVersionId: string | null;
  archivedAt: string | null;
  discardedAt: string | null;
  rowVersion: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VdrVersionDTO {
  id: string;
  organizationId: string;
  documentId: string;
  versionNumber: number;
  originalFilename: string;
  declaredSizeBytes: number;
  status: VdrVersionStatus;
  /** `expired` for a pending version whose upload window has passed. */
  effectiveStatus: VdrEffectiveVersionStatus;
  uploadedBy: string;
  uploadExpiresAt: string;
  finalizedAt: string | null;
  sizeBytes: number | null;
  failureReason: string | null;
  createdAt: string;
}

export interface VdrFolderDTO {
  id: string;
  organizationId: string;
  fundId: string;
  name: string;
  archivedAt: string | null;
  rowVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface VdrPermissionDTO {
  id: string;
  organizationId: string;
  documentId: string;
  lpInstitutionId: string;
  grantedBy: string | null;
  grantedAt: string;
  revokedAt: string | null;
  revokeReason: z.infer<typeof vdrPermissionRevokeReasonSchema> | null;
}

export interface LpPortalLinkDTO {
  id: string;
  organizationId: string;
  membershipId: string;
  userId: string;
  lpInstitutionId: string;
  grantedBy: string | null;
  grantedAt: string;
  revokedAt: string | null;
  revokeReason: z.infer<typeof vdrLinkRevokeReasonSchema> | null;
}

/** An ACTIVE portal link (revoked_at is null); one per (organization, user). */
export interface ActiveLpPortalLinkDTO {
  id: string;
  membershipId: string;
  userId: string;
  lpInstitutionId: string;
}

export interface BeginVdrUploadDTO {
  document: VdrDocumentDTO;
  version: VdrVersionDTO;
  bucket: typeof VDR_BUCKET;
  storagePath: string;
  uploadExpiresAt: string;
}

export interface FinalizeVdrUploadDTO {
  outcome: "available" | "failed";
  failureReason: string | null;
  document: VdrDocumentDTO;
  version: VdrVersionDTO;
}

export interface VdrDocumentChangeDTO {
  document: VdrDocumentDTO;
  revokedPermissionCount: number;
}

export interface LpSharedDocumentDTO {
  documentId: string;
  title: string;
  fundId: string;
  fundName: string;
  versionNumber: number;
  sizeBytes: number;
  finalizedAt: string;
}

export interface VdrSignedUrlDTO {
  /** Short-lived (60 s). Never log, persist or put it in an error. */
  signedUrl: string;
  expiresAt: string;
}

export interface VdrDiscardDTO {
  versionId: string;
  status: "discarded" | "failed";
  documentDiscarded: boolean;
}

// -----------------------------------------------------------------------------
// Mappers
// -----------------------------------------------------------------------------
export function effectiveVersionStatus(
  status: VdrVersionStatus,
  uploadExpiresAt: string,
  nowMs: number = Date.now(),
): VdrEffectiveVersionStatus {
  if (status === "pending" && Date.parse(uploadExpiresAt) <= nowMs) return "expired";
  return status;
}

export function mapVdrDocumentRow(row: unknown): VdrDocumentDTO | null {
  const parsed = vdrDocumentRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    fundId: r.fund_id,
    folderId: r.folder_id,
    title: r.title,
    internalOnly: r.internal_only,
    currentVersionId: r.current_version_id,
    archivedAt: r.archived_at,
    discardedAt: r.discarded_at,
    rowVersion: r.row_version,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function mapVdrVersionRow(row: unknown, nowMs: number = Date.now()): VdrVersionDTO | null {
  const parsed = vdrVersionRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    documentId: r.document_id,
    versionNumber: r.version_number,
    originalFilename: r.original_filename,
    declaredSizeBytes: r.declared_size_bytes,
    status: r.status,
    effectiveStatus: effectiveVersionStatus(r.status, r.upload_expires_at, nowMs),
    uploadedBy: r.uploaded_by,
    uploadExpiresAt: r.upload_expires_at,
    finalizedAt: r.finalized_at,
    sizeBytes: r.size_bytes,
    failureReason: r.failure_reason,
    createdAt: r.created_at,
  };
}

export function mapVdrFolderRow(row: unknown): VdrFolderDTO | null {
  const parsed = vdrFolderRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    fundId: r.fund_id,
    name: r.name,
    archivedAt: r.archived_at,
    rowVersion: r.row_version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function mapVdrPermissionRow(row: unknown): VdrPermissionDTO | null {
  const parsed = vdrPermissionRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    documentId: r.document_id,
    lpInstitutionId: r.lp_institution_id,
    grantedBy: r.granted_by,
    grantedAt: r.granted_at,
    revokedAt: r.revoked_at,
    revokeReason: r.revoke_reason,
  };
}

export function mapLpPortalLinkRow(row: unknown): LpPortalLinkDTO | null {
  const parsed = lpPortalLinkRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    organizationId: r.organization_id,
    membershipId: r.membership_id,
    userId: r.user_id,
    lpInstitutionId: r.lp_institution_id,
    grantedBy: r.granted_by,
    grantedAt: r.granted_at,
    revokedAt: r.revoked_at,
    revokeReason: r.revoke_reason,
  };
}

export function mapActiveLpPortalLinkRow(row: unknown): ActiveLpPortalLinkDTO | null {
  const parsed = activeLpPortalLinkRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return { id: r.id, membershipId: r.membership_id, userId: r.user_id, lpInstitutionId: r.lp_institution_id };
}

export function mapBeginVdrUploadRpc(raw: unknown): BeginVdrUploadDTO | null {
  const parsed = beginVdrUploadRpcSchema.safeParse(raw);
  if (!parsed.success) return null;
  const document = mapVdrDocumentRow(parsed.data.document);
  const version = mapVdrVersionRow(parsed.data.version);
  if (!document || !version) return null;
  return {
    document,
    version,
    bucket: parsed.data.upload.bucket,
    storagePath: parsed.data.upload.storage_path,
    uploadExpiresAt: parsed.data.upload.upload_expires_at,
  };
}

export function mapFinalizeVdrUploadRpc(raw: unknown): FinalizeVdrUploadDTO | null {
  const parsed = finalizeVdrUploadRpcSchema.safeParse(raw);
  if (!parsed.success) return null;
  const document = mapVdrDocumentRow(parsed.data.document);
  const version = mapVdrVersionRow(parsed.data.version);
  if (!document || !version) return null;
  return { outcome: parsed.data.outcome, failureReason: parsed.data.failure_reason, document, version };
}

export function mapLpSharedDocumentRow(row: unknown): LpSharedDocumentDTO | null {
  const parsed = lpSharedDocumentRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    documentId: r.document_id,
    title: r.title,
    fundId: r.fund_id,
    fundName: r.fund_name,
    versionNumber: r.version_number,
    sizeBytes: r.size_bytes,
    finalizedAt: r.finalized_at,
  };
}

// -----------------------------------------------------------------------------
// Capabilities (UI affordances only; the database remains the authority)
// -----------------------------------------------------------------------------
export interface VdrCapabilitiesDTO {
  /** Internal metadata (folders, all documents, versions, grants, access logs). */
  canViewInternalVdr: boolean;
  canUploadDocument: boolean;
  /** Owner/admin may choose shareable; a deal lead's uploads are always internal-only. */
  canChooseVisibility: boolean;
  canReplaceDocument: boolean;
  canShareDocument: boolean;
  canRevokeShare: boolean;
  canSetInternalOnly: boolean;
  canArchiveDocument: boolean;
  canManageFolders: boolean;
  canManagePortalLinks: boolean;
  canDiscardAnyVersion: boolean;
  /** Deal leads: only versions they uploaded themselves. */
  canDiscardOwnVersion: boolean;
  /** Request a short-lived signed URL (internal team, or an LP for shared documents). */
  canOpenDocuments: boolean;
  /** External LP portal list of shared documents. */
  canViewLpSharedList: boolean;
  isReadOnlySandbox: boolean;
}

export function deriveVdrCapabilities(role: OrgMemberRole | null, isSandbox: boolean): VdrCapabilitiesDTO {
  const isManager = role === "owner" || role === "admin";
  const isInternal = isManager || role === "deal_lead";
  const isLp = role === "external_lp";
  const writable = !isSandbox;
  return {
    canViewInternalVdr: isInternal,
    canUploadDocument: writable && isInternal,
    canChooseVisibility: writable && isManager,
    canReplaceDocument: writable && isManager,
    canShareDocument: writable && isManager,
    canRevokeShare: writable && isManager,
    canSetInternalOnly: writable && isManager,
    canArchiveDocument: writable && isManager,
    canManageFolders: writable && isManager,
    canManagePortalLinks: writable && isManager,
    canDiscardAnyVersion: writable && isManager,
    canDiscardOwnVersion: writable && isInternal,
    canOpenDocuments: writable && (isInternal || isLp),
    canViewLpSharedList: writable && isLp,
    isReadOnlySandbox: isSandbox,
  };
}

// -----------------------------------------------------------------------------
// Access attempts (`vdr_access_logs`, read-only for owner/admin/deal_lead under RLS)
//
// One `authorized` row per attempt (id = attempt_id) plus AT MOST ONE terminal row
// (`signed` | `sign_failed`). These rows record that a short-lived link was AUTHORIZED
// and whether it was SIGNED. They never prove that anyone looked at or saved the file,
// so labels must never claim that.
// -----------------------------------------------------------------------------
export const vdrAccessLogEventSchema = z.enum(["authorized", "signed", "sign_failed"]);
export type VdrAccessLogEvent = z.infer<typeof vdrAccessLogEventSchema>;

/** Explicit column list. `watermark` (holds the institution name) is deliberately excluded. */
export const VDR_ACCESS_LOG_COLUMNS =
  "id, organization_id, attempt_id, event, actor_user_id, document_id, version_id, lp_institution_id, ttl_seconds, expires_at, error_code, created_at";

/** Mirrors the migration CHECK constraints, so a row that violates them is rejected here too. */
export const vdrAccessLogRowSchema = z
  .object({
    id: uuidSchema,
    organization_id: uuidSchema,
    attempt_id: uuidSchema,
    event: vdrAccessLogEventSchema,
    actor_user_id: uuidSchema.nullable(),
    document_id: uuidSchema,
    version_id: uuidSchema,
    lp_institution_id: uuidSchema.nullable(),
    ttl_seconds: z.number().int().min(1).max(300),
    expires_at: tsSchema.nullable(),
    error_code: z.string().regex(/^[a-z0-9_]{1,64}$/).nullable(),
    created_at: tsSchema,
  })
  .superRefine((row, ctx) => {
    if ((row.event === "authorized") !== (row.id === row.attempt_id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["attempt_id"], message: "Attempt identity mismatch" });
    }
    if ((row.event === "signed") !== (row.expires_at !== null)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["expires_at"], message: "Expiry only on signed rows" });
    }
    if ((row.event === "sign_failed") !== (row.error_code !== null)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["error_code"], message: "Error code only on failed rows" });
    }
  });
export type VdrAccessLogRow = z.infer<typeof vdrAccessLogRowSchema>;

export type VdrAccessAttemptOutcome = "signed" | "sign_failed" | "unresolved";

export interface VdrAccessAttemptDTO {
  attemptId: string;
  documentId: string;
  versionId: string;
  actorUserId: string | null;
  /** `null` for internal-team access. */
  lpInstitutionId: string | null;
  /** `created_at` of the `authorized` row (ISO, UTC). */
  authorizedAt: string;
  /** `unresolved` = authorized, but no signing outcome was recorded (or is not yet recorded). */
  outcome: VdrAccessAttemptOutcome;
  /** Link-token expiry; only for `signed`. */
  expiresAt: string | null;
  /** Short machine code; only for `sign_failed`. */
  errorCode: string | null;
}

export interface VdrAccessAttemptGrouping {
  /** Newest first by `authorizedAt`, ties broken by `attemptId`. */
  attempts: VdrAccessAttemptDTO[];
  /** Rows that failed validation or were exact-id duplicates. */
  malformedRowCount: number;
  /**
   * Attempts dropped because they cannot be reported honestly: a terminal row without its
   * `authorized` row (e.g. outside the fetched window), more than one authorized or terminal
   * row, or a terminal row that does not match its authorized row.
   */
  incompleteAttemptCount: number;
}

/** Pure: groups access-log rows by attempt. The terminal row (if any) decides the outcome. */
export function groupVdrAccessAttempts(rows: readonly unknown[]): VdrAccessAttemptGrouping {
  let malformedRowCount = 0;
  let incompleteAttemptCount = 0;
  const seenIds = new Set<string>();
  const byAttempt = new Map<string, { authorized: VdrAccessLogRow[]; terminal: VdrAccessLogRow[] }>();

  for (const raw of rows) {
    const parsed = vdrAccessLogRowSchema.safeParse(raw);
    if (!parsed.success || seenIds.has(parsed.data.id)) {
      malformedRowCount += 1;
      continue;
    }
    const row = parsed.data;
    seenIds.add(row.id);
    const group = byAttempt.get(row.attempt_id) ?? { authorized: [], terminal: [] };
    if (row.event === "authorized") group.authorized.push(row);
    else group.terminal.push(row);
    byAttempt.set(row.attempt_id, group);
  }

  const attempts: VdrAccessAttemptDTO[] = [];
  for (const group of byAttempt.values()) {
    const auth = group.authorized[0];
    const terminal = group.terminal[0];
    const consistent =
      auth !== undefined &&
      group.authorized.length === 1 &&
      group.terminal.length <= 1 &&
      (terminal === undefined ||
        (terminal.organization_id === auth.organization_id &&
          terminal.actor_user_id === auth.actor_user_id &&
          terminal.document_id === auth.document_id &&
          terminal.version_id === auth.version_id &&
          terminal.lp_institution_id === auth.lp_institution_id));
    if (!consistent || auth === undefined) {
      incompleteAttemptCount += 1;
      continue;
    }
    attempts.push({
      attemptId: auth.attempt_id,
      documentId: auth.document_id,
      versionId: auth.version_id,
      actorUserId: auth.actor_user_id,
      lpInstitutionId: auth.lp_institution_id,
      authorizedAt: auth.created_at,
      outcome: terminal ? (terminal.event === "signed" ? "signed" : "sign_failed") : "unresolved",
      expiresAt: terminal?.event === "signed" ? terminal.expires_at : null,
      errorCode: terminal?.event === "sign_failed" ? terminal.error_code : null,
    });
  }

  attempts.sort((a, b) => {
    if (a.authorizedAt !== b.authorizedAt) return a.authorizedAt < b.authorizedAt ? 1 : -1;
    return a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0;
  });
  return { attempts, malformedRowCount, incompleteAttemptCount };
}

export type VdrAccessAttemptTone = "neutral" | "warning" | "danger";

export interface VdrAccessAttemptDescription {
  label: string;
  tone: VdrAccessAttemptTone;
  /** Link-token expiry (ISO) for the UI to format; only for `signed`. */
  expiresAt: string | null;
}

/**
 * Honest labels: an access row proves a link was authorized/issued, never that the file was
 * looked at or saved. Do not add wording that claims otherwise.
 */
export function describeVdrAccessAttempt(
  dto: Pick<VdrAccessAttemptDTO, "outcome" | "expiresAt">,
): VdrAccessAttemptDescription {
  switch (dto.outcome) {
    case "signed":
      return { label: "Access link issued", tone: "neutral", expiresAt: dto.expiresAt };
    case "sign_failed":
      return { label: "Link signing failed", tone: "danger", expiresAt: null };
    case "unresolved":
      return { label: "Authorized (signing outcome unknown)", tone: "warning", expiresAt: null };
  }
}

/** Explanatory copy for the link TTL. The figure is the token lifetime, not a hard cutoff. */
export const VDR_LINK_TTL_COPY =
  `Access links use a ${VDR_SIGNED_URL_TTL_SECONDS}-second token. That is the lifetime of the link token, ` +
  "not a hard cutoff on access: browser caches, CDN propagation and already-downloaded copies are " +
  "outside the app's control.";

export type VdrErrorCode =
  | "VALIDATION_ERROR"
  | "ENV_UNCONFIGURED"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "SANDBOX_LOCKED"
  | "NOT_FOUND"
  | "STALE_WRITE"
  | "ARCHIVED_RECORD"
  | "INVALID_STATE"
  | "INVALID_MEMBER"
  | "ALREADY_LINKED"
  | "ALREADY_REVOKED"
  | "ALREADY_SHARED"
  | "INTERNAL_ONLY"
  | "NOT_PUBLISHED"
  | "FOLDER_NOT_EMPTY"
  | "DUPLICATE_NAME"
  | "SIGN_FAILED"
  | "OPERATION_FAILED";
