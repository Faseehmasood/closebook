import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  dealEventTypeSchema,
  dealStageSchema,
  DEAL_COLUMNS,
  DEAL_COMMITMENT_COLUMNS,
  DEAL_STAGE_EVENT_COLUMNS,
  mapDealCommitmentRow,
  mapDealRow,
  mapDealStageEventRow,
  mapFundPipelineSummary,
  mapPipelineRpcResult,
} from "@/lib/schemas/pipeline";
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
  queryAsAdminWithCoreFlag,
  rpc,
  requestId,
  seedPipelineWorld,
  USERS,
  type DealJson,
} from "./helpers/pipeline-fixtures";

/**
 * Cycle 4 money rules, ledger integrity, fund/LP status interplay, hard cap and constraints.
 * Single PGlite connection: concurrency properties are NOT proven here (see BACKEND.md).
 */
describe("Cycle 4 pipeline: money rules and integrity", () => {
  let h: PGliteSupabaseHarness;
  const owner = USERS.owner;
  const admin = USERS.admin;

  beforeAll(async () => {
    h = await createPGliteSupabaseHarness();
    await seedPipelineWorld(h);
  });

  afterAll(async () => {
    await h.close();
  });

  async function fresh(): Promise<{ fund: string; lp: string }> {
    return { fund: await insertFund(h), lp: await insertLp(h) };
  }

  async function dealState(dealId: string): Promise<{ stage: string; open: string | null; version: number }> {
    const r = await h.queryAsAdmin<{ stage: string; open: string | null; version: number }>(
      "SELECT stage::text AS stage, open_amount_cents::text AS open, row_version AS version FROM public.deals WHERE id = $1",
      [dealId],
    );
    return r.rows[0]!;
  }

  async function events(dealId: string): Promise<string[]> {
    const r = await h.queryAsAdmin<{ event_type: string }>(
      "SELECT event_type FROM public.deal_stage_events WHERE deal_id = $1 ORDER BY created_at",
      [dealId],
    );
    return r.rows.map((row) => row.event_type);
  }

  async function ledger(dealId: string): Promise<{ amount: string; close_number: number; live: boolean }[]> {
    const r = await h.queryAsAdmin<{ amount: string; close_number: number; live: boolean }>(
      `SELECT amount_cents::text AS amount, close_number, voided_at IS NULL AS live
       FROM public.deal_commitments WHERE deal_id = $1 ORDER BY close_number, created_at`,
      [dealId],
    );
    return r.rows;
  }

  // ---------------------------------------------------------------------------
  // 1. The Beacon example
  // ---------------------------------------------------------------------------
  it("1. Beacon example: soft 25M -> hard 20M -> close 15M -> close 5M, buckets never double count", async () => {
    const { fund, lp } = await fresh();
    const created = await rpc.createDeal(h, owner, ORG_A, fund, lp);
    expect(created.deal).toMatchObject({ stage: "prospect", open_amount_cents: null, row_version: 1 });

    const sumAt = async () => (await rpc.summary(h, owner, ORG_A, fund))!;
    expect(await sumAt()).toMatchObject({
      soft_total_cents: 0,
      hard_total_cents: 0,
      closed_total_cents: 0,
      deal_counts: { prospect: 1, soft_circle: 0, hard_circle: 0, closed: 0 },
    });

    const soft = await rpc.move(h, owner, ORG_A, created.deal.id, 1, "soft_circle", 25 * M);
    expect(soft.deal).toMatchObject({ stage: "soft_circle", open_amount_cents: 25 * M, row_version: 2 });
    expect(await sumAt()).toMatchObject({ soft_total_cents: 25 * M, hard_total_cents: 0, closed_total_cents: 0 });

    const hard = await rpc.move(h, owner, ORG_A, created.deal.id, 2, "hard_circle", 20 * M);
    expect(hard.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 20 * M, row_version: 3 });
    expect(await sumAt()).toMatchObject({ soft_total_cents: 0, hard_total_cents: 20 * M, closed_total_cents: 0 });

    const close1 = await rpc.close(h, owner, ORG_A, created.deal.id, 3, 15 * M, 1, requestId());
    expect(close1.replayed).toBe(false);
    expect(close1.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 5 * M });
    expect(close1.commitment).toMatchObject({ amount_cents: 15 * M, close_number: 1, voided_at: null });
    const afterClose1 = await sumAt();
    expect(afterClose1).toMatchObject({
      soft_total_cents: 0,
      hard_total_cents: 5 * M,
      closed_total_cents: 15 * M,
      closes: [{ close_number: 1, total_cents: 15 * M, commitment_count: 1 }],
    });
    // Disjoint buckets: 5M open + 15M closed = the 20M indication, never 35M.
    expect(afterClose1.soft_total_cents + afterClose1.hard_total_cents + afterClose1.closed_total_cents).toBe(20 * M);

    const close2 = await rpc.close(h, owner, ORG_A, created.deal.id, close1.deal.row_version, 5 * M, 2, requestId());
    expect(close2.deal).toMatchObject({ stage: "closed", open_amount_cents: null });
    const afterClose2 = await sumAt();
    expect(afterClose2).toMatchObject({
      soft_total_cents: 0,
      hard_total_cents: 0,
      closed_total_cents: 20 * M,
      closes: [
        { close_number: 1, total_cents: 15 * M, commitment_count: 1 },
        { close_number: 2, total_cents: 5 * M, commitment_count: 1 },
      ],
      deal_counts: { closed: 1, hard_circle: 0 },
    });
    expect(await events(created.deal.id)).toEqual([
      "created",
      "stage_changed",
      "stage_changed",
      "close_recorded",
      "close_recorded",
    ]);
  });

  // ---------------------------------------------------------------------------
  // 2. Retry / double click
  // ---------------------------------------------------------------------------
  it("2. retries: same request id replays once, new id on a recorded close number is ALREADY_RECORDED, conflicts and stale writes are rejected", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 20 * M);
    const req = requestId();

    const first = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 5 * M, 1, req);
    expect(first.replayed).toBe(false);
    // Double click: the identical call (even with the now-stale version) returns the stored result.
    const replay = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 5 * M, 1, req);
    expect(replay.replayed).toBe(true);
    expect(replay.commitment!.id).toBe(first.commitment!.id);
    expect(replay.commitment!.amount_cents).toBe(5 * M);
    expect(await ledger(deal.id)).toEqual([{ amount: String(5 * M), close_number: 1, live: true }]);
    expect((await rpc.summary(h, owner, ORG_A, fund))!.closed_total_cents).toBe(5 * M);
    const dealRow = await dealState(deal.id);
    expect(dealRow).toMatchObject({ stage: "hard_circle", open: String(15 * M), version: first.deal.row_version });

    // Same live close number with a NEW request id.
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, deal.id, first.deal.row_version, 5 * M, 1, requestId()),
      "P0001",
      "ALREADY_RECORDED:",
    );
    // Same request id, different values.
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, deal.id, first.deal.row_version, 4 * M, 1, req),
      "P0001",
      "IDEMPOTENCY_CONFLICT:",
    );
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, deal.id, first.deal.row_version, 5 * M, 2, req),
      "P0001",
      "IDEMPOTENCY_CONFLICT:",
    );
    // Stale version on a new request.
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 5 * M, 2, requestId()),
      "P0001",
      "STALE_WRITE:",
    );
    // Nothing above changed the ledger; the correct call still works (positive control).
    expect(await ledger(deal.id)).toHaveLength(1);
    const second = await rpc.close(h, owner, ORG_A, deal.id, first.deal.row_version, 5 * M, 2, requestId());
    expect(second.replayed).toBe(false);
    expect(await ledger(deal.id)).toHaveLength(2);
  });

  // ---------------------------------------------------------------------------
  // 3. Partial close, release, void, history
  // ---------------------------------------------------------------------------
  it("3a. stage rules: soft/hard need an amount, closed is never a target, amount over open is rejected", async () => {
    const { fund, lp } = await fresh();
    const d = (await rpc.createDeal(h, owner, ORG_A, fund, lp)).deal;

    await expectPgFailure(rpc.move(h, owner, ORG_A, d.id, 1, "soft_circle", null), "P0001", "AMOUNT_REQUIRED:");
    await expectPgFailure(rpc.move(h, owner, ORG_A, d.id, 1, "hard_circle", 0), "P0001", "AMOUNT_REQUIRED:");
    await expectPgFailure(rpc.move(h, owner, ORG_A, d.id, 1, "engaged", 5 * M), "22023", "VALIDATION_ERROR:");
    await expectPgFailure(rpc.move(h, owner, ORG_A, d.id, 1, "closed", null), "P0001", "INVALID_TRANSITION:");
    await expectPgFailure(rpc.move(h, owner, ORG_A, d.id, 1, "prospect", null), "P0001", "INVALID_TRANSITION:");
    await expectPgFailure(rpc.move(h, owner, ORG_A, d.id, 99, "engaged", null), "P0001", "STALE_WRITE:");
    // Nothing was written by the rejected calls.
    expect(await dealState(d.id)).toMatchObject({ stage: "prospect", version: 1 });

    const engaged = await rpc.move(h, owner, ORG_A, d.id, 1, "engaged", null);
    expect(engaged.deal.stage).toBe("engaged");

    // close needs hard_circle
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, d.id, engaged.deal.row_version, M, 1, requestId()),
      "P0001",
      "INVALID_TRANSITION:",
    );
    const hard = await rpc.move(h, owner, ORG_A, d.id, engaged.deal.row_version, "hard_circle", 10 * M);
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, d.id, hard.deal.row_version, 10 * M + 1, 1, requestId()),
      "P0001",
      "AMOUNT_EXCEEDS_OPEN:",
    );
    // Exactly the open amount is fine (positive control).
    const closed = await rpc.close(h, owner, ORG_A, d.id, hard.deal.row_version, 10 * M, 1, requestId());
    expect(closed.deal).toMatchObject({ stage: "closed", open_amount_cents: null });

    // A deal without closes moves freely, including hard -> declined which clears the amount.
    const f2 = await fresh();
    const free = await hardCircleDeal(h, f2.fund, f2.lp, 7 * M);
    const declined = await rpc.move(h, owner, ORG_A, free.id, free.row_version, "declined", null);
    expect(declined.deal).toMatchObject({ stage: "declined", open_amount_cents: null });
    const back = await rpc.move(h, owner, ORG_A, free.id, declined.deal.row_version, "engaged", null);
    expect(back.deal.stage).toBe("engaged");
  });

  it("3b. with live closes only hard->hard and closed->hard are allowed; the amount must stay positive", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 20 * M);
    const c1 = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 15 * M, 1, requestId());
    let version = c1.deal.row_version;

    for (const stage of ["prospect", "engaged", "soft_circle", "declined"] as const) {
      await expectPgFailure(
        rpc.move(h, owner, ORG_A, deal.id, version, stage, stage === "soft_circle" ? M : null),
        "P0001",
        "INVALID_TRANSITION:",
      );
    }
    await expectPgFailure(rpc.move(h, owner, ORG_A, deal.id, version, "hard_circle", 0), "P0001", "AMOUNT_REQUIRED:");
    expect((await dealState(deal.id)).stage).toBe("hard_circle");

    // hard -> hard: revise the open amount (positive control).
    const revised = await rpc.move(h, owner, ORG_A, deal.id, version, "hard_circle", 9 * M);
    expect(revised.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 9 * M });
    version = revised.deal.row_version;
    expect((await events(deal.id)).at(-1)).toBe("amount_changed");

    // Release, then closed -> hard_circle for a later close.
    const released = await rpc.release(h, owner, ORG_A, deal.id, version);
    expect(released.deal.stage).toBe("closed");
    const reopened = await rpc.move(h, owner, ORG_A, deal.id, released.deal.row_version, "hard_circle", 4 * M);
    expect(reopened.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 4 * M });
    const c2 = await rpc.close(h, owner, ORG_A, deal.id, reopened.deal.row_version, 4 * M, 2, requestId());
    expect(c2.deal.stage).toBe("closed");
  });

  it("3c. standalone release keeps earlier closes, clears the open amount and closes the deal", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 20 * M);

    // Release needs at least one live close.
    await expectPgFailure(rpc.release(h, owner, ORG_A, deal.id, deal.row_version), "P0001", "INVALID_TRANSITION:");

    const c1 = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 15 * M, 1, requestId());
    await expectPgFailure(rpc.release(h, owner, ORG_A, deal.id, deal.row_version), "P0001", "STALE_WRITE:");

    const released = await rpc.release(h, owner, ORG_A, deal.id, c1.deal.row_version);
    expect(released.deal).toMatchObject({ stage: "closed", open_amount_cents: null });
    expect(await ledger(deal.id)).toEqual([{ amount: String(15 * M), close_number: 1, live: true }]);
    const summary = (await rpc.summary(h, owner, ORG_A, fund))!;
    expect(summary).toMatchObject({ hard_total_cents: 0, closed_total_cents: 15 * M });
    // A closed deal cannot be released again.
    await expectPgFailure(
      rpc.release(h, owner, ORG_A, deal.id, released.deal.row_version),
      "P0001",
      "INVALID_TRANSITION:",
    );
    expect((await events(deal.id)).at(-1)).toBe("released");
  });

  it("3d. void restores the amount to hard_circle, preserves history, and cannot repeat", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 20 * M);
    const c1 = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 15 * M, 1, requestId());
    expect(c1.deal.open_amount_cents).toBe(5 * M);

    // Void while 5M is still open: open becomes 20M again.
    await expectPgFailure(rpc.void(h, owner, ORG_A, c1.commitment!.id, "ab"), "22023", "VALIDATION_ERROR:");
    await expectPgFailure(rpc.void(h, owner, ORG_A, c1.commitment!.id, "x".repeat(301)), "22023", "VALIDATION_ERROR:");
    const voided = await rpc.void(h, admin, ORG_A, c1.commitment!.id, "  Duplicate entry from wire report  ");
    expect(voided.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 20 * M });
    expect(voided.commitment).toMatchObject({ void_reason: "Duplicate entry from wire report" });
    expect(voided.commitment!.voided_at).not.toBeNull();

    // History preserved (row still there, marked void); totals exclude it.
    expect(await ledger(deal.id)).toEqual([{ amount: String(15 * M), close_number: 1, live: false }]);
    expect(await rpc.summary(h, owner, ORG_A, fund)).toMatchObject({ closed_total_cents: 0, hard_total_cents: 20 * M });
    const voidedBy = await h.queryAsAdmin<{ voided_by: string }>(
      "SELECT voided_by FROM public.deal_commitments WHERE id = $1",
      [c1.commitment!.id],
    );
    expect(voidedBy.rows[0]!.voided_by).toBe(admin);

    await expectPgFailure(rpc.void(h, owner, ORG_A, c1.commitment!.id), "P0001", "ALREADY_VOIDED:");

    // The close number is free again after the void.
    const again = await rpc.close(h, owner, ORG_A, deal.id, voided.deal.row_version, 15 * M, 1, requestId());
    expect(again.replayed).toBe(false);
    expect(await ledger(deal.id)).toHaveLength(2);

    // Void of a fully closed deal (open amount NULL) restores just that close.
    const full = await rpc.close(h, owner, ORG_A, deal.id, again.deal.row_version, 5 * M, 2, requestId());
    expect(full.deal).toMatchObject({ stage: "closed", open_amount_cents: null });
    const voidSecond = await rpc.void(h, owner, ORG_A, full.commitment!.id);
    expect(voidSecond.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 5 * M });

    expect(await events(deal.id)).toEqual([
      "created",
      "stage_changed",
      "close_recorded",
      "commitment_voided",
      "close_recorded",
      "close_recorded",
      "commitment_voided",
    ]);
  });

  it("3e. ledger and event rows are append-only for every session, including a trusted admin", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const closed = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 4 * M, 1, requestId());
    const commitmentId = closed.commitment!.id;
    const eventId = (
      await h.queryAsAdmin<{ id: string }>("SELECT id FROM public.deal_stage_events WHERE deal_id = $1 LIMIT 1", [deal.id])
    ).rows[0]!.id;

    const immutable = (sql: string, params: unknown[]) =>
      expectPgFailure(h.queryAsAdmin(sql, params), "42501", "IMMUTABLE_ROW:");
    await immutable("UPDATE public.deal_commitments SET amount_cents = 1 WHERE id = $1", [commitmentId]);
    await immutable("UPDATE public.deal_commitments SET close_number = 9 WHERE id = $1", [commitmentId]);
    await immutable("UPDATE public.deal_commitments SET closed_on = '2020-01-01' WHERE id = $1", [commitmentId]);
    await immutable("UPDATE public.deal_commitments SET created_by = NULL WHERE id = $1", [commitmentId]);
    await immutable("UPDATE public.deal_commitments SET updated_at = now() WHERE id = $1", [commitmentId]); // no-op update
    await immutable("DELETE FROM public.deal_commitments WHERE id = $1", [commitmentId]);
    await immutable("UPDATE public.deal_stage_events SET event_type = 'created' WHERE id = $1", [eventId]);
    await immutable("DELETE FROM public.deal_stage_events WHERE id = $1", [eventId]);
    await expectPgFailure(
      h.queryAsAdmin("DELETE FROM public.deals WHERE id = $1", [deal.id]),
      "42501",
      "IMMUTABLE_ROW:",
    );
    // Void columns must be all-or-none even for a trusted session.
    await expectPostgresErrorCode(
      h.queryAsAdmin("UPDATE public.deal_commitments SET voided_at = now() WHERE id = $1", [commitmentId]),
      "23514",
    );
    // A voided row is final.
    await rpc.void(h, owner, ORG_A, commitmentId);
    await immutable("UPDATE public.deal_commitments SET void_reason = 'Rewritten history' WHERE id = $1", [commitmentId]);

    // Nothing above changed the ledger or its event trail.
    expect(await ledger(deal.id)).toEqual([{ amount: String(4 * M), close_number: 1, live: false }]);
    expect((await events(deal.id)).length).toBe(4);
  });

  // ---------------------------------------------------------------------------
  // 6. Fund / LP status rules
  // ---------------------------------------------------------------------------
  it("6a. create_deal: planning and raising work, closed and archived funds are rejected", async () => {
    const lps = [await insertLp(h), await insertLp(h), await insertLp(h), await insertLp(h)];
    const planning = await insertFund(h, { status: "planning" });
    const raising = await insertFund(h, { status: "raising" });
    const closedFund = await insertFund(h, { status: "closed" });
    const archivedFund = await insertFund(h, { status: "archived" });

    expect((await rpc.createDeal(h, owner, ORG_A, planning, lps[0]!)).deal.stage).toBe("prospect");
    expect((await rpc.createDeal(h, owner, ORG_A, raising, lps[1]!)).deal.stage).toBe("prospect");
    await expectPgFailure(rpc.createDeal(h, owner, ORG_A, closedFund, lps[2]!), "P0001", "FUND_NOT_RAISING:");
    await expectPgFailure(rpc.createDeal(h, owner, ORG_A, archivedFund, lps[3]!), "42501", "ARCHIVED_RECORD:");
    const none = await h.queryAsAdmin<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.deals WHERE fund_id = ANY($1::uuid[])",
      [[closedFund, archivedFund]],
    );
    expect(none.rows[0]!.n).toBe(0);

    // Archived institution.
    const archivedLp = await insertLp(h, { archived: true });
    await expectPgFailure(rpc.createDeal(h, owner, ORG_A, raising, archivedLp), "42501", "ARCHIVED_RECORD:");
  });

  it("6b. closes need a raising fund (not planning, closed or archived)", async () => {
    const { fund: planning, lp } = { fund: await insertFund(h, { status: "planning" }), lp: await insertLp(h) };
    const deal = await hardCircleDeal(h, planning, lp, 5 * M);
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, deal.id, deal.row_version, M, 1, requestId()),
      "P0001",
      "FUND_NOT_RAISING:",
    );
    // Planning allows moves and release-type changes; once raising, the same close succeeds.
    await h.queryAsUser(owner, "UPDATE public.funds SET status = 'raising' WHERE id = $1", [planning]);
    const ok = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, M, 1, requestId());
    expect(ok.replayed).toBe(false);
  });

  it("6c. a closed fund is read-only until reopened: void is rejected, then works after owner/admin reopens it", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const c1 = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 4 * M, 1, requestId());

    // Closing the fund is blocked while 6M is still open on the deal.
    await expectPgFailure(
      h.queryAsUser(owner, "UPDATE public.funds SET status = 'closed' WHERE id = $1", [fund]),
      "P0001",
      "OPEN_PIPELINE: fund",
    );
    expect((await h.queryAsAdmin<{ s: string }>("SELECT status::text s FROM public.funds WHERE id=$1", [fund])).rows[0]!.s).toBe("raising");

    const released = await rpc.release(h, owner, ORG_A, deal.id, c1.deal.row_version);
    await h.queryAsUser(owner, "UPDATE public.funds SET status = 'closed' WHERE id = $1", [fund]);

    await expectPgFailure(rpc.void(h, owner, ORG_A, c1.commitment!.id), "P0001", "FUND_NOT_RAISING:");
    await expectPgFailure(
      rpc.move(h, owner, ORG_A, deal.id, released.deal.row_version, "hard_circle", M),
      "P0001",
      "FUND_NOT_RAISING:",
    );
    await expectPgFailure(
      rpc.release(h, owner, ORG_A, deal.id, released.deal.row_version),
      "P0001",
      "FUND_NOT_RAISING:",
    );
    expect(await ledger(deal.id)).toEqual([{ amount: String(4 * M), close_number: 1, live: true }]);

    // Owner/admin reopens to raising; now the void succeeds and restores the amount.
    await h.queryAsUser(admin, "UPDATE public.funds SET status = 'raising' WHERE id = $1", [fund]);
    const voided = await rpc.void(h, owner, ORG_A, c1.commitment!.id);
    expect(voided.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 4 * M });
  });

  it("6d. closing or archiving a fund is blocked while ANY deal has an open amount, allowed after release/decline", async () => {
    for (const target of ["closed", "archived"] as const) {
      const { fund, lp } = await fresh();
      const lp2 = await insertLp(h);
      const soft = (await rpc.createDeal(h, owner, ORG_A, fund, lp)).deal;
      const softMoved = await rpc.move(h, owner, ORG_A, soft.id, 1, "soft_circle", 3 * M);
      const hard = await hardCircleDeal(h, fund, lp2, 6 * M);

      const tryStatus = () =>
        h.queryAsUser(owner, `UPDATE public.funds SET status = '${target}' WHERE id = $1`, [fund]);
      await expectPgFailure(tryStatus(), "P0001", "OPEN_PIPELINE: fund");

      await rpc.move(h, owner, ORG_A, softMoved.deal.id, softMoved.deal.row_version, "declined", null);
      await expectPgFailure(tryStatus(), "P0001", "OPEN_PIPELINE: fund"); // hard deal still open

      const c1 = await rpc.close(h, owner, ORG_A, hard.id, hard.row_version, 2 * M, 1, requestId());
      await expectPgFailure(tryStatus(), "P0001", "OPEN_PIPELINE: fund"); // 4M still open
      await rpc.release(h, owner, ORG_A, hard.id, c1.deal.row_version);

      const updated = await tryStatus();
      expect(updated.affectedRows).toBe(1);
      const row = await h.queryAsAdmin<{ s: string }>("SELECT status::text s FROM public.funds WHERE id=$1", [fund]);
      expect(row.rows[0]!.s).toBe(target);
    }
  });

  it("6e. archived fund: deals read-only (move/close/void/release), commitments survive, restore re-enables writes", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const c1 = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 10 * M, 1, requestId());
    expect(c1.deal.stage).toBe("closed");

    await h.queryAsUser(owner, "UPDATE public.funds SET status = 'archived' WHERE id = $1", [fund]);

    await expectPgFailure(rpc.move(h, owner, ORG_A, deal.id, c1.deal.row_version, "hard_circle", M), "42501", "ARCHIVED_RECORD:");
    await expectPgFailure(rpc.void(h, owner, ORG_A, c1.commitment!.id), "42501", "ARCHIVED_RECORD:");
    await expectPgFailure(rpc.release(h, owner, ORG_A, deal.id, c1.deal.row_version), "42501", "ARCHIVED_RECORD:");
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, deal.id, c1.deal.row_version, M, 2, requestId()),
      "42501",
      "ARCHIVED_RECORD:",
    );
    // Even a trusted direct write is stopped by the guard triggers.
    await expectPgFailure(
      h.queryAsAdmin("UPDATE public.deals SET stage = 'hard_circle', open_amount_cents = 1 WHERE id = $1", [deal.id]),
      "42501",
      "ARCHIVED_RECORD:",
    );
    // Historical commitments are still readable and counted.
    expect(await ledger(deal.id)).toEqual([{ amount: String(10 * M), close_number: 1, live: true }]);
    expect(await rpc.summary(h, owner, ORG_A, fund)).toMatchObject({ closed_total_cents: 10 * M });

    await h.queryAsUser(owner, "UPDATE public.funds SET status = 'raising' WHERE id = $1", [fund]);
    const reopened = await rpc.move(h, owner, ORG_A, deal.id, c1.deal.row_version, "hard_circle", M);
    expect(reopened.deal.stage).toBe("hard_circle");
  });

  it("6f. archiving an LP is blocked while a deal has an open amount; history survives; archived LP makes deals read-only", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const c1 = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 4 * M, 1, requestId());

    const archiveLp = () => h.queryAsUser(owner, "UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [lp]);
    await expectPgFailure(archiveLp(), "P0001", "OPEN_PIPELINE: institution");

    const released = await rpc.release(h, owner, ORG_A, deal.id, c1.deal.row_version);
    expect((await archiveLp()).affectedRows).toBe(1);

    expect(await ledger(deal.id)).toEqual([{ amount: String(4 * M), close_number: 1, live: true }]);
    await expectPgFailure(rpc.move(h, owner, ORG_A, deal.id, released.deal.row_version, "hard_circle", M), "42501", "ARCHIVED_RECORD:");
    await expectPgFailure(rpc.void(h, owner, ORG_A, c1.commitment!.id), "42501", "ARCHIVED_RECORD:");
    await expectPgFailure(rpc.release(h, owner, ORG_A, deal.id, released.deal.row_version), "42501", "ARCHIVED_RECORD:");

    // Declining a deal with no closes also frees the LP for archiving (positive control).
    const other = await insertLp(h);
    const dealB = await hardCircleDeal(h, fund, other, 2 * M);
    await expectPgFailure(
      h.queryAsUser(owner, "UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [other]),
      "P0001",
      "OPEN_PIPELINE: institution",
    );
    await rpc.move(h, owner, ORG_A, dealB.id, dealB.row_version, "declined", null);
    const ok = await h.queryAsUser(owner, "UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [other]);
    expect(ok.affectedRows).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // 7. Hard cap
  // ---------------------------------------------------------------------------
  it("7a. the cap spans the whole fund: over-cap rejected, exact cap allowed, voiding frees headroom, NULL cap is unlimited", async () => {
    const fund = await insertFund(h, { targetCents: 40 * M, capCents: 50 * M });
    const a = await hardCircleDeal(h, fund, await insertLp(h), 30 * M);
    const b = await hardCircleDeal(h, fund, await insertLp(h), 30 * M);
    const c = await hardCircleDeal(h, fund, await insertLp(h), 10 * M);

    const closeA = await rpc.close(h, owner, ORG_A, a.id, a.row_version, 30 * M, 1, requestId());
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, b.id, b.row_version, 30 * M, 1, requestId()),
      "P0001",
      "HARD_CAP_EXCEEDED:",
    );
    expect((await rpc.summary(h, owner, ORG_A, fund))!.closed_total_cents).toBe(30 * M);
    // Exactly equal to the cap is allowed (30 + 20 = 50).
    const closeB = await rpc.close(h, owner, ORG_A, b.id, b.row_version, 20 * M, 1, requestId());
    expect((await rpc.summary(h, owner, ORG_A, fund))!.closed_total_cents).toBe(50 * M);
    await expectPgFailure(
      rpc.close(h, owner, ORG_A, c.id, c.row_version, 1, 1, requestId()),
      "P0001",
      "HARD_CAP_EXCEEDED:",
    );

    // Voiding A frees 30M of headroom: C can now close.
    await rpc.void(h, owner, ORG_A, closeA.commitment!.id);
    const closeC = await rpc.close(h, owner, ORG_A, c.id, c.row_version, 10 * M, 1, requestId());
    expect(closeC.replayed).toBe(false);
    expect((await rpc.summary(h, owner, ORG_A, fund))!.closed_total_cents).toBe(30 * M);
    expect(closeB.commitment!.amount_cents).toBe(20 * M);

    // NULL cap = no limit (positive control for the checks above).
    const open = await insertFund(h, { targetCents: 40 * M, capCents: null });
    const big = await hardCircleDeal(h, open, await insertLp(h), 900 * M);
    expect((await rpc.close(h, owner, ORG_A, big.id, big.row_version, 900 * M, 1, requestId())).deal.stage).toBe("closed");
  });

  it("7b. lowering the fund hard cap below the live closed total is rejected; equal, higher or NULL is allowed", async () => {
    const fund = await insertFund(h, { targetCents: 40 * M, capCents: 60 * M });
    const deal = await hardCircleDeal(h, fund, await insertLp(h), 50 * M);
    const close = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 50 * M, 1, requestId());

    const setCap = (value: number | null) =>
      h.queryAsUser(owner, "UPDATE public.funds SET hard_cap_cents = $2 WHERE id = $1", [fund, value]);
    await expectPgFailure(setCap(49 * M), "P0001", "HARD_CAP_BELOW_CLOSED:");
    await expectPgFailure(setCap(45 * M), "P0001", "HARD_CAP_BELOW_CLOSED:");
    expect((await setCap(50 * M)).affectedRows).toBe(1); // equal
    expect((await setCap(70 * M)).affectedRows).toBe(1); // raised
    expect((await setCap(null)).affectedRows).toBe(1); // cleared

    // Voided money no longer counts: after the void a lower cap (>= target) is accepted.
    await setCap(60 * M);
    await rpc.void(h, owner, ORG_A, close.commitment!.id);
    expect((await setCap(40 * M)).affectedRows).toBe(1);
  });

  it("7c. the BEFORE INSERT trigger enforces the cap even when the RPC pre-check is bypassed", async () => {
    const fund = await insertFund(h, { targetCents: 40 * M, capCents: 50 * M });
    const lp = await insertLp(h);
    const lp2 = await insertLp(h);
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const dealB = await hardCircleDeal(h, fund, lp2, 10 * M);

    // Direct INSERTs are rejected for every session (see the F3 tests in pipeline-hardening.rls.test.ts and pipeline-isolation.rls.test.ts), so to bypass the RPC pre-check and
    // reach the BEFORE INSERT cap trigger this test sets the transaction-local close-core flag
    // by hand, exactly as private.pipeline_apply_close does around its own INSERT.
    const direct = (dealId: string, amount: number, closeNumber: number) =>
      queryAsAdminWithCoreFlag(
        h,
        `INSERT INTO public.deal_commitments
           (organization_id, deal_id, fund_id, amount_cents, close_number, closed_on, client_request_id)
         VALUES ($1, $2, $3, $4, $5, '2026-12-09', $6) RETURNING id`,
        [ORG_A, dealId, fund, amount, closeNumber, requestId()],
      );

    // Positive control: up to exactly the cap is fine.
    expect((await direct(deal.id, 50 * M, 1)).rows).toHaveLength(1);
    // One more cent, on a DIFFERENT deal of the same fund, is not.
    await expectPgFailure(direct(dealB.id, 1, 1), "P0001", "HARD_CAP_EXCEEDED:");
    // The failed insert left nothing behind.
    expect(await ledger(dealB.id)).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // 8. Constraints, cascade, audit, parity
  // ---------------------------------------------------------------------------
  it("8a. one deal per fund and LP; stage/amount CHECK; amounts: zero, over max, float and overflow", async () => {
    const { fund, lp } = await fresh();
    const deal = (await rpc.createDeal(h, owner, ORG_A, fund, lp)).deal;
    await expectPgFailure(rpc.createDeal(h, owner, ORG_A, fund, lp), "P0001", "DUPLICATE_DEAL:");
    await expectPostgresErrorCode(
      h.queryAsAdmin(
        "INSERT INTO public.deals (organization_id, fund_id, lp_institution_id) VALUES ($1, $2, $3)",
        [ORG_A, fund, lp],
      ),
      "23505",
    );
    // Same LP in another fund is fine (positive control).
    expect((await rpc.createDeal(h, owner, ORG_A, await insertFund(h), lp)).deal.stage).toBe("prospect");

    const setRaw = (stage: string, amount: string | null) =>
      h.queryAsAdmin("UPDATE public.deals SET stage = $2::public.deal_stage, open_amount_cents = $3::bigint WHERE id = $1", [
        deal.id,
        stage,
        amount,
      ]);
    await expectPostgresErrorCode(setRaw("soft_circle", null), "23514");
    await expectPostgresErrorCode(setRaw("hard_circle", "0"), "23514");
    await expectPostgresErrorCode(setRaw("hard_circle", "-0"), "23514");
    await expectPostgresErrorCode(setRaw("hard_circle", "-5"), "23514");
    await expectPostgresErrorCode(setRaw("hard_circle", "9007199254740992"), "23514");
    await expectPostgresErrorCode(setRaw("prospect", "5"), "23514");
    await expectPostgresErrorCode(setRaw("closed", "5"), "23514");
    await expectPostgresErrorCode(setRaw("declined", "1"), "23514");
    await expectPostgresErrorCode(setRaw("hard_circle", "1.5"), "22P02");
    await expectPostgresErrorCode(setRaw("hard_circle", "9223372036854775808"), "22003");
    // Boundaries are accepted (positive control): 1 cent and 2^53 - 1.
    expect((await setRaw("soft_circle", "1")).affectedRows).toBe(1);
    expect((await setRaw("hard_circle", "9007199254740991")).affectedRows).toBe(1);

    // The same limits through the RPC.
    const f = await fresh();
    const d2 = (await rpc.createDeal(h, owner, ORG_A, f.fund, f.lp)).deal;
    await expectPgFailure(rpc.move(h, owner, ORG_A, d2.id, 1, "soft_circle", 9007199254740992), "22023", "VALIDATION_ERROR:");
    await expectPostgresErrorCode(
      h.queryAsUser(owner, "SELECT public.move_deal_stage($1::uuid,$2::uuid,1,'soft_circle','1.5'::bigint)", [ORG_A, d2.id]),
      "22P02",
    );
  });

  it("8b. commitment limits: amount, close number, date, request id uniqueness", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    // Table-level constraints sit BELOW the close core; direct INSERTs are otherwise rejected for
    // every session (see the F3 tests in pipeline-hardening.rls.test.ts and pipeline-isolation.rls.test.ts), so the transaction-local close-core flag is set by hand here.
    const insert = (amount: string, closeNumber: number, closedOn: string, req: string) =>
      queryAsAdminWithCoreFlag(
        h,
        `INSERT INTO public.deal_commitments
           (organization_id, deal_id, fund_id, amount_cents, close_number, closed_on, client_request_id)
         VALUES ($1, $2, $3, $4::bigint, $5, $6::date, $7)`,
        [ORG_A, deal.id, fund, amount, closeNumber, closedOn, req],
      );
    await expectPostgresErrorCode(insert("0", 1, "2026-12-09", requestId()), "23514");
    await expectPostgresErrorCode(insert("-1", 1, "2026-12-09", requestId()), "23514");
    await expectPostgresErrorCode(insert("9007199254740992", 1, "2026-12-09", requestId()), "23514");
    await expectPostgresErrorCode(insert("1", 0, "2026-12-09", requestId()), "23514");
    await expectPostgresErrorCode(insert("1", 21, "2026-12-09", requestId()), "23514");
    await expectPostgresErrorCode(insert("1", 1, "1980-01-01", requestId()), "23514");
    await expectPostgresErrorCode(insert("1", 1, "2026-02-30", requestId()), "22008");

    // RPC parameter limits (authorization first, then validation).
    for (const [amount, closeNumber] of [
      [0, 1],
      [-1, 1],
      [9007199254740992, 1],
      [1, 0],
      [1, 21],
    ] as const) {
      await expectPgFailure(
        rpc.close(h, owner, ORG_A, deal.id, deal.row_version, amount, closeNumber, requestId()),
        "22023",
        "VALIDATION_ERROR:",
      );
    }

    // Unique live close number and unique request id at the table level.
    const req = requestId();
    await insert("1", 1, "2026-12-09", req);
    await expectPostgresErrorCode(insert("2", 1, "2026-12-09", requestId()), "23505");
    await expectPostgresErrorCode(insert("2", 2, "2026-12-09", req), "23505");
    expect((await insert("2", 2, "2026-12-09", requestId())).affectedRows).toBe(1);
  });

  it("8c. composite foreign keys: a fund with deals cannot be deleted, cross-tenant parents are rejected", async () => {
    const { fund, lp } = await fresh();
    await rpc.createDeal(h, owner, ORG_A, fund, lp);
    await expectPostgresErrorCode(h.queryAsAdmin("DELETE FROM public.funds WHERE id = $1", [fund]), "23503");
    await expectPostgresErrorCode(h.queryAsAdmin("DELETE FROM public.lp_institutions WHERE id = $1", [lp]), "23503");

    // A deal pairing this org with another tenant's fund/LP violates the composite FK.
    await expectPostgresErrorCode(
      h.queryAsAdmin(
        "INSERT INTO public.deals (organization_id, fund_id, lp_institution_id) VALUES ($1, $2, $3)",
        [ORG_A, "66666666-6666-4666-8666-000000000301", await insertLp(h)],
      ),
      "23503",
    );
    await expectPostgresErrorCode(
      h.queryAsAdmin(
        "INSERT INTO public.deals (organization_id, fund_id, lp_institution_id) VALUES ($1, $2, $3)",
        [ORG_A, await insertFund(h), "77777777-7777-4777-8777-000000000301"],
      ),
      "23503",
    );
  });

  it("8d. organization cascade delete succeeds with pipeline data and removes every pipeline row", async () => {
    const orgId = "22222222-2222-4222-8222-2222222222f1";
    await h.queryAsAdmin(
      "INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by) VALUES ($1, 'Ember Ridge Capital', 'ember-ridge-capital', 'USD', false, $2)",
      [orgId, owner],
    );
    await h.queryAsAdmin(
      "INSERT INTO public.organization_members (organization_id, user_id, email, role, status) VALUES ($1, $2, 'priya.nair@solsticemunicipal.example', 'owner', 'active')",
      [orgId, owner],
    );
    const fund = await insertFund(h, { org: orgId, name: "QA Cascade Fund I" });
    const lp = await insertLp(h, { org: orgId, name: "Cascade Test Endowment" });
    const deal = (await rpc.createDeal(h, owner, orgId, fund, lp)).deal;
    const hard = await rpc.move(h, owner, orgId, deal.id, 1, "hard_circle", 8 * M);
    const closed = await rpc.close(h, owner, orgId, deal.id, hard.deal.row_version, 3 * M, 1, requestId());
    await rpc.void(h, owner, orgId, closed.commitment!.id);

    const counts = (): Promise<{ d: number; c: number; e: number; a: number }> =>
      h
        .queryAsAdmin<{ d: number; c: number; e: number; a: number }>(
          `SELECT (SELECT count(*)::int FROM public.deals WHERE organization_id = $1) d,
                  (SELECT count(*)::int FROM public.deal_commitments WHERE organization_id = $1) c,
                  (SELECT count(*)::int FROM public.deal_stage_events WHERE organization_id = $1) e,
                  (SELECT count(*)::int FROM public.audit_logs WHERE organization_id = $1 AND entity_type = 'deal') a`,
          [orgId],
        )
        .then((r) => r.rows[0]!);
    expect(await counts()).toEqual({ d: 1, c: 1, e: 4, a: 4 });

    await h.queryAsAdmin("DELETE FROM public.organizations WHERE id = $1", [orgId]);
    expect(await counts()).toEqual({ d: 0, c: 0, e: 0, a: 0 });
  });

  it("8e. audit rows mirror every event and hold only ids and stage names (no amounts, no names)", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 12_345_678_900);
    const c1 = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 2_222_222_222, 1, requestId());
    await rpc.void(h, owner, ORG_A, c1.commitment!.id);
    const d2 = await hardCircleDeal(h, fund, await insertLp(h), 4_000_000_000);
    const c2 = await rpc.close(h, owner, ORG_A, d2.id, d2.row_version, 1_000_000_000, 1, requestId());
    await rpc.release(h, owner, ORG_A, d2.id, c2.deal.row_version);

    const audit = await h.queryAsAdmin<{ action: string; actor_user_id: string | null; metadata: Record<string, unknown> }>(
      `SELECT action, actor_user_id, metadata FROM public.audit_logs
       WHERE entity_type = 'deal' AND entity_id = ANY($1::uuid[]) ORDER BY created_at`,
      [[deal.id, d2.id]],
    );
    const evt = await h.queryAsAdmin<{ n: number }>(
      "SELECT count(*)::int n FROM public.deal_stage_events WHERE deal_id = ANY($1::uuid[])",
      [[deal.id, d2.id]],
    );
    expect(audit.rows).toHaveLength(evt.rows[0]!.n);
    expect(new Set(audit.rows.map((r) => r.action))).toEqual(
      new Set(["deal.created", "deal.stage_changed", "deal.close_recorded", "deal.commitment_voided", "deal.released"]),
    );
    expect(audit.rows.every((r) => r.actor_user_id === owner)).toBe(true);

    const allowedKeys = new Set(["deal_id", "fund_id", "event_id", "commitment_id", "from_stage", "to_stage"]);
    for (const row of audit.rows) {
      expect(Object.keys(row.metadata).every((key) => allowedKeys.has(key))).toBe(true);
    }
    const dump = JSON.stringify(audit.rows);
    for (const forbidden of ["12345678900", "2222222222", "4000000000", "1000000000", "Beacon", "Fictitious", "QA Test Fund", "amount", "cents"]) {
      expect(dump).not.toContain(forbidden);
    }
  });

  it("8f. enum parity: Zod stage and event enums equal the database definitions", async () => {
    const stages = await h.queryAsAdmin<{ label: string }>(
      "SELECT unnest(enum_range(NULL::public.deal_stage))::text AS label",
    );
    expect(stages.rows.map((r) => r.label)).toEqual([...dealStageSchema.options]);

    const check = await h.queryAsAdmin<{ def: string }>(
      "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'deal_stage_events_type_chk'",
    );
    const labels = [...check.rows[0]!.def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect([...labels].sort()).toEqual([...dealEventTypeSchema.options].sort());
  });

  it("8g. row and RPC schemas accept what the database returns", async () => {
    const { fund, lp } = await fresh();
    const deal = await hardCircleDeal(h, fund, lp, 10 * M);
    const closed = await rpc.close(h, owner, ORG_A, deal.id, deal.row_version, 4 * M, 1, requestId());
    expect(mapPipelineRpcResult(closed)).not.toBeNull();
    expect(mapPipelineRpcResult({ ...closed, deal: { ...closed.deal, stage: "bogus" } })).toBeNull();
    expect(mapFundPipelineSummary(await rpc.summary(h, owner, ORG_A, fund))).toMatchObject({
      closedTotalCents: 4 * M,
      hardTotalCents: 6 * M,
    });
    expect(mapFundPipelineSummary(null)).toBeNull();

    for (const [table, columns, map] of [
      ["deals", DEAL_COLUMNS, mapDealRow],
      ["deal_commitments", DEAL_COMMITMENT_COLUMNS, mapDealCommitmentRow],
      ["deal_stage_events", DEAL_STAGE_EVENT_COLUMNS, mapDealStageEventRow],
    ] as const) {
      // to_json mirrors PostgREST: bigint as number, timestamptz with offset, date as text.
      const result = await h.queryAsAdmin<{ row: unknown }>(
        `SELECT to_json(t) AS row FROM (SELECT ${columns} FROM public.${table}) t`,
      );
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.rows.filter((r) => map(r.row) === null)).toEqual([]);
    }
  });

  it("8h. every state change appends exactly one event with from/to stage and open amounts", async () => {
    const { fund, lp } = await fresh();
    const created = (await rpc.createDeal(h, owner, ORG_A, fund, lp)).deal as DealJson;
    const soft = await rpc.move(h, owner, ORG_A, created.id, 1, "soft_circle", 5 * M);
    const hard = await rpc.move(h, owner, ORG_A, created.id, soft.deal.row_version, "hard_circle", 4 * M);
    const closed = await rpc.close(h, owner, ORG_A, created.id, hard.deal.row_version, 4 * M, 1, requestId());
    const rows = await h.queryAsAdmin<{
      event_type: string;
      from_stage: string | null;
      to_stage: string | null;
      from_open: string | null;
      to_open: string | null;
      commitment_id: string | null;
      actor_user_id: string;
    }>(
      `SELECT event_type, from_stage::text, to_stage::text, from_open_cents::text AS from_open,
              to_open_cents::text AS to_open, commitment_id, actor_user_id
       FROM public.deal_stage_events WHERE deal_id = $1 ORDER BY created_at`,
      [created.id],
    );
    expect(rows.rows.map(({ commitment_id, actor_user_id, ...rest }) => ({ ...rest, hasCommitment: commitment_id !== null, actor: actor_user_id }))).toEqual([
      { event_type: "created", from_stage: null, to_stage: "prospect", from_open: null, to_open: null, hasCommitment: false, actor: owner },
      { event_type: "stage_changed", from_stage: "prospect", to_stage: "soft_circle", from_open: null, to_open: String(5 * M), hasCommitment: false, actor: owner },
      { event_type: "stage_changed", from_stage: "soft_circle", to_stage: "hard_circle", from_open: String(5 * M), to_open: String(4 * M), hasCommitment: false, actor: owner },
      { event_type: "close_recorded", from_stage: "hard_circle", to_stage: "closed", from_open: String(4 * M), to_open: null, hasCommitment: true, actor: owner },
    ]);
    expect(closed.commitment!.id).toBe(
      (await h.queryAsAdmin<{ commitment_id: string }>("SELECT commitment_id FROM public.deal_stage_events WHERE event_type = 'close_recorded' AND deal_id = $1", [created.id])).rows[0]!.commitment_id,
    );
  });
});
