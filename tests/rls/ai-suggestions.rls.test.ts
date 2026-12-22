import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  approve,
  authorize,
  BODY,
  dismiss,
  MODEL,
  newDeal,
  PROPOSED,
  QUOTE,
  record,
  RECORD_SQL,
  recordParams,
  type Source,
  syncSource,
} from "./helpers/ai-fixtures";
import {
  createPGliteSupabaseHarness,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
} from "./helpers/pglite-supabase-harness";
import {
  type DealJson,
  expectPgFailure,
  insertFund,
  insertLp,
  RANDOM_ID,
  rpc,
  SANDBOX_ORG,
  USERS,
} from "./helpers/pipeline-fixtures";
import {
  deletion,
  EMAIL,
  ingest,
  insertContact,
  meeting,
  ORG_A,
  ORG_B,
  seedSyncWorld,
  type SyncWorld,
} from "./helpers/sync-fixtures";

let h: PGliteSupabaseHarness;
let w: SyncWorld;
let fund: string;
let deal: DealJson;
let source: Source;

beforeAll(async () => {
  h = await createPGliteSupabaseHarness();
  w = await seedSyncWorld(h);
}, 120_000);

afterAll(async () => {
  await h.close();
});

// A fresh fund, deal and communication per test; the daily quota is per organization.
beforeEach(async () => {
  fund = await insertFund(h);
  deal = await newDeal(h, fund, w.lp.beacon);
  source = await syncSource(h);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await h.queryAsAdmin<T>(sql, params)).rows;
}

const dealRow = async () =>
  (await rows("SELECT stage, open_amount_cents::int8 AS amount, row_version FROM public.deals WHERE id = $1", [deal.id]))[0]!;

const suggestionRow = async (id: string) =>
  (await rows("SELECT * FROM public.ai_suggestions WHERE id = $1", [id]))[0]!;

const aiActions = async (entity: string) =>
  (await rows<{ action: string }>("SELECT action FROM public.audit_logs WHERE entity_id = $1 ORDER BY created_at, action", [entity]))
    .map((r) => r.action);

async function pending(overrides: { user?: string } = {}): Promise<string> {
  const r = await record(h, {
    communication: source.communication,
    deal: deal.id,
    event: source.event.event_id,
    ...overrides,
  });
  return r.suggestion_id;
}

const visibleTo = async (user: string, id: string) =>
  (await h.queryAsUser(user, "SELECT id FROM public.ai_suggestions WHERE id = $1", [id])).rows.length;

