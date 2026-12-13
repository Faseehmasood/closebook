import "server-only";

import {
  COMMUNICATION_DETAIL_COLUMNS,
  COMMUNICATION_SUMMARY_COLUMNS,
  COMMUNICATIONS_PAGE_SIZE,
  type CommunicationCursor,
  communicationCursorSchema,
  type CommunicationDetailDTO,
  type CommunicationSummaryDTO,
  mapCommunicationDetailRow,
  mapCommunicationSummaryRow,
} from "@/lib/schemas/communications";
import { uuidSchema } from "@/lib/schemas/common";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

/**
 * Cycle 6 communication readers. Cookie-bound client + RLS only: owner/admin see every live
 * communication; a deal lead sees only matched communications with no unknown participant;
 * external LPs, outsiders and other tenants get nothing.
 */

export interface CommunicationPage {
  items: CommunicationSummaryDTO[];
  /** Pass back as `cursor` for older items; `null` on the last page. */
  nextCursor: CommunicationCursor | null;
  droppedRowCount: number;
}

function emptyPage(): CommunicationPage {
  return { items: [], nextCursor: null, droppedRowCount: 0 };
}

/** Rows are fetched one past the page size to know whether an older page exists. */
function toPage(data: unknown): CommunicationPage {
  const rows: unknown[] = Array.isArray(data) ? data : [];
  const page = rows.slice(0, COMMUNICATIONS_PAGE_SIZE);
  const items = page.flatMap((row) => {
    const mapped = mapCommunicationSummaryRow(row);
    return mapped ? [mapped] : [];
  });

  let nextCursor: CommunicationCursor | null = null;
  if (rows.length > COMMUNICATIONS_PAGE_SIZE) {
    // Taken from the raw row, so a row dropped by validation cannot stall pagination.
    const last = page[page.length - 1] as { id?: unknown; occurred_at?: unknown } | undefined;
    const parsed = communicationCursorSchema.safeParse({ id: last?.id, occurredAt: last?.occurred_at });
    nextCursor = parsed.success ? parsed.data : null;
  }
  return { items, nextCursor, droppedRowCount: page.length - items.length };
}

function validCursor(cursor: CommunicationCursor | null | undefined): CommunicationCursor | null {
  const parsed = communicationCursorSchema.safeParse(cursor);
  return parsed.success ? parsed.data : null;
}

/** One LP institution's timeline, newest first (each communication once). */
export async function listLpCommunications(
  organizationId: string,
  institutionId: string,
  cursor?: CommunicationCursor | null,
): Promise<CommunicationPage> {
  const org = uuidSchema.safeParse(organizationId);
  const institution = uuidSchema.safeParse(institutionId);
  const verified = org.success && institution.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !institution.success || !verified) return emptyPage();

  const before = validCursor(cursor);
  const { data, error } = await verified.supabase.rpc("list_lp_communications", {
    p_org: org.data,
    p_lp_institution: institution.data,
    p_before_occurred_at: before?.occurredAt ?? null,
    p_before_id: before?.id ?? null,
    p_limit: COMMUNICATIONS_PAGE_SIZE + 1,
  });
  if (error) throw new Error("Unable to load communications.");
  return toPage(data);
}

/** Communications that matched no LP institution. RLS leaves this empty for deal leads. */
export async function listUnmatchedCommunications(
  organizationId: string,
  cursor?: CommunicationCursor | null,
): Promise<CommunicationPage> {
  const org = uuidSchema.safeParse(organizationId);
  const verified = org.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !verified) return emptyPage();

  let query = verified.supabase
    .from("communications")
    .select(COMMUNICATION_SUMMARY_COLUMNS)
    .eq("organization_id", org.data)
    .eq("match_state", "unmatched")
    .is("deleted_at", null);

  // Both values are schema-validated (UUID / timestamp) before they enter the filter string.
  const before = validCursor(cursor);
  if (before) {
    query = query.or(
      `occurred_at.lt."${before.occurredAt}",and(occurred_at.eq."${before.occurredAt}",id.lt.${before.id})`,
    );
  }

  const { data, error } = await query
    .order("occurred_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(COMMUNICATIONS_PAGE_SIZE + 1);
  if (error) throw new Error("Unable to load communications.");
  return toPage(data);
}

/** `null` for invalid ids, deleted communications and anything RLS hides. */
export async function getCommunicationDetail(
  organizationId: string,
  communicationId: string,
): Promise<CommunicationDetailDTO | null> {
  const org = uuidSchema.safeParse(organizationId);
  const id = uuidSchema.safeParse(communicationId);
  const verified = org.success && id.success ? await getVerifiedRequestAuth() : null;
  if (!org.success || !id.success || !verified) return null;
  const { supabase } = verified;

  const { data, error } = await supabase
    .from("communications")
    .select(COMMUNICATION_DETAIL_COLUMNS)
    .eq("organization_id", org.data)
    .eq("id", id.data)
    .is("deleted_at", null)
    .order("position", { referencedTable: "communication_participants", ascending: true })
    .maybeSingle();
  if (error) throw new Error("Unable to load this communication.");
  if (!data) return null;
  const detail = mapCommunicationDetailRow(data);
  if (!detail) throw new Error("Unable to load this communication.");

  const institutionIds = [
    ...new Set(detail.participants.flatMap((p) => (p.lpInstitutionId ? [p.lpInstitutionId] : []))),
  ];
  if (institutionIds.length === 0) return detail;

  const institutions = await supabase
    .from("lp_institutions")
    .select("id, name")
    .eq("organization_id", org.data)
    .in("id", institutionIds)
    .limit(institutionIds.length);
  if (institutions.error) throw new Error("Unable to load this communication.");

  const names = new Map<string, string>();
  for (const row of (institutions.data as unknown[] | null) ?? []) {
    const { id: rowId, name } = row as { id?: unknown; name?: unknown };
    if (typeof rowId === "string" && typeof name === "string") names.set(rowId, name);
  }
  return {
    ...detail,
    participants: detail.participants.map((p) => ({
      ...p,
      lpInstitutionName: p.lpInstitutionId ? (names.get(p.lpInstitutionId) ?? null) : null,
    })),
  };
}
