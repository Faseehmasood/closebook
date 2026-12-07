import "server-only";

import { uuidSchema } from "@/lib/schemas/common";
import {
  CRM_PAGE_SIZE,
  escapeLikePattern,
  LP_CONTACT_COLUMNS,
  LP_CONTACTS_DETAIL_LIMIT,
  LP_INSTITUTION_COLUMNS,
  type LpContactDTO,
  type LpDirectoryQuery,
  type LpInstitutionDetailDTO,
  type LpInstitutionDTO,
  mapLpContactRow,
  mapLpInstitutionRow,
  type Paginated,
} from "@/lib/schemas/crm";
import { fetchPage } from "@/lib/services/crm-pagination";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

export { deriveCrmCapabilities as getCrmCapabilities } from "@/lib/schemas/crm";

/**
 * One page of the LP directory. Search matches institution NAMES only. With a ticket filter, rows
 * with no ticket data are excluded (their currency is NULL). RLS is the authority.
 */
export async function listLpInstitutions(
  organizationId: string,
  query: LpDirectoryQuery,
): Promise<Paginated<LpInstitutionDTO>> {
  const validOrgId = uuidSchema.safeParse(organizationId);
  const verified = validOrgId.success ? await getVerifiedRequestAuth() : null;
  if (!validOrgId.success || !verified) {
    return {
      items: [],
      page: 1,
      pageSize: CRM_PAGE_SIZE,
      totalCount: 0,
      totalPages: 1,
      droppedRowCount: 0,
    };
  }
  const { supabase } = verified;

  const build = (head: boolean) => {
    let builder = supabase
      .from("lp_institutions")
      .select(LP_INSTITUTION_COLUMNS, { count: "exact", head })
      .eq("organization_id", validOrgId.data);

    if (!query.includeArchived) {
      builder = builder.is("archived_at", null);
    }
    if (query.q !== null) {
      builder = builder.ilike("name_key", `%${escapeLikePattern(query.q)}%`);
    }
    if (query.strategies.length > 0) {
      builder = builder.overlaps("mandate_strategies", query.strategies);
    }
    if (query.types.length > 0) {
      builder = builder.in("institution_type", query.types);
    }
    if (query.country !== null) {
      builder = builder.eq("country_code", query.country);
    }
    if (query.ticketCents !== null && query.currency !== null) {
      builder = builder
        .eq("check_size_currency", query.currency)
        .lte("check_size_min_eff", query.ticketCents)
        .gte("check_size_max_eff", query.ticketCents);
    }
    return builder;
  };

  return fetchPage(
    query.page,
    build,
    (builder, from, to) =>
      builder
        .order("name_key", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    mapLpInstitutionRow,
    "Unable to load the LP directory.",
  );
}

/**
 * One institution with up to 200 contacts. Returns `null` when it does not exist or is not visible
 * to the caller. Throws on a query failure or when the institution row fails validation.
 */
export async function getLpInstitutionDetail(
  organizationId: string,
  institutionId: string,
): Promise<LpInstitutionDetailDTO | null> {
  const validOrgId = uuidSchema.safeParse(organizationId);
  const validInstitutionId = uuidSchema.safeParse(institutionId);
  if (!validOrgId.success || !validInstitutionId.success) {
    return null;
  }

  const verified = await getVerifiedRequestAuth();
  if (!verified) {
    return null;
  }

  const { data, error } = await verified.supabase
    .from("lp_institutions")
    .select(
      `${LP_INSTITUTION_COLUMNS}, lp_contacts!lp_contacts_institution_fk(${LP_CONTACT_COLUMNS})`,
    )
    .eq("organization_id", validOrgId.data)
    .eq("id", validInstitutionId.data)
    .order("archived_at", { referencedTable: "lp_contacts", ascending: true, nullsFirst: true })
    .order("is_primary", { referencedTable: "lp_contacts", ascending: false })
    .order("full_name", { referencedTable: "lp_contacts", ascending: true })
    .order("id", { referencedTable: "lp_contacts", ascending: true })
    // One extra row detects truncation without a second query.
    .limit(LP_CONTACTS_DETAIL_LIMIT + 1, { referencedTable: "lp_contacts" })
    .maybeSingle();

  if (error) {
    throw new Error("Unable to load this LP institution.");
  }

  if (!data) {
    return null;
  }
  const institution = mapLpInstitutionRow(data);
  if (!institution) {
    // The row exists: surface the error boundary, not "Not Found". No row data in the message.
    throw new Error("Unable to load this LP institution.");
  }

  const embedded = (data as unknown as { lp_contacts?: unknown }).lp_contacts;
  const rows: unknown[] = Array.isArray(embedded) ? embedded : [];

  const contacts: LpContactDTO[] = [];
  let droppedContactCount = 0;
  for (const row of rows.slice(0, LP_CONTACTS_DETAIL_LIMIT)) {
    const contact = mapLpContactRow(row);
    if (contact) {
      contacts.push(contact);
    } else {
      droppedContactCount += 1;
    }
  }

  return {
    institution,
    contacts,
    contactsTruncated: rows.length > LP_CONTACTS_DETAIL_LIMIT,
    droppedContactCount,
  };
}