describe("isolation, visibility and privileges", () => {
  it("shows a suggestion to the org's internal roles only; another tenant and external_lp see and do nothing", async () => {
    const id = await pending();
    for (const user of [USERS.owner, USERS.admin, USERS.dealLead]) expect(await visibleTo(user, id)).toBe(1);
    for (const user of [USERS.externalLp, USERS.outsider]) {
      expect(await visibleTo(user, id)).toBe(0);
      await expectPgFailure(authorize(h, user, source.communication, deal.id), "42501", "FORBIDDEN:");
      await expectPgFailure(approve(h, user, id, deal.row_version), "42501", "FORBIDDEN:");
      await expectPgFailure(dismiss(h, user, id), "42501", "FORBIDDEN:");
    }
    // Tenant B's owner, using tenant B as the organization with tenant A ids.
    await expectPgFailure(approve(h, USERS.outsider, id, 1, PROPOSED, ORG_B), "P0002", "NOT_FOUND:");
    await expectPgFailure(dismiss(h, USERS.outsider, id, ORG_B), "P0002", "NOT_FOUND:");
    await expectPgFailure(authorize(h, USERS.outsider, source.communication, deal.id, ORG_B), "P0002", "NOT_FOUND:");
  });

  it("anon and service_role hold no table access; no direct DML; RPC grants are minimal", async () => {
    const id = await pending();
    await expectPostgresErrorCode(h.queryAsAnon("SELECT id FROM public.ai_suggestions"), "42501");
    await expectPostgresErrorCode(h.queryAsServiceRole("SELECT id FROM public.ai_suggestions"), "42501");
    for (const sql of [
      `UPDATE public.ai_suggestions SET status = 'approved' WHERE id = '${id}'`,
      `DELETE FROM public.ai_suggestions WHERE id = '${id}'`,
      "INSERT INTO public.ai_suggestions DEFAULT VALUES",
      "TRUNCATE public.ai_suggestions",
    ]) {
      await expectPostgresErrorCode(h.queryAsUser(USERS.owner, sql), "42501");
      await expectPostgresErrorCode(h.queryAsServiceRole(sql), "42501");
    }
    const args = recordParams({ communication: source.communication, deal: deal.id, event: source.event.event_id });
    await expectPostgresErrorCode(h.queryAsUser(USERS.owner, RECORD_SQL, args), "42501");
    await expectPostgresErrorCode(h.queryAsAnon(RECORD_SQL, args), "42501");

    const grants = await rows(
      `SELECT p.proname, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS service,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
         p.prosecdef AS definer, p.proconfig::text AS config
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname LIKE '%\\_ai\\_%' ORDER BY p.proname`,
    );
    const user = { auth: true, service: false, anon: false, definer: true, config: '{"search_path=\\"\\""}' };
    expect(grants).toEqual([
      { proname: "approve_ai_suggestion", ...user },
      { proname: "authorize_ai_extraction", ...user },
      { proname: "dismiss_ai_suggestion", ...user },
      { proname: "record_ai_suggestion", ...user, auth: false, service: true },
    ]);
  });

  it("guard: proposal, model and quote cannot be rewritten even by a trusted session, and rows cannot be deleted", async () => {
    const id = await pending();
    for (const set of ["proposed_amount_cents = 1", "model = 'other'", "evidence_quote = 'forged'"]) {
      await expectPgFailure(rows(`UPDATE public.ai_suggestions SET ${set} WHERE id = $1`, [id]), "42501", "IMMUTABLE_COLUMN:");
    }
    await expectPgFailure(rows("DELETE FROM public.ai_suggestions WHERE id = $1", [id]), "42501", "IMMUTABLE_ROW:");
    await dismiss(h, USERS.owner, id);
    await expectPgFailure(
      rows("UPDATE public.ai_suggestions SET status = 'superseded', decided_by = NULL, decided_at = NULL WHERE id = $1", [id]),
      "42501",
      "IMMUTABLE_ROW:",
    );
  });

  it("deal_lead cannot see, extract, approve or dismiss for a hidden source", async () => {
    source = await syncSource(h, {}, [EMAIL.dana, EMAIL.unknown]);
    const id = await pending();
    expect(await visibleTo(USERS.owner, id)).toBe(1);
    expect(await visibleTo(USERS.dealLead, id)).toBe(0);
    await expectPgFailure(authorize(h, USERS.dealLead, source.communication, deal.id), "P0002", "NOT_FOUND:");
    await expectPgFailure(approve(h, USERS.dealLead, id, deal.row_version), "P0002", "NOT_FOUND:");
    await expectPgFailure(dismiss(h, USERS.dealLead, id), "P0002", "NOT_FOUND:");
    // Recording on behalf of a deal_lead is refused by the same rule.
    await expectPgFailure(pending({ user: USERS.dealLead }), "P0002", "NOT_FOUND:");
    await expectPgFailure(pending({ user: USERS.externalLp }), "42501", "FORBIDDEN:");
    // Identical answer for an id that does not exist.
    await expectPgFailure(authorize(h, USERS.dealLead, RANDOM_ID, deal.id), "P0002", "NOT_FOUND:");
  });

  it("an unknown participant arriving later removes the deal_lead's visibility", async () => {
    const id = await pending({ user: USERS.dealLead });
    expect(await visibleTo(USERS.dealLead, id)).toBe(1);
    await ingest(h, source.connection, meeting(`${source.event.event_id}_b`, source.event.communication.id as string,
      "10:00", [EMAIL.dana, EMAIL.unknown], { body_text: BODY }));
    expect(await visibleTo(USERS.dealLead, id)).toBe(0);
    expect(await visibleTo(USERS.owner, id)).toBe(1);
  });
});

