import "server-only";

import { uuidSchema } from "@/lib/schemas/common";
import {
  ACTIVE_LP_PORTAL_LINK_COLUMNS,
  type ActiveLpPortalLinkDTO,
  mapActiveLpPortalLinkRow,
  VDR_DRAFT_VERSION_COLUMNS,
  VDR_DRAFT_VERSION_STATUSES,
  vdrDraftParentDocumentSchema,
  LP_PORTAL_LINK_COLUMNS,
  type LpPortalLinkDTO,
  type LpSharedDocumentDTO,
  mapLpPortalLinkRow,
  mapLpSharedDocumentRow,
  mapVdrDocumentRow,
  mapVdrFolderRow,
  mapVdrPermissionRow,
  mapVdrVersionRow,
  VDR_ACTIVE_PERMISSION_COUNT_COLUMNS,
  VDR_DOCUMENT_COLUMNS,
  VDR_DOCUMENT_LIST_COLUMNS,
  vdrActivePermissionCountRowSchema,
  VDR_FOLDER_COLUMNS,
  VDR_PERMISSION_COLUMNS,
  VDR_VERSION_COLUMNS,
  type VdrDocumentDTO,
  type VdrFolderDTO,
  type VdrPermissionDTO,
  type VdrVersionDTO,
  groupVdrAccessAttempts,
  VDR_ACCESS_LOG_COLUMNS,
  type VdrAccessAttemptDTO,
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

/**
 * A document plus its current version (if published) and its number of active LP grants.
 * The version is embedded in the documents query; grants come from ONE fund-scoped query
 * (never per document, and never an id list that grows with the page size).
 */
export interface VdrDocumentListItemDTO extends VdrDocumentDTO {
  currentVersion: VdrVersionDTO | null;
  /** Active (non-revoked) grants. A lower bound when `permissionCountsTruncated` is true. */
  activePermissionCount: number;
}

/**
 * Hard bound on active-grant rows fetched to compute counts. Set to the Supabase default
 * PostgREST `max-rows` (1000): reaching it means counts may be low, so it is flagged.
 */
export const VDR_PERMISSION_COUNT_MAX_ROWS = 1000;

export interface VdrDocumentList extends BoundedList<VdrDocumentListItemDTO> {
  /** True when the active-grant fetch hit its bound, so some counts may be undercounted. */
  permissionCountsTruncated: boolean;
}

export async function listVdrDocuments(organizationId: string, fundId: string): Promise<VdrDocumentList> {
  const org = uuidSchema.safeParse(organizationId);
  const fund = uuidSchema.safeParse(fundId);
  const verified = org.success && fund.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !fund.success || !verified) return { ...emptyList(), permissionCountsTruncated: false };

  // The current version is embedded (to-one, `vdr_documents_current_version_fk`), so no
  // second query and no id list in the URL.
  const { data, error } = await verified.supabase
    .from("vdr_documents")
    .select(VDR_DOCUMENT_LIST_COLUMNS)
    .eq("organization_id", org.data)
    .eq("fund_id", fund.data)
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(VDR_DOCUMENTS_LIMIT + 1);
  if (error) throw new Error("Unable to load documents.");

  const documents = bounded<VdrDocumentDTO & { currentVersion: VdrVersionDTO | null }>(
    Array.isArray(data) ? data : [],
    VDR_DOCUMENTS_LIMIT,
    (row) => {
      const document = mapVdrDocumentRow(row);
      if (!document) return null;
      const embedded: unknown = (row as { current_version?: unknown } | null)?.current_version ?? null;
      const version = embedded === null ? null : mapVdrVersionRow(embedded);
      // Defence in depth: the embed must be exactly this document's current version.
      const currentVersion =
        version &&
        version.id === document.currentVersionId &&
        version.documentId === document.id &&
        version.organizationId === document.organizationId
          ? version
          : null;
      return { ...document, currentVersion };
    },
  );

  // Active grants of the FUND's documents: filtered through the `!inner` document embed,
  // so the URL never grows with the document count. Counts are kept only for documents on
  // the returned page. Grants of documents past the page still use up the row bound, so
  // `permissionCountsTruncated` (bound reached) stays a conservative "counts may be low".
  const activeCounts = new Map<string, number>();
  let permissionCountsTruncated = false;
  if (documents.items.length > 0) {
    const pageIds = new Set(documents.items.map((d) => d.id));
    const perms = await verified.supabase
      .from("vdr_permissions")
      .select(VDR_ACTIVE_PERMISSION_COUNT_COLUMNS)
      .eq("organization_id", org.data)
      .eq("vdr_documents.fund_id", fund.data)
      .is("revoked_at", null)
      .order("document_id", { ascending: true })
      .order("id", { ascending: true })
      .limit(VDR_PERMISSION_COUNT_MAX_ROWS);
    if (perms.error) throw new Error("Unable to load documents.");
    const rows: unknown[] = Array.isArray(perms.data) ? perms.data : [];
    permissionCountsTruncated = rows.length >= VDR_PERMISSION_COUNT_MAX_ROWS;
    for (const row of rows) {
      const parsed = vdrActivePermissionCountRowSchema.safeParse(row);
      if (!parsed.success || parsed.data.vdr_documents.fund_id !== fund.data) continue;
      const documentId = parsed.data.document_id;
      if (pageIds.has(documentId)) activeCounts.set(documentId, (activeCounts.get(documentId) ?? 0) + 1);
    }
  }

  return {
    ...documents,
    permissionCountsTruncated,
    items: documents.items.map((d) => ({ ...d, activePermissionCount: activeCounts.get(d.id) ?? 0 })),
  };
}

export const VDR_DRAFT_VERSIONS_LIMIT = 200;

