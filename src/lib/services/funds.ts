import "server-only";

import { uuidSchema } from "@/lib/schemas/common";
import {
  CRM_PAGE_SIZE,
  FUND_COLUMNS,
  type FundDTO,
  type FundListQuery,
  mapFundRow,
  type Paginated,
} from "@/lib/schemas/crm";
import { fetchPage } from "@/lib/services/crm-pagination";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

export { deriveCrmCapabilities as getCrmCapabilities } from "@/lib/schemas/crm";

/**
 * One page of an organization's funds (all statuses), ordered by name. RLS is the authority:
 * `external_lp`, suspended and non-member callers receive an empty page.
 * Throws on a query failure so the route error boundary renders instead of a false empty state.
 */
export async function listFunds(
  organizationId: string,
  query: FundListQuery,
): Promise<Paginated<FundDTO>> {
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

  return fetchPage(
    query.page,
    (head) =>
      supabase
        .from("funds")
        .select(FUND_COLUMNS, { count: "exact", head })
        .eq("organization_id", validOrgId.data),
    (builder, from, to) =>
      builder
        .order("name_key", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    mapFundRow,
    "Unable to load funds.",
  );
}
