"use server";

import type { ActionResult } from "@/lib/schemas/common";
import {
  type CreateLpContactInput,
  createLpContactSchema,
  type CreateLpInstitutionInput,
  createLpInstitutionSchema,
  type DeleteLpContactInput,
  deleteLpContactSchema,
  LP_CONTACT_COLUMNS,
  LP_INSTITUTION_COLUMNS,
  type LpContactDTO,
  type LpInstitutionDTO,
  mapLpContactRow,
  mapLpInstitutionRow,
  type SetLpContactArchivedInput,
  setLpContactArchivedSchema,
  type SetLpInstitutionArchivedInput,
  setLpInstitutionArchivedSchema,
  type UpdateLpContactInput,
  updateLpContactSchema,
  type UpdateLpInstitutionInput,
  updateLpInstitutionSchema,
} from "@/lib/schemas/crm";
import {
  crmFailure,
  crmValidationFailure,
  explainZeroRows,
  mapCrmDatabaseError,
  requireCrmSession,
  revalidateCrm,
} from "@/lib/services/crm-mutations";

// No institution delete action exists by design: institutions are archived, never deleted.

export async function createLpInstitutionAction(
  input: CreateLpInstitutionInput,
): Promise<ActionResult<{ institution: LpInstitutionDTO }>> {
  const parsed = createLpInstitutionSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase
    .from("lp_institutions")
    .insert({
      organization_id: parsed.data.organizationId,
      name: parsed.data.name,
      institution_type: parsed.data.institutionType,
      country_code: parsed.data.countryCode,
      mandate_strategies: parsed.data.mandateStrategies,
      check_size_currency: parsed.data.checkSizeCurrency,
      check_size_min_cents: parsed.data.checkSizeMin,
      check_size_max_cents: parsed.data.checkSizeMax,
    })
    .select(LP_INSTITUTION_COLUMNS)
    .maybeSingle();

  if (error) return crmFailure(mapCrmDatabaseError(error), { nameField: "name" });

  const institution = data ? mapLpInstitutionRow(data) : null;
  if (!institution) return crmFailure("OPERATION_FAILED");

  revalidateCrm("lps");
  return { success: true, data: { institution } };
}

export async function updateLpInstitutionAction(
  input: UpdateLpInstitutionInput,
): Promise<ActionResult<{ institution: LpInstitutionDTO }>> {
  const parsed = updateLpInstitutionSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase
    .from("lp_institutions")
    .update({
      name: parsed.data.name,
      institution_type: parsed.data.institutionType,
      country_code: parsed.data.countryCode,
      mandate_strategies: parsed.data.mandateStrategies,
      check_size_currency: parsed.data.checkSizeCurrency,
      check_size_min_cents: parsed.data.checkSizeMin,
      check_size_max_cents: parsed.data.checkSizeMax,
    })
    .eq("organization_id", parsed.data.organizationId)
    .eq("id", parsed.data.institutionId)
    .eq("row_version", parsed.data.expectedRowVersion)
    .select(LP_INSTITUTION_COLUMNS)
    .maybeSingle();

  if (error) return crmFailure(mapCrmDatabaseError(error), { nameField: "name" });

  if (!data) {
    return explainZeroRows(session.auth, {
      table: "lp_institutions",
      organizationId: parsed.data.organizationId,
      id: parsed.data.institutionId,
      allowedRoles: ["owner", "admin", "deal_lead"],
    });
  }

  const institution = mapLpInstitutionRow(data);
  if (!institution) return crmFailure("OPERATION_FAILED");

  revalidateCrm("lps");
  return { success: true, data: { institution } };
}

export async function setLpInstitutionArchivedAction(
  input: SetLpInstitutionArchivedInput,
): Promise<ActionResult<{ institution: LpInstitutionDTO }>> {
  const parsed = setLpInstitutionArchivedSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  // The database replaces any supplied timestamp with its own `now()`.
  const patch: { archived_at: string | null; name?: string } = {
    archived_at: parsed.data.archived ? new Date().toISOString() : null,
  };
  if (!parsed.data.archived && parsed.data.newName !== undefined) {
    patch.name = parsed.data.newName;
  }

  const { data, error } = await session.auth.supabase
    .from("lp_institutions")
    .update(patch)
    .eq("organization_id", parsed.data.organizationId)
    .eq("id", parsed.data.institutionId)
    .eq("row_version", parsed.data.expectedRowVersion)
    .select(LP_INSTITUTION_COLUMNS)
    .maybeSingle();

  if (error) return crmFailure(mapCrmDatabaseError(error), { nameField: "newName" });

  if (!data) {
    return explainZeroRows(session.auth, {
      table: "lp_institutions",
      organizationId: parsed.data.organizationId,
      id: parsed.data.institutionId,
      allowedRoles: ["owner", "admin"],
    });
  }

  const institution = mapLpInstitutionRow(data);
  if (!institution) return crmFailure("OPERATION_FAILED");

  revalidateCrm("lps");
  return { success: true, data: { institution } };
}

