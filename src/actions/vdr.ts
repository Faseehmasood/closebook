"use server";

import type { ActionResult } from "@/lib/schemas/common";
import {
  type ArchiveVdrDocumentInput,
  archiveVdrDocumentSchema,
  type ArchiveVdrFolderInput,
  archiveVdrFolderSchema,
  type BeginVdrReplacementInput,
  beginVdrReplacementSchema,
  type BeginVdrUploadDTO,
  type BeginVdrUploadInput,
  beginVdrUploadSchema,
  type CreateVdrFolderInput,
  createVdrFolderSchema,
  discardVdrVersionSchema,
  type FinalizeVdrUploadDTO,
  type FinalizeVdrUploadInput,
  finalizeVdrUploadSchema,
  type GrantLpPortalAccessInput,
  grantLpPortalAccessSchema,
  type LpPortalLinkDTO,
  lpPortalLinkRpcSchema,
  mapBeginVdrUploadRpc,
  mapFinalizeVdrUploadRpc,
  mapLpPortalLinkRow,
  mapVdrDocumentRow,
  mapVdrFolderRow,
  mapVdrPermissionRow,
  type RenameVdrFolderInput,
  renameVdrFolderSchema,
  requestVdrDocumentUrlSchema,
  type RevokeLpPortalAccessInput,
  revokeLpPortalAccessSchema,
  type RevokeVdrPermissionInput,
  revokeVdrPermissionSchema,
  type SetVdrDocumentInternalOnlyInput,
  setVdrDocumentInternalOnlySchema,
  type ShareVdrDocumentInput,
  shareVdrDocumentSchema,
  vdrAccessDiscardResponseSchema,
  vdrAccessSignResponseSchema,
  type VdrDiscardDTO,
  type VdrDocumentChangeDTO,
  vdrDocumentRevokeRpcSchema,
  type VdrFolderDTO,
  vdrFolderRpcSchema,
  type VdrPermissionDTO,
  vdrPermissionRpcSchema,
  type VdrSignedUrlDTO,
} from "@/lib/schemas/vdr";
import { crmValidationFailure, requireCrmSession } from "@/lib/services/crm-mutations";
import { callVdrRpc, invokeVdrAccess, revalidateVdr, vdrFailure } from "@/lib/services/vdr-mutations";

/**
 * Cycle 5 VDR Server Actions. Cookie-bound client ONLY (never service_role). Zod first; every
 * mutation is a SECURITY DEFINER RPC that authorizes the caller (uid, active role, sandbox)
 * before reading any row. URL signing and object removal happen in the `vdr-access` Edge
 * Function, invoked with the user's JWT; the function re-runs the authorize RPC itself.
 */

function mapLinkRpc(raw: unknown): LpPortalLinkDTO | null {
  const parsed = lpPortalLinkRpcSchema.safeParse(raw);
  return parsed.success ? mapLpPortalLinkRow(parsed.data.link) : null;
}

function mapFolderRpc(raw: unknown): VdrFolderDTO | null {
  const parsed = vdrFolderRpcSchema.safeParse(raw);
  return parsed.success ? mapVdrFolderRow(parsed.data.folder) : null;
}

function mapPermissionRpc(raw: unknown): VdrPermissionDTO | null {
  const parsed = vdrPermissionRpcSchema.safeParse(raw);
  return parsed.success ? mapVdrPermissionRow(parsed.data.permission) : null;
}

function mapDocumentChangeRpc(raw: unknown): VdrDocumentChangeDTO | null {
  const parsed = vdrDocumentRevokeRpcSchema.safeParse(raw);
  if (!parsed.success) return null;
  const document = mapVdrDocumentRow(parsed.data.document);
  return document ? { document, revokedPermissionCount: parsed.data.revoked_permission_count } : null;
}

