import { z } from "zod";
import type { AuditLogDTO } from "@/lib/schemas/organizations";

/**
 * Pure audit display model (no React, no server-only; safe for Server and Client Components).
 *
 * PII / amount policy (decided, do not loosen without a blueprint):
 * - Cycle 3 CRM audit rows keep storing `name`, `target_size_cents`, `hard_cap_cents` and
 *   `previous_*` values in `metadata` (immutable ledger, not changed here), but the UI NEVER
 *   surfaces them. The UI shows only the human labels of the changed COLUMN NAMES plus a few
 *   scalar non-sensitive context chips (status, currency, stage names, shortened ids).
 * - Values of email / phone / names / titles / reasons / notes and every `*_cents` amount are
 *   never rendered, whatever `changed_fields` claims.
 */

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "organization.created": "Workspace Provisioned",
  "organization.updated": "Workspace Settings Updated",
  "member.invited": "Member Invitation Recorded",
  "member.invitation_superseded": "Invitation Replaced",
  "member.accepted": "Invitation Consent Accepted",
  "member.role_updated": "Member Role Updated",
  "member.status_updated": "Member Status Updated",
  "member.removed": "Member Access Revoked",
  "member.invitation_revoked": "Invitation Revoked",
  "fund.created": "Fund Created",
  "fund.updated": "Fund Updated",
  "fund.status_changed": "Fund Status Changed",
  "lp_institution.created": "LP Institution Added",
  "lp_institution.updated": "LP Institution Updated",
  "lp_institution.archived": "LP Institution Archived",
  "lp_institution.unarchived": "LP Institution Restored",
  "lp_contact.created": "LP Contact Added",
  "lp_contact.updated": "LP Contact Updated",
  "lp_contact.archived": "LP Contact Archived",
  "lp_contact.unarchived": "LP Contact Restored",
  "lp_contact.deleted": "LP Contact Deleted",
  "sandbox.seeded": "Synthetic Sandbox Seeded",
  // Cycle 4: written by private.trg_deal_stage_events_audit.
  "deal.created": "Pipeline Deal Created",
  "deal.stage_changed": "Deal Stage Changed",
  "deal.amount_changed": "Deal Amount Changed",
  "deal.close_recorded": "Close Recorded",
  "deal.commitment_voided": "Commitment Voided",
  "deal.released": "Open Amount Released",
  // Cycle 6: written by private.trg_sync_connections_audit.
  "sync_connection.created": "Sync Connection Created",
  "sync_connection.key_rotated": "Sync Signing Key Rotated",
  "sync_connection.disabled": "Sync Connection Disabled",
  // Cycle 7: written by the AI suggestion RPCs and the source-change trigger.
  "ai_suggestion.requested": "AI Extraction Requested",
  "ai_suggestion.approved": "AI Suggestion Approved",
  "ai_suggestion.edited_and_approved": "AI Suggestion Edited and Approved",
  "ai_suggestion.dismissed": "AI Suggestion Dismissed",
  "ai_suggestion.superseded": "AI Suggestion Superseded",
};

export function formatAuditActionLabel(action: string): string {
  return Object.prototype.hasOwnProperty.call(AUDIT_ACTION_LABELS, action)
    ? (AUDIT_ACTION_LABELS[action] as string)
    : action;
}

/** Column names that can appear in `changed_fields` (funds, lp_institutions, lp_contacts, deals). */
export const CHANGED_FIELD_LABELS: Record<string, string> = {
  // shared
  name: "Name",
  status: "Status",
  currency: "Currency",
  archived_at: "Archive state",
  created_at: "Created at",
  organization_id: "Workspace",
  // funds
  strategy: "Strategy",
  vintage_year: "Vintage year",
  target_size_cents: "Target size",
  hard_cap_cents: "Hard cap",
  // lp_institutions
  institution_type: "Institution type",
  country_code: "Country",
  mandate_strategies: "Mandate strategies",
  check_size_currency: "Ticket currency",
  check_size_min_cents: "Ticket minimum",
  check_size_max_cents: "Ticket maximum",
  // lp_contacts
  full_name: "Name",
  title: "Title",
  email: "Email",
  phone: "Phone",
  is_primary: "Primary contact",
  lp_institution_id: "LP institution",
  // deals
  stage: "Stage",
  open_amount_cents: "Open amount",
  fund_id: "Fund",
};

const MAX_CHANGED_FIELDS_SHOWN = 8;
const MAX_CHIPS = 3;
const MAX_CHIP_VALUE_LENGTH = 40;

const changedFieldsSchema = z
  .array(z.string().regex(/^[a-z][a-z0-9_]*$/))
  .max(40);

