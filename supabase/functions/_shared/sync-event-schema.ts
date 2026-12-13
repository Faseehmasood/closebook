/**
 * Cycle 6 wire contract for `sync-ingest`, plus the bounded body reader both sync functions
 * use. Imports only `zod` (no `src/**`: Edge deploy bundling of it is unverified); the enums
 * are asserted against `src/lib/schemas/communications.ts` in tests/integrations.
 *
 * The event schema mirrors `private.sync_validate_event` and is never looser. It does not
 * transform: the database receives the provider's parsed JSON and normalises it itself.
 */
import { z } from "zod";

export const SYNC_MAX_REQUEST_BYTES = 131_072;
export const SYNC_MAX_BODY_TEXT_BYTES = 65_536;
export const BODY_TEXT_TOO_LARGE = "BODY_TEXT_TOO_LARGE";

export const SYNC_KINDS = ["email", "meeting"] as const;
export const SYNC_ROLES = ["from", "to", "cc", "organizer", "attendee"] as const;
export const SYNC_EVENT_TYPES = ["communication.upsert", "communication.deleted"] as const;
export const SYNC_OUTCOMES = [
  "applied",
  "stale_ignored",
  "ignored_after_delete",
  "deleted",
  "tombstoned",
  "already_deleted",
] as const;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PROVIDER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;
const TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|([+-])(\d{2})(?::?(\d{2}))?)$/i;

/** `[epoch seconds, microseconds]`, or `null` without an explicit timezone or a real calendar date. */
export function parseSyncTimestamp(value: string): readonly [number, number] | null {
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match) return null;
  const [, y, mo, d, h, mi, s, fraction, sign, offsetHours, offsetMinutes] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s ?? 0);
  const offsetH = Number(offsetHours ?? 0);
  const offsetM = Number(offsetMinutes ?? 0);
  if (year < 1 || hour > 23 || minute > 59 || second > 59 || offsetH > 15 || offsetM > 59) return null;

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;

  const offset = (sign === "-" ? -1 : 1) * (offsetH * 3600 + offsetM * 60);
  return [date.getTime() / 1000 - offset, Math.round(Number(`0.${fraction ?? "0"}`) * 1_000_000)];
}

/** PostgreSQL `char_length` counts code points, not UTF-16 units. */
const codePoints = (value: string): number => [...value].length;
/** PostgreSQL `lower(btrim(x))`: `btrim` removes spaces only. */
const normalizeEmail = (value: string): string => value.replace(/^ +| +$/g, "").toLowerCase();

const providerId = z.string().regex(PROVIDER_ID_PATTERN);
const timestamp = z.string().refine((value) => parseSyncTimestamp(value) !== null);
/** jsonb cannot hold NUL or unpaired surrogates. */
const storableText = z.string().refine((value) => value.isWellFormed() && !value.includes("\u0000"));
const shortText = (max: number) =>
  storableText.refine((value) => codePoints(value) <= max && !CONTROL_CHARS.test(value));

const participantSchema = z
  .object({
    email: storableText.refine((value) => {
      const email = normalizeEmail(value);
      return (
        codePoints(email) >= 3 && codePoints(email) <= 254 && EMAIL_PATTERN.test(email) && !CONTROL_CHARS.test(email)
      );
    }),
    name: shortText(200).optional(),
    role: z.enum(SYNC_ROLES),
  })
  .strict();

const upsertCommunicationSchema = z
  .object({
    kind: z.enum(SYNC_KINDS),
    id: providerId,
    updated_at: timestamp,
    subject: shortText(500).optional(),
    body_text: storableText
      .refine((value) => new TextEncoder().encode(value).length <= SYNC_MAX_BODY_TEXT_BYTES, BODY_TEXT_TOO_LARGE)
      .optional(),
    occurred_at: timestamp,
    ends_at: timestamp.optional(),
    participants: z.array(participantSchema).min(1).max(50),
  })
  .strict()
  .superRefine((communication, ctx) => {
    const fail = (path: string): void => {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message: "Invalid combination" });
    };

    if (communication.ends_at !== undefined) {
      const start = parseSyncTimestamp(communication.occurred_at);
      const end = parseSyncTimestamp(communication.ends_at);
      if (communication.kind !== "meeting" || !start || !end || end[0] < start[0]) fail("ends_at");
      else if (end[0] === start[0] && end[1] < start[1]) fail("ends_at");
    }

    const allowed: readonly string[] =
      communication.kind === "email" ? ["from", "to", "cc"] : ["organizer", "attendee"];
    const seen = new Set<string>();
    const counts = new Map<string, number>();
    for (const participant of communication.participants) {
      const key = `${participant.role} ${normalizeEmail(participant.email)}`;
      if (!allowed.includes(participant.role) || seen.has(key)) fail("participants");
      seen.add(key);
      counts.set(participant.role, (counts.get(participant.role) ?? 0) + 1);
    }
    if (communication.kind === "email" && (counts.get("from") !== 1 || !counts.get("to"))) fail("participants");
    if (communication.kind === "meeting" && counts.get("organizer") !== 1) fail("participants");
  });

/** Unknown keys (including any `organization_id`) are rejected, never ignored. */
export const syncEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      schema_version: z.literal(1),
      event_id: providerId,
      type: z.literal("communication.upsert"),
      communication: upsertCommunicationSchema,
    })
    .strict(),
  z
    .object({
      schema_version: z.literal(1),
      event_id: providerId,
      type: z.literal("communication.deleted"),
      communication: z.object({ kind: z.enum(SYNC_KINDS), id: providerId, updated_at: timestamp }).strict(),
    })
    .strict(),
]);
export type SyncEventPayload = z.infer<typeof syncEventSchema>;

// -----------------------------------------------------------------------------
// Bounded body reader
// -----------------------------------------------------------------------------
export type BoundedBody =
  | { ok: true; bytes: Uint8Array<ArrayBuffer> }
  | { ok: false; reason: "too_large" | "read_failed"; bytesSeen: number };

/**
 * Enforces `maxBytes` before anything is parsed. A declared oversize length is rejected
 * unread; otherwise the stream is counted chunk by chunk (no or false Content-Length) and
 * cancelled as soon as it passes the limit.
 */
export async function readBoundedBody(req: Request, maxBytes: number): Promise<BoundedBody> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) return { ok: false, reason: "too_large", bytesSeen: 0 };
  if (req.body === null) return { ok: true, bytes: new Uint8Array(0) };

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        // Not awaited: a slow or failing source must not delay the 413.
        void reader.cancel().catch(() => undefined);
        return { ok: false, reason: "too_large", bytesSeen: total };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "read_failed", bytesSeen: total };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}
