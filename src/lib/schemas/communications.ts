import { z } from "zod";

/**
 * Cycle 6 communications and sync-connection contracts. Pure module: it imports ONLY `zod`
 * (no `@/` alias, no `server-only`, no Next), so Deno Edge Functions can import it too.
 * PostgreSQL (RPCs, RLS, triggers) is the authority; these schemas validate boundaries and
 * shape DTOs only. Timestamps are kept as the database strings (explicit timezone,
 * microsecond precision) because they are also keyset cursor values.
 */

// -----------------------------------------------------------------------------
// Constants (must match the migration and the Edge Functions)
// -----------------------------------------------------------------------------
export const SYNC_CONNECTIONS_FUNCTION = "sync-connections";
export const SYNC_INGEST_PATH = "/functions/v1/sync-ingest";
export const SYNC_MAX_ACTIVE_CONNECTIONS = 10;
export const SYNC_LABEL_MAX = 80;
export const SYNC_MAX_KEY_VERSION = 1_000_000;
export const COMMUNICATIONS_PAGE_SIZE = 50;

// -----------------------------------------------------------------------------
// Primitives
// -----------------------------------------------------------------------------
const uuid = z.string().uuid("Must be a valid UUID");

const dbTimestamp = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/i,
    "Timestamp must include an explicit timezone",
  );

export const communicationKindSchema = z.enum(["email", "meeting"]);
export type CommunicationKind = z.infer<typeof communicationKindSchema>;

export const participantRoleSchema = z.enum(["from", "to", "cc", "organizer", "attendee"]);
export type ParticipantRole = z.infer<typeof participantRoleSchema>;

export const participantKindSchema = z.enum(["lp_contact", "ambiguous", "internal", "unknown"]);
export type ParticipantKind = z.infer<typeof participantKindSchema>;

export const syncEventTypeSchema = z.enum(["communication.upsert", "communication.deleted"]);
export type SyncEventType = z.infer<typeof syncEventTypeSchema>;

export const syncEventOutcomeSchema = z.enum([
  "applied",
  "stale_ignored",
  "ignored_after_delete",
  "deleted",
  "tombstoned",
  "already_deleted",
]);
export type SyncEventOutcome = z.infer<typeof syncEventOutcomeSchema>;

export const syncConnectionStatusSchema = z.enum(["active", "disabled"]);
export type SyncConnectionStatus = z.infer<typeof syncConnectionStatusSchema>;

export const rotationGraceSchema = z.enum(["none", "24h"]);
export type RotationGrace = z.infer<typeof rotationGraceSchema>;
export const ROTATION_GRACE_SECONDS: Record<RotationGrace, 0 | 86400> = { none: 0, "24h": 86400 };

const labelSchema = z
  .string({ required_error: "A label is required" })
  .trim()
  .min(1, "A label is required")
  .max(SYNC_LABEL_MAX, "Label must be at most 80 characters")
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value), "Label contains invalid characters");

const keyVersionSchema = z.number().int().min(1).max(SYNC_MAX_KEY_VERSION);
/** A version that can still be rotated (the next one must fit the database bound). */
const expectedKeyVersionSchema = z.number().int().min(1).max(SYNC_MAX_KEY_VERSION - 1);

// -----------------------------------------------------------------------------
// Server Action inputs
// -----------------------------------------------------------------------------
export const createSyncConnectionSchema = z.object({
  organizationId: uuid,
  label: labelSchema,
});
export type CreateSyncConnectionInput = z.input<typeof createSyncConnectionSchema>;

export const rotateSyncConnectionKeySchema = z.object({
  organizationId: uuid,
  connectionId: uuid,
  expectedKeyVersion: expectedKeyVersionSchema,
  /** 24h keeps the old key working; `none` is for a suspected leak. */
  grace: rotationGraceSchema.default("24h"),
});
export type RotateSyncConnectionKeyInput = z.input<typeof rotateSyncConnectionKeySchema>;

export const disableSyncConnectionSchema = z.object({
  organizationId: uuid,
  connectionId: uuid,
});
export type DisableSyncConnectionInput = z.input<typeof disableSyncConnectionSchema>;

