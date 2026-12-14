import { COBALT_ORG, type PGliteSupabaseHarness, SEED_USERS } from "./pglite-supabase-harness";
import { insertLp, type PipelineWorld, seedPipelineWorld, USERS } from "./pipeline-fixtures";

/**
 * Cycle 6 sync fixtures. Tenant A = Cobalt Ridge Partners (priya owner, marcus admin,
 * henrik deal_lead, claire external_lp). Tenant B = a second non-sandbox workspace,
 * "Alderbrook Capital Partners", owned by nadia. Every entity and address is fictitious.
 */

export const ORG_A = COBALT_ORG.id;
export const ORG_B = "22222222-2222-4222-8222-222222222299";

export const EMAIL = {
  /** Contact at Beacon Endowment. */
  dana: "dana.whitfield@beaconendowment.example",
  /** Second contact at Beacon Endowment. */
  noah: "noah.ferris@beaconendowment.example",
  /** Contact at Solstice Municipal Pension. */
  rafael: "rafael.ortiz@solsticepension.example",
  /** The same address registered at two institutions. */
  shared: "shared.consultant@advisory.example",
  /** Archived contact. */
  former: "former.analyst@beaconendowment.example",
  /** Active contact under an archived institution. */
  dormant: "trustee@dormantheritage.example",
  /** Contact of tenant B only. */
  other: "iris.vale@marlowfoundation.example",
  /** Active deal_lead member of tenant A. */
  internal: SEED_USERS.henrik.email,
  /** external_lp member of tenant A: not "internal". */
  lpMember: SEED_USERS.claire.email,
  unknown: "assistant@harborview-advisors.example",
} as const;

export const CIPHERTEXT = `${"A".repeat(86)}==`;
export const CIPHERTEXT_2 = `${"C".repeat(86)}==`;
export const IV = "B".repeat(16);
export const KEK_CHECK = "0123456789abcdef".repeat(2);
export const KEK_CHECK_2 = "fedcba9876543210".repeat(2);
export const IV_2 = "D".repeat(16);

export interface SyncWorld extends PipelineWorld {
  solstice: string;
  danaContact: string;
  orgBInstitution: string;
}