export async function createLpContactAction(
  input: CreateLpContactInput,
): Promise<ActionResult<{ contact: LpContactDTO }>> {
  const parsed = createLpContactSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase
    .from("lp_contacts")
    .insert({
      organization_id: parsed.data.organizationId,
      lp_institution_id: parsed.data.institutionId,
      full_name: parsed.data.fullName,
      title: parsed.data.title,
      email: parsed.data.email,
      phone: parsed.data.phone,
      is_primary: parsed.data.isPrimary,
    })
    .select(LP_CONTACT_COLUMNS)
    .maybeSingle();

  if (error) return crmFailure(mapCrmDatabaseError(error), { emailField: "email" });

  const contact = data ? mapLpContactRow(data) : null;
  if (!contact) return crmFailure("OPERATION_FAILED");

  revalidateCrm("lps");
  return { success: true, data: { contact } };
}

export async function updateLpContactAction(
  input: UpdateLpContactInput,
): Promise<ActionResult<{ contact: LpContactDTO }>> {
  const parsed = updateLpContactSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase
    .from("lp_contacts")
    .update({
      full_name: parsed.data.fullName,
      title: parsed.data.title,
      email: parsed.data.email,
      phone: parsed.data.phone,
      is_primary: parsed.data.isPrimary,
    })
    .eq("organization_id", parsed.data.organizationId)
    .eq("id", parsed.data.contactId)
    .eq("row_version", parsed.data.expectedRowVersion)
    .select(LP_CONTACT_COLUMNS)
    .maybeSingle();

  if (error) return crmFailure(mapCrmDatabaseError(error), { emailField: "email" });

  if (!data) {
    return explainZeroRows(session.auth, {
      table: "lp_contacts",
      organizationId: parsed.data.organizationId,
      id: parsed.data.contactId,
      allowedRoles: ["owner", "admin", "deal_lead"],
    });
  }

  const contact = mapLpContactRow(data);
  if (!contact) return crmFailure("OPERATION_FAILED");

  revalidateCrm("lps");
  return { success: true, data: { contact } };
}

export async function setLpContactArchivedAction(
  input: SetLpContactArchivedInput,
): Promise<ActionResult<{ contact: LpContactDTO }>> {
  const parsed = setLpContactArchivedSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const patch: { archived_at: string | null; email?: string } = {
    archived_at: parsed.data.archived ? new Date().toISOString() : null,
  };
  if (!parsed.data.archived && parsed.data.newEmail !== undefined) {
    patch.email = parsed.data.newEmail;
  }

  const { data, error } = await session.auth.supabase
    .from("lp_contacts")
    .update(patch)
    .eq("organization_id", parsed.data.organizationId)
    .eq("id", parsed.data.contactId)
    .eq("row_version", parsed.data.expectedRowVersion)
    .select(LP_CONTACT_COLUMNS)
    .maybeSingle();

  if (error) return crmFailure(mapCrmDatabaseError(error), { emailField: "newEmail" });

  if (!data) {
    return explainZeroRows(session.auth, {
      table: "lp_contacts",
      organizationId: parsed.data.organizationId,
      id: parsed.data.contactId,
      allowedRoles: ["owner", "admin"],
    });
  }

  const contact = mapLpContactRow(data);
  if (!contact) return crmFailure("OPERATION_FAILED");

  revalidateCrm("lps");
  return { success: true, data: { contact } };
}

export async function deleteLpContactAction(
  input: DeleteLpContactInput,
): Promise<ActionResult<{ deletedContactId: string }>> {
  const parsed = deleteLpContactSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);

  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase
    .from("lp_contacts")
    .delete()
    .eq("organization_id", parsed.data.organizationId)
    .eq("id", parsed.data.contactId)
    .select("id")
    .maybeSingle();

  if (error) return crmFailure(mapCrmDatabaseError(error));

  if (!data) {
    return explainZeroRows(session.auth, {
      table: "lp_contacts",
      organizationId: parsed.data.organizationId,
      id: parsed.data.contactId,
      allowedRoles: ["owner", "admin"],
    });
  }

  revalidateCrm("lps");
  return { success: true, data: { deletedContactId: parsed.data.contactId } };
}