// --- Portal links (owner/admin) ------------------------------------------------
export async function grantLpPortalAccessAction(
  input: GrantLpPortalAccessInput,
): Promise<ActionResult<LpPortalLinkDTO>> {
  const parsed = grantLpPortalAccessSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "grant_lp_portal_access",
    {
      p_org: parsed.data.organizationId,
      p_membership_id: parsed.data.membershipId,
      p_lp_institution: parsed.data.lpInstitutionId,
    },
    mapLinkRpc,
  );
}

export async function revokeLpPortalAccessAction(
  input: RevokeLpPortalAccessInput,
): Promise<ActionResult<LpPortalLinkDTO>> {
  const parsed = revokeLpPortalAccessSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "revoke_lp_portal_access",
    { p_org: parsed.data.organizationId, p_link_id: parsed.data.linkId },
    mapLinkRpc,
  );
}

// --- Folders (owner/admin) -------------------------------------------------------
export async function createVdrFolderAction(input: CreateVdrFolderInput): Promise<ActionResult<VdrFolderDTO>> {
  const parsed = createVdrFolderSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "create_vdr_folder",
    { p_org: parsed.data.organizationId, p_fund: parsed.data.fundId, p_name: parsed.data.name },
    mapFolderRpc,
  );
}

export async function renameVdrFolderAction(input: RenameVdrFolderInput): Promise<ActionResult<VdrFolderDTO>> {
  const parsed = renameVdrFolderSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "rename_vdr_folder",
    {
      p_org: parsed.data.organizationId,
      p_folder: parsed.data.folderId,
      p_name: parsed.data.name,
      p_expected_row_version: parsed.data.expectedRowVersion,
    },
    mapFolderRpc,
  );
}

export async function archiveVdrFolderAction(input: ArchiveVdrFolderInput): Promise<ActionResult<VdrFolderDTO>> {
  const parsed = archiveVdrFolderSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "archive_vdr_folder",
    { p_org: parsed.data.organizationId, p_folder: parsed.data.folderId },
    mapFolderRpc,
  );
}

// --- Uploads -----------------------------------------------------------------------
/**
 * Owner/admin/deal lead. Creates a draft document + pending version and returns the
 * server-generated storage path. The browser then uploads with `uploadVdrFile` and calls
 * `finalizeVdrUploadAction`. A deal lead's document is always internal-only (DB-enforced).
 */
export async function beginVdrUploadAction(input: BeginVdrUploadInput): Promise<ActionResult<BeginVdrUploadDTO>> {
  const parsed = beginVdrUploadSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "begin_vdr_upload",
    {
      p_org: parsed.data.organizationId,
      p_fund: parsed.data.fundId,
      p_folder: parsed.data.folderId,
      p_title: parsed.data.title,
      p_internal_only: parsed.data.internalOnly,
      p_original_filename: parsed.data.originalFilename,
      p_declared_size_bytes: parsed.data.declaredSizeBytes,
    },
    mapBeginVdrUploadRpc,
  );
}

/** Owner/admin only: a new version of an existing document. */
export async function beginVdrReplacementAction(
  input: BeginVdrReplacementInput,
): Promise<ActionResult<BeginVdrUploadDTO>> {
  const parsed = beginVdrReplacementSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "begin_vdr_replacement",
    {
      p_org: parsed.data.organizationId,
      p_document: parsed.data.documentId,
      p_original_filename: parsed.data.originalFilename,
      p_declared_size_bytes: parsed.data.declaredSizeBytes,
      p_expected_row_version: parsed.data.expectedRowVersion,
    },
    mapBeginVdrUploadRpc,
  );
}

/**
 * Verifies the uploaded object (declared Content-Type and size from Storage metadata, NOT the
 * file contents) and publishes the version. `outcome: 'failed'` is a successful call whose
 * upload was rejected (`failureReason`: expired, object_missing, too_large, empty, wrong_mime).
 */
