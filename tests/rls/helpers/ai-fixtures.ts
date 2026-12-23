import type { PGliteSupabaseHarness } from "./pglite-supabase-harness";
import { rpc, USERS } from "./pipeline-fixtures";
import { createConnection, EMAIL, ingest, meeting, ORG_A, retireConnections, type SyncEvent } from "./sync-fixtures";

/** Cycle 7 AI suggestion fixtures. Every sentence, institution and amount is fictitious. */

export const QUOTE = "We are ready to soft circle $25M in the fund.";
export const BODY = `Hello team. ${QUOTE} Regards, Dana`;
export const MODEL = "gemini-helium";
export const PROPOSED = 2_500_000_000;

export interface Source {
  connection: string;
  communication: string;
  event: SyncEvent;
}

let counter = 0;

/** A fresh synced meeting with Beacon Endowment (matched, no unknown participant). */
export async function syncSource(
  h: PGliteSupabaseHarness,
  overrides: Record<string, unknown> = {},
  attendees: string[] = [EMAIL.dana],
): Promise<Source> {
  counter += 1;
  await retireConnections(h);
  const connection = await createConnection(h);
  const event = meeting(`evt_ai_${counter}`, `mtg_ai_${counter}`, "09:00", attendees, { body_text: BODY, ...overrides });
  const result = await ingest(h, connection, event);
  return { connection, communication: result.communication_id!, event };
}

export async function newDeal(h: PGliteSupabaseHarness, fund: string, lp: string) {
  return (await rpc.createDeal(h, USERS.owner, ORG_A, fund, lp)).deal;
}

export type Authorization =
  | { existing: { suggestion_id: string; status: string } }
  | {
      existing: null;
      source: { source_event_id: string; kind: string; occurred_at: string; subject: string; body_text: string };
      currency: string;
      requested_by: string;
    };

export async function authorize(
  h: PGliteSupabaseHarness,
  user: string,
  communication: string,
  deal: string,
  org: string = ORG_A,
): Promise<Authorization> {
  const r = await h.queryAsUser<{ r: Authorization }>(
    user,
    "SELECT public.authorize_ai_extraction($1::uuid, $2::uuid, $3::uuid) AS r",
    [org, communication, deal],
  );
  return r.rows[0]!.r;
}

export interface RecordArgs {
  communication: string;
  deal: string;
  event: string;
  org?: string;
  user?: string;
  amount?: number;
  currency?: string;
  quote?: string;
  model?: string;
}

export const RECORD_SQL =
  "SELECT public.record_ai_suggestion($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::bigint, $7::text, $8::text, $9::text) AS r";

export function recordParams(a: RecordArgs): unknown[] {
  return [
    a.org ?? ORG_A,
    a.communication,
    a.deal,
    a.user ?? USERS.owner,
    a.event,
    a.amount ?? PROPOSED,
    a.currency ?? "USD",
    a.quote ?? QUOTE,
    a.model ?? MODEL,
  ];
}

export async function record(
  h: PGliteSupabaseHarness,
  args: RecordArgs,
): Promise<{ suggestion_id: string; status: string; created: boolean }> {
  const r = await h.queryAsServiceRole<{ r: { suggestion_id: string; status: string; created: boolean } }>(
    RECORD_SQL,
    recordParams(args),
  );
  return r.rows[0]!.r;
}

export async function approve(
  h: PGliteSupabaseHarness,
  user: string,
  suggestion: string,
  version: number,
  amount: number = PROPOSED,
  org: string = ORG_A,
) {
  const r = await h.queryAsUser<{
    r: {
      suggestion: { id: string; status: string; final_amount_cents: number };
      deal: { id: string; stage: string; open_amount_cents: number; row_version: number };
      edited: boolean;
      replayed: boolean;
    };
  }>(user, "SELECT public.approve_ai_suggestion($1::uuid, $2::uuid, $3::int, $4::bigint) AS r", [
    org,
    suggestion,
    version,
    amount,
  ]);
  return r.rows[0]!.r;
}

export async function dismiss(h: PGliteSupabaseHarness, user: string, suggestion: string, org: string = ORG_A) {
  const r = await h.queryAsUser<{ r: { suggestion: { id: string; status: string }; replayed: boolean } }>(
    user,
    "SELECT public.dismiss_ai_suggestion($1::uuid, $2::uuid) AS r",
    [org, suggestion],
  );
  return r.rows[0]!.r;
}