describe("authorize and record", () => {
  it("returns the source and currency, writes one requested audit row with the deal id only", async () => {
    const before = (await aiActions(deal.id)).filter((a) => a === "ai_suggestion.requested").length;
    const result = await authorize(h, USERS.dealLead, source.communication, deal.id);
    expect(result).toEqual({
      existing: null,
      source: {
        source_event_id: source.event.event_id,
        kind: "meeting",
        occurred_at: expect.any(String),
        subject: "Fund III co-investment sync",
        body_text: BODY,
      },
      currency: "USD",
      requested_by: USERS.dealLead,
    });
    const logs = await rows(
      "SELECT entity_type, actor_user_id, metadata FROM public.audit_logs WHERE entity_id = $1 AND action = 'ai_suggestion.requested'",
      [deal.id],
    );
    expect(logs).toHaveLength(before + 1);
    expect(logs.at(-1)).toEqual({ entity_type: "deal", actor_user_id: USERS.dealLead, metadata: { deal_id: deal.id } });
  });

  it("replays one row per source version and then spends no quota", async () => {
    const args = { communication: source.communication, deal: deal.id, event: source.event.event_id };
    const first = await record(h, args);
    expect(first).toEqual({ suggestion_id: first.suggestion_id, status: "pending", created: true });
    expect(await record(h, { ...args, amount: 1 })).toEqual({ ...first, created: false });
    expect(await authorize(h, USERS.owner, source.communication, deal.id)).toEqual({
      existing: { suggestion_id: first.suggestion_id, status: "pending" },
    });
    expect(await aiActions(deal.id)).not.toContain("ai_suggestion.requested");
    const n = await rows("SELECT id FROM public.ai_suggestions WHERE deal_id = $1", [deal.id]);
    expect(n).toHaveLength(1);
  });

  it("rejects a fabricated quote, a wrong currency, a changed source and mismatched ids", async () => {
    const args = { communication: source.communication, deal: deal.id, event: source.event.event_id };
    await expectPgFailure(record(h, { ...args, quote: "We will commit $500M." }), "P0001", "EVIDENCE_NOT_FOUND:");
    await expectPgFailure(record(h, { ...args, currency: "EUR" }), "P0001", "CURRENCY_MISMATCH:");
    await expectPgFailure(record(h, { ...args, event: "evt_old" }), "P0001", "SOURCE_CHANGED:");
    await expectPgFailure(record(h, { ...args, amount: 0 }), "22023", "VALIDATION_ERROR:");
    // A deal of an institution that is not in this communication.
    const stranger = await newDeal(h, fund, w.lp.lantern);
    await expectPgFailure(record(h, { ...args, deal: stranger.id }), "22023", "VALIDATION_ERROR:");
    await expectPgFailure(authorize(h, USERS.owner, source.communication, stranger.id), "22023", "VALIDATION_ERROR:");
    // Ids that belong to no row of this organization.
    await expectPgFailure(record(h, { ...args, deal: RANDOM_ID }), "P0002", "NOT_FOUND:");
    await expectPgFailure(record(h, { ...args, communication: RANDOM_ID }), "P0002", "NOT_FOUND:");
    await expectPgFailure(record(h, { ...args, org: ORG_B, user: USERS.outsider }), "P0002", "NOT_FOUND:");
    expect(await rows("SELECT id FROM public.ai_suggestions WHERE deal_id = $1", [deal.id])).toEqual([]);
  });

  it("refuses to record for a suspended requester", async () => {
    const setStatus = (status: string) =>
      h.queryAsUser(USERS.owner, "UPDATE public.organization_members SET status = $1 WHERE organization_id = $2 AND user_id = $3", [
        status,
        ORG_A,
        USERS.dealLead,
      ]);
    await setStatus("suspended");
    try {
      await expectPgFailure(pending({ user: USERS.dealLead }), "42501", "FORBIDDEN:");
    } finally {
      await setStatus("active");
    }
    expect(await rows("SELECT id FROM public.ai_suggestions WHERE deal_id = $1", [deal.id])).toEqual([]);
  });

  it.each([
    ["an archived fund", "fund", "archived", "42501", "ARCHIVED_RECORD:"],
    ["an archived LP", "lp", null, "42501", "ARCHIVED_RECORD:"],
    ["a fund that is not raising", "fund", "closed", "P0001", "FUND_NOT_RAISING:"],
  ] as const)("authorize and record refuse %s", async (label, target, status, sqlstate, prefix) => {
    // A dedicated institution, so archiving it leaves the shared world alone.
    const slug = label.replaceAll(" ", "-").toLowerCase();
    const lp = await insertLp(h, { name: `Kestrel Test Trust ${slug}` });
    const email = `${slug}@kestrel-trust.example`;
    await insertContact(h, lp, email);
    const targetDeal = await newDeal(h, fund, lp);
    const own = await syncSource(h, {}, [email]);
    if (target === "fund") {
      await rows("UPDATE public.funds SET status = $1::public.fund_status WHERE id = $2", [status, fund]);
    } else {
      await rows("UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [lp]);
    }
    await expectPgFailure(authorize(h, USERS.owner, own.communication, targetDeal.id), sqlstate, prefix);
    await expectPgFailure(
      record(h, { communication: own.communication, deal: targetDeal.id, event: own.event.event_id }),
      sqlstate,
      prefix,
    );
    expect(await rows("SELECT id FROM public.ai_suggestions WHERE deal_id = $1", [targetDeal.id])).toEqual([]);
  });

  it("refuses an empty or oversized body", async () => {
    const empty = await syncSource(h, { body_text: "   " });
    await expectPgFailure(authorize(h, USERS.owner, empty.communication, deal.id), "P0001", "NO_SOURCE_TEXT:");
    const huge = await syncSource(h, { body_text: "é".repeat(8193) });
    await expectPgFailure(authorize(h, USERS.owner, huge.communication, deal.id), "P0001", "INPUT_TOO_LARGE:");
  });

  it("blocks the sandbox organization in every RPC", async () => {
    await expectPgFailure(authorize(h, USERS.sandboxOwner, RANDOM_ID, RANDOM_ID, SANDBOX_ORG), "42501", "SANDBOX_LOCKED:");
    await expectPgFailure(approve(h, USERS.sandboxOwner, RANDOM_ID, 1, PROPOSED, SANDBOX_ORG), "42501", "SANDBOX_LOCKED:");
    await expectPgFailure(dismiss(h, USERS.sandboxOwner, RANDOM_ID, SANDBOX_ORG), "42501", "SANDBOX_LOCKED:");
    await expectPgFailure(
      record(h, { org: SANDBOX_ORG, user: USERS.sandboxOwner, communication: RANDOM_ID, deal: RANDOM_ID, event: "e" }),
      "42501",
      "SANDBOX_LOCKED:",
    );
  });
});

describe("human decision", () => {
  it("leaves the deal untouched until approval, then applies exactly once with the right actor", async () => {
    const before = await dealRow();
    const id = await pending();
    expect(await dealRow()).toEqual(before);

    const result = await approve(h, USERS.dealLead, id, deal.row_version);
    expect(result).toMatchObject({
      suggestion: { id, status: "approved", final_amount_cents: PROPOSED },
      deal: { id: deal.id, stage: "soft_circle", open_amount_cents: PROPOSED },
      edited: false,
      replayed: false,
    });
    const after = await dealRow();

    // Same user, same amount, even with the old version: replay without a second effect.
    expect(await approve(h, USERS.dealLead, id, deal.row_version)).toEqual({ ...result, replayed: true });
    expect(await dealRow()).toEqual(after);
    await expectPgFailure(approve(h, USERS.owner, id, result.deal.row_version), "P0001", "ALREADY_DECIDED:");
    await expectPgFailure(approve(h, USERS.dealLead, id, result.deal.row_version, 1), "P0001", "ALREADY_DECIDED:");
    await expectPgFailure(dismiss(h, USERS.owner, id), "P0001", "ALREADY_DECIDED:");

    const approvals = await rows(
      "SELECT actor_user_id, entity_type, metadata FROM public.audit_logs WHERE entity_id = $1",
      [id],
    );
    expect(approvals).toEqual([
      { actor_user_id: USERS.dealLead, entity_type: "ai_suggestion", metadata: { deal_id: deal.id, model: MODEL } },
    ]);
    expect(await aiActions(id)).toEqual(["ai_suggestion.approved"]);
    expect((await aiActions(deal.id)).filter((a) => a === "deal.stage_changed")).toHaveLength(1);
    expect(await suggestionRow(id)).toMatchObject({ decided_by: USERS.dealLead, evidence_quote: QUOTE });
  });

  it("edit and approve records both the proposed and the final amount", async () => {
    const id = await pending();
    const result = await approve(h, USERS.owner, id, deal.row_version, 1_500_000_000);
    expect(result).toMatchObject({ edited: true, deal: { open_amount_cents: 1_500_000_000 } });
    expect(await suggestionRow(id)).toMatchObject({
      status: "approved",
      proposed_amount_cents: PROPOSED,
      final_amount_cents: 1_500_000_000,
    });
    expect(await aiActions(id)).toEqual(["ai_suggestion.edited_and_approved"]);
  });

  it("dismiss is final, replayable by the same user and leaves the deal alone", async () => {
    const before = await dealRow();
    const id = await pending();
    expect(await dismiss(h, USERS.admin, id)).toEqual({ suggestion: { id, status: "dismissed" }, replayed: false });
    expect(await dismiss(h, USERS.admin, id)).toEqual({ suggestion: { id, status: "dismissed" }, replayed: true });
    await expectPgFailure(dismiss(h, USERS.owner, id), "P0001", "ALREADY_DECIDED:");
    await expectPgFailure(approve(h, USERS.owner, id, deal.row_version), "P0001", "ALREADY_DECIDED:");
    expect(await dealRow()).toEqual(before);
    expect(await aiActions(id)).toEqual(["ai_suggestion.dismissed"]);
  });

  it("a stale deal version or an unchanged amount rolls everything back", async () => {
    const id = await pending();
    await expectPgFailure(approve(h, USERS.owner, id, deal.row_version + 1), "P0001", "STALE_WRITE:");
    const moved = await rpc.move(h, USERS.owner, ORG_A, deal.id, deal.row_version, "soft_circle", PROPOSED);
    await expectPgFailure(approve(h, USERS.owner, id, deal.row_version), "P0001", "STALE_WRITE:");
    await expectPgFailure(approve(h, USERS.owner, id, moved.deal.row_version), "P0001", "INVALID_TRANSITION: Nothing to change");
    expect(await suggestionRow(id)).toMatchObject({ status: "pending", decided_by: null });
    expect(await aiActions(id)).toEqual([]);
    expect((await dealRow()).row_version).toBe(moved.deal.row_version);
  });

  it("approve itself refuses a guessed future version, before reaching move_deal_stage", async () => {
    // move_deal_stage raises the same STALE_WRITE, but only after approve's stage check read an
    // unlocked row: a guessed `current + 1` could then win a race and downgrade a hard circle.
    const id = await pending();
    const error = await approve(h, USERS.owner, id, deal.row_version + 1).then(
      () => null,
      (e: unknown) => e as { code?: string; message?: string; where?: string },
    );
    expect(error).toMatchObject({ code: "P0001", message: expect.stringMatching(/^STALE_WRITE:/) });
    expect(error?.where).toContain("approve_ai_suggestion");
    expect(error?.where).not.toContain("move_deal_stage");
  });

  it("never downgrades a hard circle or a closed deal, even with the current version", async () => {
    const id = await pending();
    const hard = await rpc.move(h, USERS.owner, ORG_A, deal.id, deal.row_version, "hard_circle", PROPOSED);
    await expectPgFailure(approve(h, USERS.owner, id, hard.deal.row_version, 1), "P0001", "INVALID_TRANSITION:");
    await expectPgFailure(authorize(h, USERS.owner, source.communication, deal.id), "P0001", "INVALID_TRANSITION:");
    expect(await dealRow()).toMatchObject({ stage: "hard_circle", row_version: hard.deal.row_version });

    const closed = await rpc.close(h, USERS.owner, ORG_A, deal.id, hard.deal.row_version, PROPOSED, 1,
      "bbbbbbbb-bbbb-4bbb-8bbb-000000000001");
    expect(closed.deal.stage).toBe("closed");
    await expectPgFailure(approve(h, USERS.owner, id, closed.deal.row_version), "P0001", "INVALID_TRANSITION:");
    expect(await dealRow()).toMatchObject({ stage: "closed", row_version: closed.deal.row_version });
    expect(await suggestionRow(id)).toMatchObject({ status: "pending" });
  });

  it("refuses a pending row whose source version no longer matches", async () => {
    // Only reachable if the supersede trigger were missing: seed an outdated row directly.
    const r = await rows<{ id: string }>(
      `INSERT INTO public.ai_suggestions (organization_id, communication_id, deal_id, source_event_id,
         proposed_amount_cents, currency, evidence_quote, model, requested_by)
       VALUES ($1, $2, $3, 'evt_outdated', $4, 'USD', $5, $6, $7) RETURNING id`,
      [ORG_A, source.communication, deal.id, PROPOSED, QUOTE, MODEL, USERS.owner],
    );
    await expectPgFailure(approve(h, USERS.owner, r[0]!.id, deal.row_version), "P0001", "SOURCE_CHANGED:");
  });
});

describe("source changes purge the quote", () => {
  async function expectNoQuoteAnywhere(): Promise<void> {
    const hits = await rows(
      `SELECT 'row' AS at FROM public.ai_suggestions s WHERE s.deal_id = $1 AND s.evidence_quote IS NOT NULL
       UNION ALL SELECT 'audit' FROM public.audit_logs a WHERE a.metadata::text LIKE '%soft circle $25M%'`,
      [deal.id],
    );
    expect(hits).toEqual([]);
  }

  it("an edit supersedes the pending suggestion in the ingest transaction", async () => {
    const id = await pending();
    const result = await ingest(h, source.connection, meeting(`${source.event.event_id}_edit`,
      source.event.communication.id as string, "11:00", [EMAIL.dana], { body_text: "Plans have changed." }));
    expect(result.result).toBe("applied");
    expect(await suggestionRow(id)).toMatchObject({ status: "superseded", evidence_quote: null, decided_by: null });
    expect(await aiActions(id)).toEqual(["ai_suggestion.superseded"]);
    await expectPgFailure(approve(h, USERS.owner, id, deal.row_version), "P0001", "ALREADY_DECIDED:");
    await expectNoQuoteAnywhere();
  });

  it("a tombstone clears the quote of a decided suggestion without changing its decision", async () => {
    const id = await pending();
    await approve(h, USERS.owner, id, deal.row_version);
    await ingest(h, source.connection, deletion(`${source.event.event_id}_del`,
      source.event.communication.id as string, "12:00"));
    expect(await suggestionRow(id)).toMatchObject({ status: "approved", evidence_quote: null });
    expect(await aiActions(id)).toEqual(["ai_suggestion.approved"]);
    expect(await visibleTo(USERS.owner, id)).toBe(0);
    await expectNoQuoteAnywhere();
  });

  it("no AI audit row carries a quote, amount, subject or communication text", async () => {
    await authorize(h, USERS.owner, source.communication, deal.id);
    await approve(h, USERS.owner, await pending(), deal.row_version);
    const logs = await rows<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM public.audit_logs WHERE action LIKE 'ai_suggestion.%'",
    );
    expect(logs.length).toBeGreaterThan(1);
    for (const { metadata } of logs) {
      expect(Object.keys(metadata).filter((k) => k !== "deal_id" && k !== "model")).toEqual([]);
    }
  });
});