// -----------------------------------------------------------------------------
// `sync-connections` Edge Function contract
// -----------------------------------------------------------------------------
export const syncConnectionsRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), organizationId: uuid, label: labelSchema }).strict(),
  z
    .object({
      action: z.literal("rotate"),
      organizationId: uuid,
      connectionId: uuid,
      expectedKeyVersion: expectedKeyVersionSchema,
      grace: rotationGraceSchema,
    })
    .strict(),
]);
export type SyncConnectionsRequest = z.infer<typeof syncConnectionsRequestSchema>;

const signingSecretSchema = z.string().regex(/^cbsk_[A-Za-z0-9_-]{43}$/);

export const createSyncConnectionResponseSchema = z.object({
  connectionId: uuid,
  keyVersion: keyVersionSchema,
  signingSecret: signingSecretSchema,
  ingestPath: z.string().min(1),
});
export type CreateSyncConnectionResponse = z.infer<typeof createSyncConnectionResponseSchema>;

export const rotateSyncConnectionKeyResponseSchema = z.object({
  connectionId: uuid,
  keyVersion: keyVersionSchema,
  signingSecret: signingSecretSchema,
  previousKeyExpiresAt: dbTimestamp.nullable(),
});
export type RotateSyncConnectionKeyResponse = z.infer<typeof rotateSyncConnectionKeyResponseSchema>;

export const syncConnectionsErrorResponseSchema = z.object({
  error: z.object({ code: z.string().regex(/^[A-Z_]{1,64}$/) }),
});

export type SyncErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "SANDBOX_LOCKED"
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "OPERATION_FAILED";

/** `disable_sync_connection` RPC result. */
export const disableSyncConnectionRpcSchema = z.object({
  connection_id: uuid,
  already_disabled: z.boolean(),
});

// -----------------------------------------------------------------------------
// Read DTOs and row mappers (`null` = the row failed validation and is dropped)
// -----------------------------------------------------------------------------
export interface SyncConnectionDTO {
  id: string;
  label: string;
  provider: "synthetic";
  status: SyncConnectionStatus;
  currentKeyVersion: number;
  previousKeyExpiresAt: string | null;
  createdAt: string;
  disabledAt: string | null;
  lastEventReceivedAt: string | null;
}

const syncConnectionRowSchema = z.object({
  id: uuid,
  label: z.string(),
  provider: z.literal("synthetic"),
  status: syncConnectionStatusSchema,
  current_key_version: keyVersionSchema,
  previous_key_expires_at: dbTimestamp.nullable(),
  created_at: dbTimestamp,
  disabled_at: dbTimestamp.nullable(),
  last_event_received_at: dbTimestamp.nullable(),
});

export function mapSyncConnectionRow(row: unknown): SyncConnectionDTO | null {
  const parsed = syncConnectionRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    label: r.label,
    provider: r.provider,
    status: r.status,
    currentKeyVersion: r.current_key_version,
    previousKeyExpiresAt: r.previous_key_expires_at,
    createdAt: r.created_at,
    disabledAt: r.disabled_at,
    lastEventReceivedAt: r.last_event_received_at,
  };
}

export const WEBHOOK_EVENT_COLUMNS = "received_at, event_type, communication_kind, outcome";

export interface WebhookEventDTO {
  receivedAt: string;
  eventType: SyncEventType;
  communicationKind: CommunicationKind;
  outcome: SyncEventOutcome;
}

const webhookEventRowSchema = z.object({
  received_at: dbTimestamp,
  event_type: syncEventTypeSchema,
  communication_kind: communicationKindSchema,
  outcome: syncEventOutcomeSchema,
});

export function mapWebhookEventRow(row: unknown): WebhookEventDTO | null {
  const parsed = webhookEventRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    receivedAt: r.received_at,
    eventType: r.event_type,
    communicationKind: r.communication_kind,
    outcome: r.outcome,
  };
}

export const COMMUNICATION_SUMMARY_COLUMNS =
  "id, kind, subject, snippet, occurred_at, ends_at, participant_count, matched_institution_count, unknown_participant_count";

export interface CommunicationSummaryDTO {
  id: string;
  kind: CommunicationKind;
  subject: string | null;
  snippet: string | null;
  occurredAt: string;
  endsAt: string | null;
  participantCount: number;
  matchedInstitutionCount: number;
  unknownParticipantCount: number;
}

const participantCountSchema = z.number().int().min(0).max(50);