/** `some_unknown_col_id` -> `Some unknown col id`. Operates on validated snake_case names only. */
function humanizeSnakeCase(value: string): string {
  const spaced = value.replace(/_/g, " ").trim();
  return spaced.length === 0 ? value : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function shortenId(value: string): string {
  return `${value.slice(0, 8)}…`;
}

const SENSITIVE_KEY_PATTERN =
  /(email|phone|name|title|reason|note|address|comment|body|subject|token|secret)/i;

function isChipKeyAllowed(key: string): boolean {
  return (
    /^[a-z][a-z0-9_]*$/.test(key) &&
    key !== "changed_fields" &&
    key !== "event_id" &&
    !key.startsWith("previous_") &&
    !key.endsWith("_cents") &&
    !SENSITIVE_KEY_PATTERN.test(key)
  );
}

function toChipValue(key: string, raw: string | number | boolean): string | null {
  if (typeof raw === "string") {
    if (raw.length === 0 || raw.includes("@")) return null;
    if (UUID_PATTERN.test(raw)) return shortenId(raw);
    if (key.endsWith("_id")) return raw.length > 12 ? shortenId(raw) : raw;
    if (raw.length > MAX_CHIP_VALUE_LENGTH) return null;
    return /^[a-z][a-z0-9_]*$/.test(raw) ? humanizeSnakeCase(raw) : raw;
  }
  return String(raw);
}

/**
 * Sync connection rows sit next to key material, so their chips are an allowlist: anything
 * other than the two scalars the trigger writes (label, ciphertext, IV, ids) is never shown.
 */
function toSyncConnectionChips(metadata: Record<string, unknown>): { key: string; value: string }[] {
  const chips: { key: string; value: string }[] = [];
  const version = z.number().int().positive().safeParse(metadata["key_version"]);
  if (version.success) chips.push({ key: "Key version", value: String(version.data) });
  const grace = z.number().int().nonnegative().safeParse(metadata["grace_seconds"]);
  if (grace.success) {
    const value =
      grace.data === 0 ? "None" : grace.data % 3600 === 0 ? `${grace.data / 3600} hours` : `${grace.data} seconds`;
    chips.push({ key: "Old key grace", value });
  }
  return chips;
}

/**
 * AI suggestion rows sit next to communication text and amounts, so their chips are an
 * allowlist too: the model name and the shortened deal id, nothing else.
 */
function toAiSuggestionChips(metadata: Record<string, unknown>): { key: string; value: string }[] {
  const chips: { key: string; value: string }[] = [];
  const model = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/).safeParse(metadata["model"]);
  if (model.success) chips.push({ key: "Model", value: model.data });
  const dealId = z.string().regex(UUID_PATTERN).safeParse(metadata["deal_id"]);
  if (dealId.success) chips.push({ key: "Deal", value: shortenId(dealId.data) });
  return chips;
}

export interface AuditEntrySummary {
  label: string;
  /** Human column labels, deduped, stable order; may end with `+N more`. */
  changedFields: string[];
  /** At most 3 scalar, non-sensitive chips. `key` is already a human label. */
  contextChips: { key: string; value: string }[];
}

export function summarizeAuditEntry(log: AuditLogDTO): AuditEntrySummary {
  const metadata: Record<string, unknown> =
    typeof log.metadata === "object" && log.metadata !== null ? log.metadata : {};

  const parsedFields = changedFieldsSchema.safeParse(metadata["changed_fields"]);
  const labels: string[] = [];
  if (parsedFields.success) {
    const seen = new Set<string>();
    for (const column of parsedFields.data) {
      const label = Object.prototype.hasOwnProperty.call(CHANGED_FIELD_LABELS, column)
        ? (CHANGED_FIELD_LABELS[column] as string)
        : humanizeSnakeCase(column);
      if (!seen.has(label)) {
        seen.add(label);
        labels.push(label);
      }
    }
  }
  const changedFields =
    labels.length > MAX_CHANGED_FIELDS_SHOWN
      ? [
          ...labels.slice(0, MAX_CHANGED_FIELDS_SHOWN),
          `+${labels.length - MAX_CHANGED_FIELDS_SHOWN} more`,
        ]
      : labels;

  if (log.action.startsWith("sync_connection.")) {
    return {
      label: formatAuditActionLabel(log.action),
      changedFields,
      contextChips: toSyncConnectionChips(metadata),
    };
  }

  if (log.action.startsWith("ai_suggestion.")) {
    return {
      label: formatAuditActionLabel(log.action),
      changedFields: [],
      contextChips: toAiSuggestionChips(metadata),
    };
  }

  const contextChips: { key: string; value: string }[] = [];
  for (const [key, raw] of Object.entries(metadata)) {
    if (contextChips.length >= MAX_CHIPS) break;
    if (!isChipKeyAllowed(key)) continue;
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") continue;
    if (typeof raw === "number" && !Number.isFinite(raw)) continue;
    // The entity id is already shown in the Entity column.
    if (log.entityId !== null && raw === log.entityId) continue;
    const value = toChipValue(key, raw);
    if (value === null) continue;
    contextChips.push({ key: humanizeSnakeCase(key), value });
  }

  return { label: formatAuditActionLabel(log.action), changedFields, contextChips };
}