export async function insertContact(
  h: PGliteSupabaseHarness,
  institution: string,
  email: string,
  options: { org?: string; archived?: boolean; name?: string } = {},
): Promise<string> {
  const r = await h.queryAsAdmin<{ id: string }>(
    `INSERT INTO public.lp_contacts (organization_id, lp_institution_id, full_name, email)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [options.org ?? ORG_A, institution, options.name ?? "Fictitious Contact", email],
  );
  const id = r.rows[0]!.id;
  if (options.archived) {
    await h.queryAsAdmin("UPDATE public.lp_contacts SET archived_at = now() WHERE id = $1", [id]);
  }
  return id;
}

export async function seedSyncWorld(h: PGliteSupabaseHarness): Promise<SyncWorld> {
  const world = await seedPipelineWorld(h);
  const solstice = await insertLp(h, { name: "Solstice Municipal Pension" });
  const danaContact = await insertContact(h, world.lp.beacon, EMAIL.dana);
  await insertContact(h, world.lp.beacon, EMAIL.noah);
  await insertContact(h, solstice, EMAIL.rafael);
  await insertContact(h, world.lp.harbor, EMAIL.shared);
  await insertContact(h, world.lp.quarry, EMAIL.shared);
  await insertContact(h, world.lp.beacon, EMAIL.former, { archived: true });
  // Contact first, then archive the institution (contacts cannot be added to an archived one).
  const dormant = await insertLp(h, { name: "Dormant Municipal Trust" });
  await insertContact(h, dormant, EMAIL.dormant);
  await h.queryAsAdmin("UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [dormant]);

  await h.queryAsAdmin(
    `INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by)
     VALUES ($1, 'Alderbrook Capital Partners', 'alderbrook-capital-partners', 'USD', false, $2)`,
    [ORG_B, SEED_USERS.nadia.id],
  );
  await h.queryAsAdmin(
    `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, display_name, invited_by)
     VALUES ($1, $2, $3, 'owner', 'active', 'Nadia Okafor', $2)`,
    [ORG_B, SEED_USERS.nadia.id, SEED_USERS.nadia.email],
  );
  const orgBInstitution = await insertLp(h, { org: ORG_B, name: "Marlow Foundation" });
  await insertContact(h, orgBInstitution, EMAIL.other, { org: ORG_B });

  return { ...world, solstice, danaContact, orgBInstitution };
}

let labelCounter = 0;

/** Creates a connection through the real RPC as `user`. Returns its id. */
export async function createConnection(
  h: PGliteSupabaseHarness,
  options: { user?: string; org?: string; id?: string; label?: string } = {},
): Promise<string> {
  labelCounter += 1;
  const id = options.id ?? crypto.randomUUID();
  await h.queryAsUser(
    options.user ?? USERS.owner,
    "SELECT public.create_sync_connection($1::uuid, $2::uuid, $3::text, 1::smallint, $4::text, $5::text, $6::text)",
    [options.org ?? ORG_A, id, options.label ?? `Synthetic feed ${labelCounter}`, KEK_CHECK, CIPHERTEXT, IV],
  );
  return id;
}

export async function rotateKey(
  h: PGliteSupabaseHarness,
  connection: string,
  options: { user?: string; org?: string; expected?: number; grace?: number } = {},
): Promise<{ connection_id: string; key_version: number; previous_key_expires_at: string | null }> {
  // Real encryption never repeats ciphertext or IV; the guard requires both to change.
  const next = (options.expected ?? 1) + 1;
  const ciphertext = next === 2 ? CIPHERTEXT_2 : `${String(next % 10).repeat(86)}==`;
  const iv = next === 2 ? IV_2 : String(next % 10).repeat(16);
  const r = await h.queryAsUser<{ r: { connection_id: string; key_version: number; previous_key_expires_at: string | null } }>(
    options.user ?? USERS.owner,
    "SELECT public.rotate_sync_connection_key($1::uuid, $2::uuid, $3::int, 1::smallint, $4::text, $5::text, $6::text, $7::int) AS r",
    [options.org ?? ORG_A, connection, options.expected ?? 1, KEK_CHECK_2, ciphertext, iv, options.grace ?? 86400],
  );
  return r.rows[0]!.r;
}

export async function disableConnection(
  h: PGliteSupabaseHarness,
  connection: string,
  options: { user?: string; org?: string } = {},
): Promise<{ connection_id: string; already_disabled: boolean }> {
  const r = await h.queryAsUser<{ r: { connection_id: string; already_disabled: boolean } }>(
    options.user ?? USERS.owner,
    "SELECT public.disable_sync_connection($1::uuid, $2::uuid) AS r",
    [options.org ?? ORG_A, connection],
  );
  return r.rows[0]!.r;
}

/** Frees tenant A's active-connection slots (the cap is 10) between test groups. */
export async function retireConnections(h: PGliteSupabaseHarness): Promise<void> {
  const active = await h.queryAsAdmin<{ id: string }>(
    "SELECT id FROM public.sync_connections WHERE organization_id = $1 AND status = 'active'",
    [ORG_A],
  );
  for (const { id } of active.rows) await disableConnection(h, id);
}

export interface SyncEvent {
  schema_version: 1;
  event_id: string;
  type: "communication.upsert" | "communication.deleted";
  communication: Record<string, unknown>;
}

/** `HH:MM` on a fixed synthetic day, as an explicit-UTC timestamp. */
export const at = (hhmm: string): string => `2026-12-11T${hhmm}:00Z`;

export function meeting(
  eventId: string,
  id: string,
  updated: string,
  attendees: string[],
  overrides: Record<string, unknown> = {},
): SyncEvent {
  return {
    schema_version: 1,
    event_id: eventId,
    type: "communication.upsert",
    communication: {
      kind: "meeting",
      id,
      updated_at: at(updated),
      subject: "Fund III co-investment sync",
      body_text: "Agenda: allocation timing.",
      occurred_at: "2026-12-15T14:00:00Z",
      ends_at: "2026-12-15T15:00:00Z",
      participants: [
        { email: EMAIL.internal, role: "organizer" },
        ...attendees.map((email) => ({ email, role: "attendee" })),
      ],
      ...overrides,
    },
  };
}

export function deletion(eventId: string, id: string, updated: string, kind = "meeting"): SyncEvent {
  return {
    schema_version: 1,
    event_id: eventId,
    type: "communication.deleted",
    communication: { kind, id, updated_at: at(updated) },
  };
}

export interface IngestResult {
  result: string;
  original_result?: string;
  webhook_event_id?: string;
  communication_id?: string;
}

/** Calls `ingest_sync_event` as service_role, like the `sync-ingest` Edge Function. */
export async function ingest(
  h: PGliteSupabaseHarness,
  connection: string,
  event: SyncEvent | string,
  options: { keyVersion?: number | null; signedOffsetSeconds?: number } = {},
): Promise<IngestResult> {
  const r = await h.queryAsServiceRole<{ r: IngestResult }>(
    "SELECT public.ingest_sync_event($1::uuid, $2::int, now() + make_interval(secs => $3::int), $4::text::jsonb) AS r",
    [
      connection,
      options.keyVersion === undefined ? 1 : options.keyVersion,
      options.signedOffsetSeconds ?? 0,
      typeof event === "string" ? event : JSON.stringify(event),
    ],
  );
  return r.rows[0]!.r;
}

export async function getKey(h: PGliteSupabaseHarness, connection: string): Promise<Record<string, unknown> | null> {
  const r = await h.queryAsServiceRole<{ r: Record<string, unknown> | null }>(
    "SELECT public.get_sync_connection_key($1::uuid) AS r",
    [connection],
  );
  return r.rows[0]!.r;
}

export async function timeline(
  h: PGliteSupabaseHarness,
  user: string,
  institution: string,
  options: { org?: string; beforeAt?: string | null; beforeId?: string | null; limit?: number | null } = {},
): Promise<{ id: string; occurred_at: Date; subject: string }[]> {
  const r = await h.queryAsUser<{ id: string; occurred_at: Date; subject: string }>(
    user,
    "SELECT * FROM public.list_lp_communications($1::uuid, $2::uuid, $3::timestamptz, $4::uuid, $5::int)",
    [options.org ?? ORG_A, institution, options.beforeAt ?? null, options.beforeId ?? null, options.limit ?? null],
  );
  return r.rows;
}

/** Rows of one communication visible to `user` in (communications, participants). */
export async function visibleRows(
  h: PGliteSupabaseHarness,
  user: string,
  communication: string,
): Promise<[number, number]> {
  const comm = await h.queryAsUser(user, "SELECT id FROM public.communications WHERE id = $1", [communication]);
  const parts = await h.queryAsUser(
    user,
    "SELECT id FROM public.communication_participants WHERE communication_id = $1",
    [communication],
  );
  return [comm.rows.length, parts.rows.length];
}

/** Runs one admin statement with the ingest-core flag on (to reach the rules behind it). */
export async function adminWithCoreFlag(h: PGliteSupabaseHarness, sql: string, params: unknown[] = []): Promise<void> {
  await h.db.transaction(async (tx) => {
    await tx.exec("SELECT set_config('request.jwt.claims', '', true);");
    await tx.exec("SELECT set_config('closebook.sync_ingest_core', 'on', true);");
    await tx.query(sql, params);
  });
}
