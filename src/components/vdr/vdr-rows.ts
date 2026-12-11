import type { VdrDocumentDTO, VdrVersionDTO } from "@/lib/schemas/vdr";

/**
 * Pure list shaping for the internal VDR page (no React, no I/O). The database decides what
 * the caller may see; this only splits visible rows into what each section shows.
 */

export interface VdrListDocument extends VdrDocumentDTO {
  currentVersion: VdrVersionDTO | null;
  /** Active LP grants (a lower bound when the list's permission counts were truncated). */
  activePermissionCount: number;
}

export interface VdrDocumentPartition {
  /** Open documents whose current version is available (what LPs could be shared). */
  available: VdrListDocument[];
  archivedCount: number;
}

export function isOpenDocument(doc: Pick<VdrDocumentDTO, "archivedAt" | "discardedAt">): boolean {
  return doc.archivedAt === null && doc.discardedAt === null;
}

export function partitionVdrDocuments(items: readonly VdrListDocument[]): VdrDocumentPartition {
  const available: VdrListDocument[] = [];
  let archivedCount = 0;
  for (const doc of items) {
    if (doc.archivedAt !== null) {
      archivedCount += 1;
      continue;
    }
    if (doc.discardedAt !== null) continue;
    if (doc.currentVersionId !== null && doc.currentVersion?.status === "available") available.push(doc);
  }
  return { available, archivedCount };
}

export interface DraftVersionRow {
  version: VdrVersionDTO;
  /** `null` when the parent document is outside the loaded document list (truncated). */
  document: Pick<VdrDocumentDTO, "id" | "title" | "folderId" | "currentVersionId"> | null;
  /** A pending/failed new version of a document that already has an available version. */
  isReplacement: boolean;
}

/**
 * Unfinished uploads from `listVdrDraftVersions` (one query, newest first). Owners/admins see
 * every draft; anyone else only versions they uploaded themselves.
 */
export function buildDraftVersionRows(
  versions: readonly VdrVersionDTO[],
  documents: readonly Pick<VdrDocumentDTO, "id" | "title" | "folderId" | "currentVersionId">[],
  viewer: { userId: string; canSeeAllDrafts: boolean },
): DraftVersionRow[] {
  const byId = new Map(documents.map((doc) => [doc.id, doc]));
  return versions
    .filter((version) => viewer.canSeeAllDrafts || version.uploadedBy === viewer.userId)
    .map((version) => {
      const document = byId.get(version.documentId) ?? null;
      return {
        version,
        document,
        isReplacement: document !== null ? document.currentVersionId !== null : version.versionNumber > 1,
      };
    });
}

export function memberLabel(member: { displayName: string | null; email: string | null }): string {
  if (member.displayName && member.email) return `${member.displayName} (${member.email})`;
  return member.displayName ?? member.email ?? "Unnamed member";
}

/**
 * Members that may be linked to an institution: active External LP members with no active link
 * to ANY institution in this organization (`activeLinks` is the org-wide active list). If that
 * list was truncated, a member linked elsewhere may still appear; the database then refuses the
 * grant with ALREADY_LINKED.
 */
export function eligiblePortalMembers<
  T extends { id: string; role: string; status: string; displayName: string | null; email: string | null },
>(members: readonly T[], activeLinks: readonly { membershipId: string }[]): T[] {
  const linked = new Set(activeLinks.map((link) => link.membershipId));
  return members.filter(
    (member) => member.role === "external_lp" && member.status === "active" && !linked.has(member.id),
  );
}

/**
 * Why sharing is unavailable, or `null` when it is allowed. Mirrors the database rules
 * (INTERNAL_ONLY, NOT_PUBLISHED, archived) so the button is disabled with a reason up front.
 */
export function shareBlockedReason(input: {
  internalOnly: boolean;
  hasAvailableVersion: boolean;
  isWritable: boolean;
  eligibleCount: number;
}): string | null {
  if (!input.isWritable) return "This document or its fund is archived, so sharing is closed.";
  if (input.internalOnly) {
    return "This document is internal only. Turn off Internal only before sharing it with LPs.";
  }
  if (!input.hasAvailableVersion) {
    return "This document has no available version yet, so it cannot be shared.";
  }
  if (input.eligibleCount === 0) {
    return "Every active LP institution already has access, or there are none yet.";
  }
  return null;
}

export type DraftActionKind = "retry_finalize" | "discard" | "retry_discard" | "none";

export interface DraftActionPlan {
  /** Primary actions offered, in order. */
  actions: DraftActionKind[];
  /** Why nothing (or less) is offered, in plain words; `null` when nothing to explain. */
  note: string | null;
}

/**
 * Which buttons a draft version row offers, mirroring `authorize_vdr_discard` and
 * `finalize_vdr_upload` (the database re-checks every rule):
 * - pending, window open: its uploader may re-run the check or cancel; others must wait;
 * - pending past its window, or failed: discard (owner/admin any, deal lead own);
 * - discarding: a previous cleanup did not finish; retry discard.
 */
export function planDraftActions(
  version: Pick<VdrVersionDTO, "effectiveStatus" | "uploadedBy" | "versionNumber">,
  viewer: { userId: string; canDiscardAnyVersion: boolean; canDiscardOwnVersion: boolean },
): DraftActionPlan {
  const isOwn = version.uploadedBy === viewer.userId;
  const canDiscard = viewer.canDiscardAnyVersion || (viewer.canDiscardOwnVersion && isOwn);
  const canFinalize = viewer.canDiscardAnyVersion || (viewer.canDiscardOwnVersion && isOwn && version.versionNumber === 1);

  switch (version.effectiveStatus) {
    case "pending":
      if (!isOwn) {
        return {
          actions: canFinalize ? ["retry_finalize"] : [],
          note: "Another member's upload is still in progress. It can be discarded after its upload window closes.",
        };
      }
      return {
        actions: [...(canFinalize ? (["retry_finalize"] as const) : []), ...(canDiscard ? (["discard"] as const) : [])],
        note: null,
      };
    case "expired":
    case "failed":
      return canDiscard
        ? { actions: ["discard"], note: null }
        : { actions: [], note: "Only the uploader or an Owner or Admin can discard this draft." };
    case "discarding":
      return canDiscard
        ? {
            actions: ["retry_discard"],
            note: "A previous cleanup did not finish. If a retry is refused, wait two minutes and try again.",
          }
        : { actions: [], note: "A cleanup is in progress." };
    default:
      return { actions: [], note: null };
  }
}