const communicationSummaryRowSchema = z.object({
  id: uuid,
  kind: communicationKindSchema,
  subject: z.string().nullable(),
  snippet: z.string().nullable(),
  occurred_at: dbTimestamp,
  ends_at: dbTimestamp.nullable(),
  participant_count: participantCountSchema,
  matched_institution_count: participantCountSchema,
  unknown_participant_count: participantCountSchema,
});

export function mapCommunicationSummaryRow(row: unknown): CommunicationSummaryDTO | null {
  const parsed = communicationSummaryRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    kind: r.kind,
    subject: r.subject,
    snippet: r.snippet,
    occurredAt: r.occurred_at,
    endsAt: r.ends_at,
    participantCount: r.participant_count,
    matchedInstitutionCount: r.matched_institution_count,
    unknownParticipantCount: r.unknown_participant_count,
  };
}

// --- Keyset cursor (`?before=`) ----------------------------------------------
export const communicationCursorSchema = z.object({ occurredAt: dbTimestamp, id: uuid });
export type CommunicationCursor = z.infer<typeof communicationCursorSchema>;

export function formatCommunicationCursor(cursor: CommunicationCursor): string {
  return `${cursor.occurredAt}_${cursor.id}`;
}

/** `null` for a missing or malformed value (the caller then shows the first page). */
export function parseCommunicationCursor(value: unknown): CommunicationCursor | null {
  if (typeof value !== "string" || value.length > 100) return null;
  const separator = value.lastIndexOf("_");
  if (separator < 0) return null;
  // A query string may turn the "+" of an offset into a space.
  const occurredAt = value.slice(0, separator).replace(/ (\d{2}(:?\d{2})?)$/, "+$1");
  const parsed = communicationCursorSchema.safeParse({ occurredAt, id: value.slice(separator + 1) });
  return parsed.success ? parsed.data : null;
}

// --- Detail -------------------------------------------------------------------
export const COMMUNICATION_PARTICIPANT_COLUMNS =
  "id, position, role, email, display_name, participant_kind, lp_contact_id, lp_institution_id";

export const COMMUNICATION_DETAIL_COLUMNS =
  `id, kind, subject, snippet, body_text, occurred_at, ends_at, participant_count, matched_institution_count, unknown_participant_count, communication_participants!communication_participants_communication_fk(${COMMUNICATION_PARTICIPANT_COLUMNS})`;

export interface CommunicationParticipantDTO {
  id: string;
  position: number;
  role: ParticipantRole;
  email: string;
  displayName: string | null;
  kind: ParticipantKind;
  lpContactId: string | null;
  lpInstitutionId: string | null;
  /** Filled by the reader from a batched lookup; `null` when unmatched or not found. */
  lpInstitutionName: string | null;
}

export interface CommunicationDetailDTO extends CommunicationSummaryDTO {
  /** Plain text only. Never render as HTML. */
  bodyText: string | null;
  /** Ordered by position. */
  participants: CommunicationParticipantDTO[];
  /** Participant rows that failed validation. */
  droppedParticipantCount: number;
}

const participantRowSchema = z.object({
  id: uuid,
  position: z.number().int().min(0).max(49),
  role: participantRoleSchema,
  email: z.string().min(3).max(254),
  display_name: z.string().nullable(),
  participant_kind: participantKindSchema,
  lp_contact_id: uuid.nullable(),
  lp_institution_id: uuid.nullable(),
});

export function mapCommunicationParticipantRow(row: unknown): CommunicationParticipantDTO | null {
  const parsed = participantRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    id: r.id,
    position: r.position,
    role: r.role,
    email: r.email,
    displayName: r.display_name,
    kind: r.participant_kind,
    lpContactId: r.lp_contact_id,
    lpInstitutionId: r.lp_institution_id,
    lpInstitutionName: null,
  };
}

export function mapCommunicationDetailRow(row: unknown): CommunicationDetailDTO | null {
  const summary = mapCommunicationSummaryRow(row);
  const extra = z
    .object({ body_text: z.string().nullable(), communication_participants: z.array(z.unknown()) })
    .safeParse(row);
  if (!summary || !extra.success) return null;

  const participants = extra.data.communication_participants.flatMap((item) => {
    const mapped = mapCommunicationParticipantRow(item);
    return mapped ? [mapped] : [];
  });
  return {
    ...summary,
    bodyText: extra.data.body_text,
    participants: participants.sort((a, b) => a.position - b.position),
    droppedParticipantCount: extra.data.communication_participants.length - participants.length,
  };
}
