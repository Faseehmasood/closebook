import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mapPipelineRpcResult } from "@/lib/schemas/pipeline";
import {
  createPGliteSupabaseHarness,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
} from "./helpers/pglite-supabase-harness";
import {
  expectPgFailure,
  hardCircleDeal,
  insertFund,
  insertLp,
  M,
  ORG_A,
  RANDOM_ID,
  requestId,
  rpc,
  seedClose,
  seedPipelineWorld,
  USERS,
} from "./helpers/pipeline-fixtures";

/**
 * Audit-fix regression tests (event/commitment link, reopen authority, seed close path,
 * retry after void). Single PGlite connection; concurrency is NOT proven here.
 */
describe("Cycle 4 pipeline hardening", () => {
  let h: PGliteSupabaseHarness;
  const owner = USERS.owner;
  const admin = USERS.admin;
  const dealLead = USERS.dealLead;

  beforeAll(async () => {
    h = await createPGliteSupabaseHarness();
    await seedPipelineWorld(h);
  });

  afterAll(async () => {
    await h.close();
  });

  async function fresh(options: { targetCents?: number; capCents?: number | null } = {}): Promise<{ fund: string; lp: string }> {
    return { fund: await insertFund(h, options), lp: await insertLp(h) };
  }

  /** Everything a deal's history is made of, for "nothing changed" assertions. */
  async function snapshot(dealId: string, fund: string): Promise<unknown> {
    const r = await h.queryAsAdmin(
      `SELECT
         (SELECT jsonb_build_array(stage, open_amount_cents, row_version) FROM public.deals WHERE id = $1) AS deal,
         (SELECT COALESCE(jsonb_agg(jsonb_build_array(id, amount_cents, voided_at IS NULL) ORDER BY id), '[]') FROM public.deal_commitments WHERE deal_id = $1) AS ledger,
         (SELECT count(*)::int FROM public.deal_stage_events WHERE deal_id = $1) AS events,
         (SELECT count(*)::int FROM public.audit_logs WHERE entity_type = 'deal' AND entity_id = $1) AS audits`,
      [dealId],
    );
    return { row: r.rows[0], summary: await rpc.summary(h, owner, ORG_A, fund) };
  }

  const insertEvent = (dealId: string, commitmentId: string | null) =>
    h.queryAsAdmin(
      `INSERT INTO public.deal_stage_events (organization_id, deal_id, event_type, commitment_id)
       VALUES ($1, $2, 'close_recorded', $3) RETURNING id`,
      [ORG_A, dealId, commitmentId],
    );

  // ---------------------------------------------------------------------------
  // F2: an event can only reference a commitment of its OWN deal
  // ---------------------------------------------------------------------------
  it("F2. an event pointing at a commitment of ANOTHER deal in the SAME organization is rejected (23503)", async () => {
    const { fund, lp } = await fresh();
    const a = await hardCircleDeal(h, fund, lp, 10 * M);
    const b = await hardCircleDeal(h, fund, await insertLp(h), 10 * M);
    const closeA = await rpc.close(h, owner, ORG_A, a.id, a.row_version, 2 * M, 1, requestId());
    const closeB = await rpc.close(h, owner, ORG_A, b.id, b.row_version, 3 * M, 1, requestId());
    const eventsBefore = (await h.queryAsAdmin<{ n: number }>("SELECT count(*)::int n FROM public.deal_stage_events")).rows[0]!.n;

    // Deal A's event naming deal B's commitment: same org, different deal.
    await expectPostgresErrorCode(insertEvent(a.id, closeB.commitment!.id), "23503");
    await expectPostgresErrorCode(insertEvent(b.id, closeA.commitment!.id), "23503");
    // A commitment id that does not exist at all is rejected too.
    await expectPostgresErrorCode(insertEvent(a.id, RANDOM_ID), "23503");
    expect((await h.queryAsAdmin<{ n: number }>("SELECT count(*)::int n FROM public.deal_stage_events")).rows[0]!.n).toBe(eventsBefore);

    // Positive control: the correct link succeeds.
    expect((await insertEvent(a.id, closeA.commitment!.id)).rows).toHaveLength(1);
    expect((await insertEvent(b.id, closeB.commitment!.id)).rows).toHaveLength(1);
  });

  it("F2. MATCH SIMPLE: an event with a NULL commitment_id and a non-null deal_id still passes", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 5 * M);
    expect((await insertEvent(deal.id, null)).rows).toHaveLength(1);
    // ...but the deal itself must still exist (the (organization_id, deal_id) FK is unaffected).
    await expectPostgresErrorCode(insertEvent(RANDOM_ID, null), "23503");
  });

  it("F2. RPC-produced events link to a commitment of the SAME deal (close and void), others carry none", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const c = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 4 * M, 1, requestId());
    await rpc.void(h, owner, ORG_A, c.commitment!.id);

    const linked = await h.queryAsAdmin<{ event_type: string; commitment_deal: string | null; deal_id: string; commitment_id: string | null }>(
      `SELECT e.event_type, e.deal_id, e.commitment_id, c.deal_id AS commitment_deal
       FROM public.deal_stage_events e
       LEFT JOIN public.deal_commitments c ON c.id = e.commitment_id AND c.organization_id = e.organization_id
       WHERE e.deal_id = $1 ORDER BY e.created_at`,
      [deal.id],
    );
    const withCommitment = linked.rows.filter((r) => r.commitment_id !== null);
    expect(withCommitment.map((r) => r.event_type)).toEqual(["close_recorded", "commitment_voided"]);
    for (const row of withCommitment) {
      expect(row.commitment_deal).toBe(deal.id);
      expect(row.commitment_id).toBe(c.commitment!.id);
    }
    expect(linked.rows.filter((r) => r.commitment_id === null).map((r) => r.event_type)).toEqual(["created", "stage_changed"]);
  });

  // ---------------------------------------------------------------------------
  // F5: only owner/admin reopen a closed deal
  // ---------------------------------------------------------------------------
  async function closedDeal(): Promise<{ fund: string; deal: { id: string }; version: number }> {
    const { fund, lp } = await fresh();
    const hard = await hardCircleDeal(h, fund, lp, 10 * M);
    const closed = await rpc.close(h, owner, ORG_A, hard.id, hard.row_version, 10 * M, 1, requestId());
    expect(closed.deal.stage).toBe("closed");
    return { fund, deal: closed.deal, version: closed.deal.row_version };
  }

  it("F5. deal_lead cannot reopen a closed deal (any target stage): FORBIDDEN, state unchanged", async () => {
    const { fund, deal, version } = await closedDeal();
    const before = await snapshot(deal.id, fund);

    await expectPgFailure(rpc.move(h, dealLead, ORG_A, deal.id, version, "hard_circle", 4 * M), "42501", "FORBIDDEN:");
    // The role rule fires before the transition rules, so the answer never depends on the target.
    await expectPgFailure(rpc.move(h, dealLead, ORG_A, deal.id, version, "engaged", null), "42501", "FORBIDDEN:");
    await expectPgFailure(rpc.move(h, dealLead, ORG_A, deal.id, version, "declined", null), "42501", "FORBIDDEN:");
    await expectPgFailure(rpc.move(h, dealLead, ORG_A, deal.id, 99, "hard_circle", 4 * M), "42501", "FORBIDDEN:");
    expect(await snapshot(deal.id, fund)).toEqual(before);

    // Authorization of non-members still happens BEFORE the row lookup: identical error, real or random id.
    const msg = async (user: string, id: string): Promise<string> => {
      try {
        await rpc.move(h, user, ORG_A, id, version, "hard_circle", 4 * M);
      } catch (err) {
        return `${(err as { code: string }).code}|${(err as { message: string }).message}`;
      }
      return "no error";
    };
    expect(await msg(USERS.outsider, deal.id)).toBe(await msg(USERS.outsider, RANDOM_ID));
    expect(await msg(USERS.outsider, deal.id)).toMatch(/^42501\|FORBIDDEN:/);
  });

  it("F5. positive control: owner and admin reopen a closed deal (amount set, hard_circle, event written)", async () => {
    for (const actor of [owner, admin]) {
      const { fund, deal, version } = await closedDeal();
      const eventsBefore = (await h.queryAsAdmin<{ n: number }>("SELECT count(*)::int n FROM public.deal_stage_events WHERE deal_id = $1", [deal.id])).rows[0]!.n;
      const reopened = await rpc.move(h, actor, ORG_A, deal.id, version, "hard_circle", 4 * M);
      expect(reopened.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 4 * M });
      const last = await h.queryAsAdmin<{ event_type: string; from_stage: string; to_stage: string; actor_user_id: string }>(
        "SELECT event_type, from_stage::text, to_stage::text, actor_user_id FROM public.deal_stage_events WHERE deal_id = $1 ORDER BY created_at DESC LIMIT 1",
        [deal.id],
      );
      expect(last.rows[0]).toEqual({ event_type: "stage_changed", from_stage: "closed", to_stage: "hard_circle", actor_user_id: actor });
      expect((await h.queryAsAdmin<{ n: number }>("SELECT count(*)::int n FROM public.deal_stage_events WHERE deal_id = $1", [deal.id])).rows[0]!.n).toBe(eventsBefore + 1);
      expect((await rpc.summary(h, owner, ORG_A, fund))!).toMatchObject({ hard_total_cents: 4 * M, closed_total_cents: 10 * M });
    }
  });

  it("F5. deal_lead keeps every other pipeline power: create, prospect/engaged/soft/hard/declined, edit hard amounts (also with live closes)", async () => {
    const { fund, lp } = await fresh();
    const created = await rpc.createDeal(h, dealLead, ORG_A, fund, lp);
    const engaged = await rpc.move(h, dealLead, ORG_A, created.deal.id, created.deal.row_version, "engaged", null);
    const soft = await rpc.move(h, dealLead, ORG_A, created.deal.id, engaged.deal.row_version, "soft_circle", 3 * M);
    const hard = await rpc.move(h, dealLead, ORG_A, created.deal.id, soft.deal.row_version, "hard_circle", 6 * M);
    const edited = await rpc.move(h, dealLead, ORG_A, created.deal.id, hard.deal.row_version, "hard_circle", 7 * M);
    expect(edited.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 7 * M });
    const declined = await rpc.move(h, dealLead, ORG_A, created.deal.id, edited.deal.row_version, "declined", null);
    const prospect = await rpc.move(h, dealLead, ORG_A, created.deal.id, declined.deal.row_version, "prospect", null);
    expect(prospect.deal.stage).toBe("prospect");

    // hard_circle deal WITH live commitments: the deal lead can still edit the open amount.
    const withLive = await hardCircleDeal(h, fund, await insertLp(h), 10 * M);
    const closed = await rpc.close(h, owner, ORG_A, withLive.id, withLive.row_version, 4 * M, 1, requestId());
    const revised = await rpc.move(h, dealLead, ORG_A, withLive.id, closed.deal.row_version, "hard_circle", 9 * M);
    expect(revised.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 9 * M });

    // ...but close / void / release remain manager-only.
    await expectPgFailure(rpc.close(h, dealLead, ORG_A, withLive.id, revised.deal.row_version, M, 2, requestId()), "42501", "FORBIDDEN:");
    await expectPgFailure(rpc.void(h, dealLead, ORG_A, closed.commitment!.id), "42501", "FORBIDDEN:");
    await expectPgFailure(rpc.release(h, dealLead, ORG_A, withLive.id, revised.deal.row_version), "42501", "FORBIDDEN:");
  });

  it("F5. defense in depth: the deals guard trigger itself refuses a non-trusted deal_lead leaving `closed`", async () => {
    const { fund, deal } = await closedDeal();
    const before = await snapshot(deal.id, fund);
    // Table owner session with a deal_lead / owner JWT: NOT trusted (claims present), no role switch,
    // so only the trigger (not the RPC, not grants) can stop the UPDATE.
    const asClaims = (user: string) =>
      h.db.transaction(async (tx) => {
        await tx.exec("RESET ROLE;");
        await tx.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
          [user, JSON.stringify({ sub: user, role: "authenticated" })],
        );
        return tx.query(
          "UPDATE public.deals SET stage = 'hard_circle', open_amount_cents = 5 WHERE id = $1",
          [deal.id],
        );
      });
    await expectPgFailure(asClaims(dealLead), "42501", "FORBIDDEN:");
    await expectPgFailure(asClaims(USERS.outsider), "42501", "FORBIDDEN:");
    expect(await snapshot(deal.id, fund)).toEqual(before);

    expect((await asClaims(owner)).affectedRows).toBe(1); // positive control
  });

  // ---------------------------------------------------------------------------
  // F3: closes enter the ledger only through the close core
  // ---------------------------------------------------------------------------
  const rawInsert = `INSERT INTO public.deal_commitments
      (organization_id, deal_id, fund_id, amount_cents, close_number, closed_on, client_request_id)
    VALUES ($1, $2, $3, $4, 1, '2026-12-09', $5)`;

  it("F3. the reviewer's mismatch (trusted direct insert of 50M on a deal showing 10M open) is REJECTED and changes nothing", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const before = await snapshot(deal.id, fund);

    await expectPgFailure(
      h.queryAsAdmin(rawInsert, [ORG_A, deal.id, fund, 50 * M, requestId()]),
      "42501",
      "IMMUTABLE_ROW:",
    );
    // A wrong flag value does not open the gate either.
    await expectPgFailure(
      h.db.transaction(async (tx) => {
        await tx.exec("RESET ROLE;");
        await tx.exec("SELECT set_config('closebook.pipeline_close_core', 'yes', true)");
        return tx.query(rawInsert, [ORG_A, deal.id, fund, 50 * M, requestId()]);
      }),
      "42501",
      "IMMUTABLE_ROW:",
    );
    expect(await snapshot(deal.id, fund)).toEqual(before);
    expect(before).toMatchObject({ summary: { closed_total_cents: 0, hard_total_cents: 10 * M } });
  });

  it("F3. the close-core flag is reset after the core: a direct insert later in the SAME transaction is rejected", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const before = await snapshot(deal.id, fund);
    await expectPgFailure(
      h.db.transaction(async (tx) => {
        await tx.exec("RESET ROLE;");
        await tx.exec("SELECT set_config('request.jwt.claims', '', true)");
        await tx.query(
          "SELECT private.seed_record_deal_close($1::uuid, $2::uuid, $3::int, $4::bigint, 1::smallint, '2026-12-09', $5::uuid)",
          [ORG_A, deal.id, deal.row_version, 2 * M, requestId()],
        );
        return tx.query(rawInsert.replace("1, '2026-12-09'", "2, '2026-12-09'"), [ORG_A, deal.id, fund, 5 * M, requestId()]);
      }),
      "42501",
      "IMMUTABLE_ROW:",
    );
    // The whole transaction rolled back, including the legitimate seed close.
    expect(await snapshot(deal.id, fund)).toEqual(before);
  });

  it("F3. the seed function runs the SAME core: open reduced, closed up, buckets disjoint, event written, idempotent, cap enforced", async () => {
    const { fund, lp } = await fresh({ targetCents: 40 * M, capCents: 50 * M });
    const deal = await hardCircleDeal(h, fund, lp, 20 * M);
    const req = requestId();

    const first = await seedClose(h, ORG_A, deal.id, deal.row_version, 15 * M, 1, req);
    expect(first.replayed).toBe(false);
    expect(first.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 5 * M });
    expect(first.commitment).toMatchObject({ amount_cents: 15 * M, close_number: 1, voided_at: null });
    const summary = (await rpc.summary(h, owner, ORG_A, fund))!;
    expect(summary).toMatchObject({ soft_total_cents: 0, hard_total_cents: 5 * M, closed_total_cents: 15 * M });
    expect(summary.soft_total_cents + summary.hard_total_cents + summary.closed_total_cents).toBe(20 * M);

    const event = await h.queryAsAdmin<{ event_type: string; from_open: string; to_open: string; commitment_id: string }>(
      `SELECT event_type, from_open_cents::text from_open, to_open_cents::text to_open, commitment_id
       FROM public.deal_stage_events WHERE deal_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [deal.id],
    );
    expect(event.rows[0]).toEqual({
      event_type: "close_recorded",
      from_open: String(20 * M),
      to_open: String(5 * M),
      commitment_id: first.commitment!.id,
    });

    // Idempotent per client_request_id: same call replays, nothing changes.
    const before = await snapshot(deal.id, fund);
    const replay = await seedClose(h, ORG_A, deal.id, deal.row_version, 15 * M, 1, req);
    expect(replay).toMatchObject({ replayed: true, commitment: { id: first.commitment!.id } });
    expect(await snapshot(deal.id, fund)).toEqual(before);

    // Closing the rest takes the deal to `closed` (stage rule shared with the RPC).
    const rest = await seedClose(h, ORG_A, deal.id, first.deal.row_version, 5 * M, 2, requestId());
    expect(rest.deal).toMatchObject({ stage: "closed", open_amount_cents: null });
    expect(await rpc.summary(h, owner, ORG_A, fund)).toMatchObject({ hard_total_cents: 0, closed_total_cents: 20 * M });

    // The hard cap is enforced on the seed path too (20M closed + 31M > 50M), as are the RPC checks.
    const big = await hardCircleDeal(h, fund, await insertLp(h), 40 * M);
    await expectPgFailure(seedClose(h, ORG_A, big.id, big.row_version, 31 * M, 1, requestId()), "P0001", "HARD_CAP_EXCEEDED:");
    await expectPgFailure(seedClose(h, ORG_A, big.id, big.row_version, 41 * M, 1, requestId()), "P0001", "AMOUNT_EXCEEDS_OPEN:");
    await expectPgFailure(seedClose(h, ORG_A, big.id, 99, 1 * M, 1, requestId()), "P0001", "STALE_WRITE:");
    expect((await seedClose(h, ORG_A, big.id, big.row_version, 30 * M, 1, requestId())).deal.open_amount_cents).toBe(10 * M);
  });

  it("F3. only a trusted seed session can execute the seed function (authenticated, anon, service_role, claims-bearing session)", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const before = await snapshot(deal.id, fund);
    const sql = "SELECT private.seed_record_deal_close($1::uuid, $2::uuid, $3::int, $4::bigint, 1::smallint, '2026-12-09', $5::uuid)";
    const args = [ORG_A, deal.id, deal.row_version, M, requestId()];

    for (const user of [owner, admin, dealLead]) {
      await expectPostgresErrorCode(h.queryAsUser(user, sql, args), "42501");
    }
    await expectPostgresErrorCode(h.queryAsAnon(sql, args), "42501");
    await expectPostgresErrorCode(
      h.db.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE service_role;");
        return tx.query(sql, args);
      }),
      "42501",
    );
    // A session that DOES hold EXECUTE (the owner role) but carries a user JWT is not trusted: the body raises.
    await expectPgFailure(
      h.db.transaction(async (tx) => {
        await tx.exec("RESET ROLE;");
        await tx.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
          [owner, JSON.stringify({ sub: owner, role: "authenticated" })],
        );
        return tx.query(sql, args);
      }),
      "42501",
      "FORBIDDEN:",
    );
    expect(await snapshot(deal.id, fund)).toEqual(before);

    // Positive control: the same call from a trusted seed session works.
    expect((await h.queryAsAdmin(sql, args)).rows).toHaveLength(1);
  });

  // ---------------------------------------------------------------------------
  // F4: retry after void
  // ---------------------------------------------------------------------------
  it("F4. the same client_request_id after the commitment was VOIDED replays the voided commitment and changes nothing", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 20 * M);
    const req = requestId();
    const closed = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 5 * M, 1, req);
    expect(closed.commitment!.voided_at).toBeNull();
    const voided = await rpc.void(h, admin, ORG_A, closed.commitment!.id, "Wire never arrived");
    expect(voided.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 20 * M });

    const before = await snapshot(deal.id, fund);
    expect(before).toMatchObject({ summary: { closed_total_cents: 0, hard_total_cents: 20 * M } });

    // The retry may carry the stale version of the first attempt: a replay ignores it.
    const replay = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 5 * M, 1, req);
    expect(replay.replayed).toBe(true);
    expect(replay.commitment).toMatchObject({ id: closed.commitment!.id, amount_cents: 5 * M, void_reason: "Wire never arrived" });
    expect(replay.commitment!.voided_at).not.toBeNull();
    expect(replay.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 20 * M, row_version: voided.deal.row_version });

    // Nothing changed: deal, ledger (no new row, no un-void), events, audits and fund totals.
    expect(await snapshot(deal.id, fund)).toEqual(before);

    // The DTO the UI receives exposes replayed and voidedAt.
    expect(mapPipelineRpcResult(replay)).toMatchObject({
      replayed: true,
      commitment: { id: closed.commitment!.id, voidedAt: expect.any(String), voidReason: "Wire never arrived" },
    });

    // Same request id with different values is still a conflict, voided or not.
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, deal.id, voided.deal.row_version, 4 * M, 1, req),
      "P0001",
      "IDEMPOTENCY_CONFLICT:",
    );
    // A FRESH request id records a new close (positive control for the contract).
    const fresh2 = await rpc.close(h, owner, ORG_A, deal.id, voided.deal.row_version, 5 * M, 1, requestId());
    expect(fresh2.replayed).toBe(false);
    expect(fresh2.commitment!.id).not.toBe(closed.commitment!.id);
    expect(await rpc.summary(h, owner, ORG_A, fund)).toMatchObject({ closed_total_cents: 5 * M, hard_total_cents: 15 * M });
  });
});
