import type { OrgMemberRole } from "@/lib/schemas/organizations";

/**
 * Pure routing rule for External LP accounts: every internal workspace route sends them to the
 * document portal. Returns the redirect target, or `null` when the role may stay on the route.
 * Pages call `redirect()` with the result AFTER the role is known (server-side only).
 */
export function externalLpRedirectTarget(role: OrgMemberRole, orgSlug: string): string | null {
  return role === "external_lp" ? vdrHref(orgSlug) : null;
}

export function vdrHref(orgSlug: string, fundId?: string): string {
  const base = `/app/${encodeURIComponent(orgSlug)}/vdr`;
  return fundId ? `${base}?${new URLSearchParams({ fund: fundId }).toString()}` : base;
}

export function vdrDocumentHref(orgSlug: string, documentId: string): string {
  return `/app/${encodeURIComponent(orgSlug)}/vdr/documents/${encodeURIComponent(documentId)}`;
}
