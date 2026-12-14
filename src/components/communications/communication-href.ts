import {
  type CommunicationCursor,
  formatCommunicationCursor,
} from "@/lib/schemas/communications";
import type { RawSearchParams } from "@/lib/schemas/crm";

export const RECEIVED_MATCHING_COPY =
  "Matched when received, using the contacts on file at that time. Newly synced items appear when you reload the page.";

export function communicationHref(orgSlug: string, communicationId: string): string {
  return `/app/${encodeURIComponent(orgSlug)}/communications/${encodeURIComponent(communicationId)}`;
}

export function unmatchedHref(orgSlug: string): string {
  return `/app/${encodeURIComponent(orgSlug)}/communications/unmatched`;
}

/** Sets (or, with `null`, removes) one cursor parameter and keeps every other parameter. */
export function cursorPageHref(
  path: string,
  current: RawSearchParams,
  key: string,
  cursor: CommunicationCursor | null,
): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(current)) {
    if (name === key || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) params.append(name, item);
  }
  if (cursor) params.set(key, formatCommunicationCursor(cursor));
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

export function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
