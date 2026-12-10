import "server-only";

import { uuidSchema } from "@/lib/schemas/common";
import {
  LP_PORTAL_LINK_COLUMNS,
  type LpPortalLinkDTO,
  type LpSharedDocumentDTO,
  mapLpPortalLinkRow,
  mapLpSharedDocumentRow,
  mapVdrDocumentRow,
  mapVdrFolderRow,
  mapVdrPermissionRow,
  mapVdrVersionRow,
  VDR_DOCUMENT_COLUMNS,
  VDR_FOLDER_COLUMNS,
  VDR_PERMISSION_COLUMNS,
  VDR_VERSION_COLUMNS,
  type VdrDocumentDTO,
  type VdrFolderDTO,
  type VdrPermissionDTO,
  type VdrVersionDTO,
} from "@/lib/schemas/vdr";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

export { deriveVdrCapabilities as getVdrCapabilities } from "@/lib/schemas/vdr";

/**
 * Cycle 5 VDR readers. Cookie-bound client + RLS only: internal metadata is visible to
 * owner/admin/deal_lead; external LPs, non-members and other tenants get empty results.
 * LPs read through `listLpSharedVdrDocuments` (definer RPC with the live access check).
 * Every list is bounded and fetched one row past its bound to detect truncation. Readers
 * throw a generic error on a query failure so the route error boundary renders.
 */

export const VDR_FOLDERS_LIMIT = 200;
export const VDR_DOCUMENTS_LIMIT = 500;
export const VDR_VERSIONS_LIMIT = 100;
export const VDR_PERMISSIONS_LIMIT = 200;
export const VDR_LINKS_LIMIT = 200;

export interface BoundedList<T> {
  items: T[];
  truncated: boolean;
  droppedRowCount: number;
}

function bounded<T>(rows: unknown[] | null, limit: number, map: (row: unknown) => T | null): BoundedList<T> {
  const all: unknown[] = rows ?? [];
  const items = all.slice(0, limit).flatMap((row) => {
    const mapped = map(row);
    return mapped ? [mapped] : [];
  });
  return {
    items,
    truncated: all.length > limit,
    droppedRowCount: Math.min(all.length, limit) - items.length,
  };
}

function emptyList<T>(): BoundedList<T> {
  return { items: [], truncated: false, droppedRowCount: 0 };
}

export async function listVdrFolders(organizationId: string, fundId: string): Promise<BoundedList<VdrFolderDTO>> {
  const org = uuidSchema.safeParse(organizationId);
  const fund = uuidSchema.safeParse(fundId);
  const verified = org.success && fund.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !fund.success || !verified) return emptyList();

  const { data, error } = await verified.supabase
    .from("vdr_folders")
    .select(VDR_FOLDER_COLUMNS)
    .eq("organization_id", org.data)
    .eq("fund_id", fund.data)
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .limit(VDR_FOLDERS_LIMIT + 1);
  if (error) throw new Error("Unable to load folders.");
  return bounded(data, VDR_FOLDERS_LIMIT, mapVdrFolderRow);
}

/** A document plus its current version (if published), loaded with one batched `.in()` query. */
export interface VdrDocumentListItemDTO extends VdrDocumentDTO {
  currentVersion: VdrVersionDTO | null;
}

export async function listVdrDocuments(
  organizationId: string,
  fundId: string,
): Promise<BoundedList<VdrDocumentListItemDTO>> {
  const org = uuidSchema.safeParse(organizationId);
  const fund = uuidSchema.safeParse(fundId);
  const verified = org.success && fund.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !fund.success || !verified) return emptyList();

  const { data, error } = await verified.supabase
    .from("vdr_documents")
    .select(VDR_DOCUMENT_COLUMNS)
    .eq("organization_id", org.data)
    .eq("fund_id", fund.data)
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(VDR_DOCUMENTS_LIMIT + 1);
  if (error) throw new Error("Unable to load documents.");

  const documents = bounded(data, VDR_DOCUMENTS_LIMIT, mapVdrDocumentRow);
  const versionIds = documents.items.flatMap((d) => (d.currentVersionId ? [d.currentVersionId] : []));
  const versionsById = new Map<string, VdrVersionDTO>();
  if (versionIds.length > 0) {
    const versions = await verified.supabase
      .from("vdr_document_versions")
      .select(VDR_VERSION_COLUMNS)
      .eq("organization_id", org.data)
      .in("id", versionIds)
      .limit(versionIds.length);
    if (versions.error) throw new Error("Unable to load documents.");
    for (const row of (versions.data as unknown[] | null) ?? []) {
      const mapped = mapVdrVersionRow(row);
      if (mapped) versionsById.set(mapped.id, mapped);
    }
  }

  return {
    ...documents,
    items: documents.items.map((d) => ({
      ...d,
      currentVersion: d.currentVersionId ? (versionsById.get(d.currentVersionId) ?? null) : null,
    })),
  };
}