export async function finalizeVdrUploadAction(
  input: FinalizeVdrUploadInput,
): Promise<ActionResult<FinalizeVdrUploadDTO>> {
  const parsed = finalizeVdrUploadSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "finalize_vdr_upload",
    { p_org: parsed.data.organizationId, p_version: parsed.data.versionId },
    mapFinalizeVdrUploadRpc,
  );
}

// --- Sharing (owner/admin) -------------------------------------------------------------
export async function shareVdrDocumentAction(input: ShareVdrDocumentInput): Promise<ActionResult<VdrPermissionDTO>> {
  const parsed = shareVdrDocumentSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "share_vdr_document",
    {
      p_org: parsed.data.organizationId,
      p_document: parsed.data.documentId,
      p_lp_institution: parsed.data.lpInstitutionId,
    },
    mapPermissionRpc,
  );
}

export async function revokeVdrPermissionAction(
  input: RevokeVdrPermissionInput,
): Promise<ActionResult<VdrPermissionDTO>> {
  const parsed = revokeVdrPermissionSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "revoke_vdr_permission",
    { p_org: parsed.data.organizationId, p_permission: parsed.data.permissionId },
    mapPermissionRpc,
  );
}

/** Making a document internal revokes every active grant; making it shareable restores none. */
export async function setVdrDocumentInternalOnlyAction(
  input: SetVdrDocumentInternalOnlyInput,
): Promise<ActionResult<VdrDocumentChangeDTO>> {
  const parsed = setVdrDocumentInternalOnlySchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "set_vdr_document_internal_only",
    {
      p_org: parsed.data.organizationId,
      p_document: parsed.data.documentId,
      p_internal_only: parsed.data.internalOnly,
      p_expected_row_version: parsed.data.expectedRowVersion,
    },
    mapDocumentChangeRpc,
  );
}

export async function archiveVdrDocumentAction(
  input: ArchiveVdrDocumentInput,
): Promise<ActionResult<VdrDocumentChangeDTO>> {
  const parsed = archiveVdrDocumentSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;
  return callVdrRpc(
    session.auth.supabase,
    "archive_vdr_document",
    { p_org: parsed.data.organizationId, p_document: parsed.data.documentId },
    mapDocumentChangeRpc,
  );
}

// --- Edge Function actions --------------------------------------------------------------
/**
 * Returns a 60-second signed URL for the document's current version. The URL is returned ONLY
 * in this success payload: it is never logged and never part of an error result.
 */
export async function requestVdrDocumentUrlAction(
  organizationId: string,
  documentId: string,
): Promise<ActionResult<VdrSignedUrlDTO>> {
  const parsed = requestVdrDocumentUrlSchema.safeParse({ organizationId, documentId });
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const result = await invokeVdrAccess(session.auth.supabase, {
    action: "sign",
    organizationId: parsed.data.organizationId,
    documentId: parsed.data.documentId,
  });
  if (!result.ok) return vdrFailure(result.code);

  const body = vdrAccessSignResponseSchema.safeParse(result.data);
  if (!body.success) return vdrFailure("OPERATION_FAILED");
  return { success: true, data: { signedUrl: body.data.signedUrl, expiresAt: body.data.expiresAt } };
}

/** Owner/admin: any pending/failed version; deal lead: only their own. Never a published one. */
export async function discardVdrVersionAction(
  organizationId: string,
  versionId: string,
): Promise<ActionResult<VdrDiscardDTO>> {
  const parsed = discardVdrVersionSchema.safeParse({ organizationId, versionId });
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const result = await invokeVdrAccess(session.auth.supabase, {
    action: "discard",
    organizationId: parsed.data.organizationId,
    versionId: parsed.data.versionId,
  });
  if (!result.ok) return vdrFailure(result.code);

  const body = vdrAccessDiscardResponseSchema.safeParse(result.data);
  if (!body.success) return vdrFailure("OPERATION_FAILED");
  revalidateVdr();
  return { success: true, data: body.data };
}