/**
 * Unpublished versions (pending, failed, discarding; `effectiveStatus` shows `expired` for a
 * pending version past its upload window) of the fund's non-archived, non-discarded
 * documents, newest first. One query: the parent document is an `!inner` embed filtered by
 * fund/archive/discard, and re-checked in TS (mismatches count as dropped rows).
 */
export async function listVdrDraftVersions(
  organizationId: string,
  fundId: string,
): Promise<BoundedList<VdrVersionDTO>> {
  const org = uuidSchema.safeParse(organizationId);
  const fund = uuidSchema.safeParse(fundId);
  const verified = org.success && fund.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !fund.success || !verified) return emptyList();

  const { data, error } = await verified.supabase
    .from("vdr_document_versions")
    .select(VDR_DRAFT_VERSION_COLUMNS)
    .eq("organization_id", org.data)
    .in("status", [...VDR_DRAFT_VERSION_STATUSES])
    .eq("vdr_documents.fund_id", fund.data)
    .is("vdr_documents.archived_at", null)
    .is("vdr_documents.discarded_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(VDR_DRAFT_VERSIONS_LIMIT + 1);
  if (error) throw new Error("Unable to load draft versions.");

  const nowMs = Date.now();
  const draftStatuses: readonly string[] = VDR_DRAFT_VERSION_STATUSES;
  return bounded(Array.isArray(data) ? data : [], VDR_DRAFT_VERSIONS_LIMIT, (row) => {
    const parent = vdrDraftParentDocumentSchema.safeParse((row as { vdr_documents?: unknown } | null)?.vdr_documents);
    const version = mapVdrVersionRow(row, nowMs);
    if (!parent.success || !version) return null;
    const p = parent.data;
    const isDraftOfFund =
      p.id === version.documentId &&
      p.fund_id === fund.data &&
      p.archived_at === null &&
      p.discarded_at === null &&
      version.organizationId === org.data &&
      draftStatuses.includes(version.status);
    return isDraftOfFund ? version : null;
  });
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

export const VDR_ACTIVE_LINKS_LIMIT = 500;

/**
 * Every ACTIVE portal link in the organization (at most one per user), oldest grant first,
 * so the UI can exclude members already linked to ANY institution. Internal team only
 * under RLS. When `truncated` is true the exclusion list is incomplete.
 */
export async function listActiveLpPortalLinksForOrg(
  organizationId: string,
): Promise<BoundedList<ActiveLpPortalLinkDTO>> {
  const org = uuidSchema.safeParse(organizationId);
  const verified = org.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !verified) return emptyList();

  const { data, error } = await verified.supabase
    .from("lp_portal_access")
    .select(ACTIVE_LP_PORTAL_LINK_COLUMNS)
    .eq("organization_id", org.data)
    .is("revoked_at", null)
    .order("granted_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(VDR_ACTIVE_LINKS_LIMIT + 1);
  if (error) throw new Error("Unable to load portal access.");
  return bounded(Array.isArray(data) ? data : [], VDR_ACTIVE_LINKS_LIMIT, mapActiveLpPortalLinkRow);
}

export const VDR_ACCESS_ATTEMPTS_DEFAULT_LIMIT = 50;
/** Hard bound on rows fetched per call (each attempt is at most 2 rows). */
export const VDR_ACCESS_LOG_MAX_ROWS = 600;
export const VDR_ACCESS_ATTEMPTS_MAX_LIMIT = VDR_ACCESS_LOG_MAX_ROWS / 3;

export interface VdrAccessAttemptsResult {
  /** Newest first, at most `limit`. */
  attempts: VdrAccessAttemptDTO[];
  /** True when older attempts may exist that are not shown, or an attempt was incomplete. */
  truncated: boolean;
  /** Rows dropped by validation, plus attempts that could not be reported honestly. */
  droppedRowCount: number;
}

/**
 * Access attempts for one document (internal team only; RLS returns nothing to external
 * LPs, outsiders and other tenants). Fetches up to `limit * 3` rows (max 600) newest first
 * and groups them per attempt. Rows only show a link was authorized/signed, never use.
 */
export async function listVdrAccessAttempts(
  organizationId: string,
  documentId: string,
  limit: number = VDR_ACCESS_ATTEMPTS_DEFAULT_LIMIT,
): Promise<VdrAccessAttemptsResult> {
  const empty: VdrAccessAttemptsResult = { attempts: [], truncated: false, droppedRowCount: 0 };
  const org = uuidSchema.safeParse(organizationId);
  const doc = uuidSchema.safeParse(documentId);
  const verified = org.success && doc.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !doc.success || !verified) return empty;

  const safeLimit =
    Number.isInteger(limit) && limit >= 1
      ? Math.min(limit, VDR_ACCESS_ATTEMPTS_MAX_LIMIT)
      : VDR_ACCESS_ATTEMPTS_DEFAULT_LIMIT;
  const fetchRows = Math.min(safeLimit * 3, VDR_ACCESS_LOG_MAX_ROWS);

  const { data, error } = await verified.supabase
    .from("vdr_access_logs")
    .select(VDR_ACCESS_LOG_COLUMNS)
    .eq("organization_id", org.data)
    .eq("document_id", doc.data)
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(fetchRows);
  if (error) throw new Error("Unable to load access history.");

  const rows: unknown[] = Array.isArray(data) ? data : [];
  const grouped = groupVdrAccessAttempts(rows);
  return {
    attempts: grouped.attempts.slice(0, safeLimit),
    truncated:
      rows.length >= fetchRows || grouped.attempts.length > safeLimit || grouped.incompleteAttemptCount > 0,
    droppedRowCount: grouped.malformedRowCount + grouped.incompleteAttemptCount,
  };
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