// Last: these exhaust or destroy organization-wide state.
describe("quota and organization delete", () => {
  it("does not count requests older than 24 hours", async () => {
    // audit_logs rows cannot be updated, so old rows are inserted directly.
    await rows(
      `INSERT INTO public.audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata, created_at)
       SELECT $1, $2, 'ai_suggestion.requested', 'deal', $3, '{}'::jsonb, now() - interval '25 hours'
       FROM generate_series(1, 20)`,
      [ORG_A, USERS.owner, deal.id],
    );
    expect(await authorize(h, USERS.owner, source.communication, deal.id)).toMatchObject({ existing: null });
  });

  it("allows 20 requests per organization per day", async () => {
    const used = (await rows("SELECT id FROM public.audit_logs WHERE organization_id = $1 AND action = 'ai_suggestion.requested' AND created_at > now() - interval '24 hours'", [ORG_A])).length;
    for (let i = used; i < 20; i += 1) await authorize(h, USERS.owner, source.communication, deal.id);
    await expectPgFailure(authorize(h, USERS.owner, source.communication, deal.id), "P0001", "RATE_LIMITED:");
    // An existing suggestion is still returned when the quota is exhausted.
    const id = await pending();
    expect(await authorize(h, USERS.owner, source.communication, deal.id)).toEqual({
      existing: { suggestion_id: id, status: "pending" },
    });
  });

  it("an organization delete still cascades through suggestions", async () => {
    await pending();
    await h.queryAsUser(USERS.owner, "DELETE FROM public.organizations WHERE id = $1", [ORG_A]);
    expect(await rows("SELECT id FROM public.ai_suggestions WHERE organization_id = $1", [ORG_A])).toEqual([]);
    expect(await rows("SELECT id FROM public.organizations WHERE id = $1", [ORG_A])).toEqual([]);
  });
});