export async function listVdrDocumentVersions(
  organizationId: string,
  documentId: string,
): Promise<BoundedList<VdrVersionDTO>> {
  const org = uuidSchema.safeParse(organizationId);
  const doc = uuidSchema.safeParse(documentId);
  const verified = org.success && doc.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !doc.success || !verified) return emptyList();

  const { data, error } = await verified.supabase
    .from("vdr_document_versions")
    .select(VDR_VERSION_COLUMNS)
    .eq("organization_id", org.data)
    .eq("document_id", doc.data)
    .order("version_number", { ascending: false })
    .limit(VDR_VERSIONS_LIMIT + 1);
  if (error) throw new Error("Unable to load versions.");
  return bounded(data, VDR_VERSIONS_LIMIT, (row) => mapVdrVersionRow(row));
}

export interface VdrPermissionWithInstitutionDTO extends VdrPermissionDTO {
  lpInstitutionName: string | null;
}

export interface VdrDocumentDetailDTO {
  document: VdrDocumentDTO;
  versions: BoundedList<VdrVersionDTO>;
  /** Active and revoked grants, newest first, with institution names (batched lookup). */
  permissions: BoundedList<VdrPermissionWithInstitutionDTO>;
}

/** `null` for invalid ids or a document the caller cannot see (RLS). */
export async function getVdrDocumentDetail(
  organizationId: string,
  documentId: string,
): Promise<VdrDocumentDetailDTO | null> {
  const org = uuidSchema.safeParse(organizationId);
  const doc = uuidSchema.safeParse(documentId);
  const verified = org.success && doc.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !doc.success || !verified) return null;
  const { supabase } = verified;

  const docResult = await supabase
    .from("vdr_documents")
    .select(VDR_DOCUMENT_COLUMNS)
    .eq("organization_id", org.data)
    .eq("id", doc.data)
    .maybeSingle();
  if (docResult.error) throw new Error("Unable to load the document.");
  if (!docResult.data) return null;
  const document = mapVdrDocumentRow(docResult.data);
  if (!document) throw new Error("Unable to load the document.");

  const versions = await listVdrDocumentVersions(org.data, doc.data);

  const permResult = await supabase
    .from("vdr_permissions")
    .select(VDR_PERMISSION_COLUMNS)
    .eq("organization_id", org.data)
    .eq("document_id", doc.data)
    .order("granted_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(VDR_PERMISSIONS_LIMIT + 1);
  if (permResult.error) throw new Error("Unable to load the document.");
  const permissions = bounded(permResult.data, VDR_PERMISSIONS_LIMIT, mapVdrPermissionRow);

  const institutionIds = [...new Set(permissions.items.map((p) => p.lpInstitutionId))];
  const names = new Map<string, string>();
  if (institutionIds.length > 0) {
    const inst = await supabase
      .from("lp_institutions")
      .select("id, name")
      .eq("organization_id", org.data)
      .in("id", institutionIds)
      .limit(institutionIds.length);
    if (inst.error) throw new Error("Unable to load the document.");
    for (const row of (inst.data as unknown[] | null) ?? []) {
      const parsed = uuidSchema.safeParse((row as { id?: unknown }).id);
      const name = (row as { name?: unknown }).name;
      if (parsed.success && typeof name === "string") names.set(parsed.data, name);
    }
  }

  return {
    document,
    versions,
    permissions: {
      ...permissions,
      items: permissions.items.map((p) => ({ ...p, lpInstitutionName: names.get(p.lpInstitutionId) ?? null })),
    },
  };
}

/** Portal links (active and revoked) for one LP institution, newest first. */
export async function listLpPortalLinks(
  organizationId: string,
  lpInstitutionId: string,
): Promise<BoundedList<LpPortalLinkDTO>> {
  const org = uuidSchema.safeParse(organizationId);
  const inst = uuidSchema.safeParse(lpInstitutionId);
  const verified = org.success && inst.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !inst.success || !verified) return emptyList();

  const { data, error } = await verified.supabase
    .from("lp_portal_access")
    .select(LP_PORTAL_LINK_COLUMNS)
    .eq("organization_id", org.data)
    .eq("lp_institution_id", inst.data)
    .order("granted_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(VDR_LINKS_LIMIT + 1);
  if (error) throw new Error("Unable to load portal access.");
  return bounded(data, VDR_LINKS_LIMIT, mapLpPortalLinkRow);
}

/**
 * External LP view: documents shared with the caller's linked institution that pass the
 * full live access check (definer RPC, capped at 500 rows). Empty for everyone else.
 */
export async function listLpSharedVdrDocuments(organizationId: string): Promise<LpSharedDocumentDTO[]> {
  const org = uuidSchema.safeParse(organizationId);
  const verified = org.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !verified) return [];

  const { data, error } = await verified.supabase.rpc("list_lp_shared_vdr_documents", { p_org: org.data });
  if (error) throw new Error("Unable to load shared documents.");
  const rows: unknown[] = Array.isArray(data) ? data : [];
  return rows.flatMap((row) => {
    const mapped = mapLpSharedDocumentRow(row);
    return mapped ? [mapped] : [];
  });
}
