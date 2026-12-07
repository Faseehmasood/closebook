"use server";

import type { ActionResult } from "@/lib/schemas/common";
import {
  type CreateFundInput,
  createFundSchema,
  FUND_COLUMNS,
  type FundDTO,
  mapFundRow,
  type UpdateFundInput,
  updateFundSchema,
} from "@/lib/schemas/crm";
import {
  crmFailure,
  crmValidationFailure,
  explainZeroRows,
  mapCrmDatabaseError,
  requireCrmSession,
  revalidateCrm,
} from "@/lib/services/crm-mutations";

export async function createFundAction(
  input: CreateFundInput,
): Promise<ActionResult<{ fund: FundDTO }>> {
  const parsed = createFundSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase
    .from("funds")
    .insert({
      organization_id: parsed.data.organizationId,
      name: parsed.data.name,
      strategy: parsed.data.strategy,
      vintage_year: parsed.data.vintageYear,
      currency: parsed.data.currency,
      target_size_cents: parsed.data.targetSize,
      hard_cap_cents: parsed.data.hardCap,
      status: parsed.data.status,
    })
    .select(FUND_COLUMNS)
    .maybeSingle();

  if (error) return crmFailure(mapCrmDatabaseError(error), { nameField: "name" });

  const fund = data ? mapFundRow(data) : null;
  if (!fund) return crmFailure("OPERATION_FAILED");

  revalidateCrm("funds");
  return { success: true, data: { fund } };
}

/**
 * Replaces every editable field, including `status` (archive / restore is a status change).
 * Restoring an archived fund must resend its other values unchanged.
 */
export async function updateFundAction(
  input: UpdateFundInput,
): Promise<ActionResult<{ fund: FundDTO }>> {
  const parsed = updateFundSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase
    .from("funds")
    .update({
      name: parsed.data.name,
      strategy: parsed.data.strategy,
      vintage_year: parsed.data.vintageYear,
      target_size_cents: parsed.data.targetSize,
      hard_cap_cents: parsed.data.hardCap,
      status: parsed.data.status,
    })
    .eq("organization_id", parsed.data.organizationId)
    .eq("id", parsed.data.fundId)
    .eq("row_version", parsed.data.expectedRowVersion)
    .select(FUND_COLUMNS)
    .maybeSingle();

  if (error) return crmFailure(mapCrmDatabaseError(error), { nameField: "name" });

  if (!data) {
    return explainZeroRows(session.auth, {
      table: "funds",
      organizationId: parsed.data.organizationId,
      id: parsed.data.fundId,
      allowedRoles: ["owner", "admin"],
    });
  }

  const fund = mapFundRow(data);
  if (!fund) return crmFailure("OPERATION_FAILED");

  revalidateCrm("funds");
  return { success: true, data: { fund } };
}
