import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  createSyntheticAuthUser,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
  SEED_ORGS,
} from "./helpers/pglite-supabase-harness";
import {
  expectPgFailure,
  hardCircleDeal,
  KESTREL_FUND,
  KESTREL_INSTITUTION,
  KESTREL_ORG,
  M,
  ORG_A,
  RANDOM_ID,
  requestId,
  rpc,
  SANDBOX_FUND,
  SANDBOX_INSTITUTION,
  SANDBOX_ORG,
  seedClose,
  seedPipelineWorld,
  USERS,
  type PipelineWorld,
} from "./helpers/pipeline-fixtures";

/**
 * Role matrix, denied principals, direct-DML lockout, sandbox lock and tenant isolation for the
 * Cycle 4 pipeline. Tenant A = Cobalt Ridge (priya owner, marcus admin, henrik deal_lead,
 * claire external_lp). Tenant B = Kestrel Heritage Office (henrik owner there, plus a B-only admin).
 */
const SUSPENDED_USER = "99999999-9999-4999-8999-999999999901";
const KESTREL_ADMIN = "99999999-9999-4999-8999-999999999902";
const FIXED_REQUEST = "bbbbbbbb-bbbb-4bbb-8bbb-000000000001";

const TABLES = ["deals", "deal_commitments", "deal_stage_events"] as const;

interface Captured {
  code: string;
  message: string;
}

async function capture(operation: Promise<unknown>): Promise<Captured> {
  try {
    await operation;
  } catch (err) {
    const e = err as { code?: unknown; message?: unknown };
    return { code: String(e.code), message: String(e.message) };
  }
  throw new Error("expected the call to fail but it succeeded");
}

describe("Cycle 4 pipeline: roles, denied principals and tenant isolation", () => {
  let h: PGliteSupabaseHarness;
  let w: PipelineWorld;

  // Tenant A data
  let dealA = "";
  let commitmentA = "";
  // Tenant B data
  let dealB = "";
  let commitmentB = "";

  const owner = USERS.owner;
  const admin = USERS.admin;
  const dealLead = USERS.dealLead;
  const externalLp = USERS.externalLp;
  const nonMember = USERS.outsider;

  beforeAll(async () => {
    h = await createPGliteSupabaseHarness();
    w = await seedPipelineWorld(h);
    await createSyntheticAuthUser(h, { id: SUSPENDED_USER, email: "suspended.member@cobaltridge.example" });
    await h.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'suspended')`,
      [ORG_A, SUSPENDED_USER],
    );
    await createSyntheticAuthUser(h, { id: KESTREL_ADMIN, email: "tobias.lindgren@kestrelheritage.example" });
    await h.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, role, status)
       VALUES ($1, $2, 'admin', 'active')`,
      [KESTREL_ORG, KESTREL_ADMIN],
    );

    const a = await hardCircleDeal(h, w.fundId, w.lp.beacon, 20 * M);
    const closeA = await rpc.close(h, owner, ORG_A, a.id, a.row_version, 5 * M, 1, requestId());
    dealA = a.id;
    commitmentA = closeA.commitment!.id;

    const createdB = await rpc.createDeal(h, USERS.kestrelOwner, KESTREL_ORG, KESTREL_FUND, KESTREL_INSTITUTION);
    const hardB = await rpc.move(h, USERS.kestrelOwner, KESTREL_ORG, createdB.deal.id, 1, "hard_circle", 9 * M);
    const closeB = await rpc.close(h, USERS.kestrelOwner, KESTREL_ORG, createdB.deal.id, hardB.deal.row_version, 4 * M, 1, requestId());
    dealB = createdB.deal.id;
    commitmentB = closeB.commitment!.id;
  });

  afterAll(async () => {
    await h.close();
  });

  // Raw SQL for every mutation RPC, so the same call can run as any principal.
  const SQL = {
    create: "SELECT public.create_deal($1::uuid, $2::uuid, $3::uuid)",
    move: "SELECT public.move_deal_stage($1::uuid, $2::uuid, 1, 'engaged', NULL)",
    close: `SELECT public.record_deal_close($1::uuid, $2::uuid, 1, 1000, 1::smallint, '2026-12-09', '${FIXED_REQUEST}')`,
    void: "SELECT public.void_deal_commitment($1::uuid, $2::uuid, 'Entered in error')",
    release: "SELECT public.release_deal_open_amount($1::uuid, $2::uuid, 1)",
  } as const;
  type Name = keyof typeof SQL;
  const NAMES = Object.keys(SQL) as Name[];

  function paramsFor(name: Name, org: string, ids: { fund: string; lp: string; deal: string; commitment: string }): unknown[] {
    switch (name) {
      case "create":
        return [org, ids.fund, ids.lp];
      case "void":
        return [org, ids.commitment];
      default:
        return [org, ids.deal];
    }
  }

  const realA = () => ({ fund: w.fundId, lp: w.lp.harbor, deal: dealA, commitment: commitmentA });
  const randomIds = { fund: RANDOM_ID, lp: RANDOM_ID, deal: RANDOM_ID, commitment: RANDOM_ID };

  async function fingerprint(): Promise<unknown> {
    const r = await h.queryAsAdmin(
      `SELECT
         (SELECT jsonb_agg(jsonb_build_array(id, stage, open_amount_cents, row_version) ORDER BY id) FROM public.deals) AS deals,
         (SELECT jsonb_agg(jsonb_build_array(id, voided_at IS NULL, amount_cents) ORDER BY id) FROM public.deal_commitments) AS commitments,
         (SELECT count(*)::int FROM public.deal_stage_events) AS events,
         (SELECT count(*)::int FROM public.audit_logs) AS audits`,
    );
    return r.rows[0];
  }

  // ---------------------------------------------------------------------------
  // 4. Role matrix
  // ---------------------------------------------------------------------------
  it("4a. deal_lead creates and moves through hard_circle but is FORBIDDEN to close, void or release; owner/admin may", async () => {
    // Positive control: the deal lead can create and move.
    const lp = w.lp.quarry;
    const created = await rpc.createDeal(h, dealLead, ORG_A, w.fund2Id, lp);
    const soft = await rpc.move(h, dealLead, ORG_A, created.deal.id, 1, "soft_circle", 6 * M);
    const hard = await rpc.move(h, dealLead, ORG_A, created.deal.id, soft.deal.row_version, "hard_circle", 6 * M);
    expect(hard.deal).toMatchObject({ stage: "hard_circle", open_amount_cents: 6 * M });
    const declined = await rpc.move(h, dealLead, ORG_A, created.deal.id, hard.deal.row_version, "declined", null);
    const back = await rpc.move(h, dealLead, ORG_A, created.deal.id, declined.deal.row_version, "hard_circle", 6 * M);

    const before = await fingerprint();
    await expectPgFailure(rpc.close(h, dealLead, ORG_A, created.deal.id, back.deal.row_version, M, 1, requestId()), "42501", "FORBIDDEN:");
    await expectPgFailure(rpc.void(h, dealLead, ORG_A, commitmentA), "42501", "FORBIDDEN:");
    await expectPgFailure(rpc.release(h, dealLead, ORG_A, dealA, 1), "42501", "FORBIDDEN:");
    expect(await fingerprint()).toEqual(before);

    // The same calls succeed for admin and owner.
    const closed = await rpc.close(h, admin, ORG_A, created.deal.id, back.deal.row_version, 2 * M, 1, requestId());
    expect(closed.commitment!.amount_cents).toBe(2 * M);
    const voided = await rpc.void(h, owner, ORG_A, closed.commitment!.id);
    expect(voided.deal.open_amount_cents).toBe(6 * M);
    const c2 = await rpc.close(h, owner, ORG_A, created.deal.id, voided.deal.row_version, 3 * M, 1, requestId());
    const released = await rpc.release(h, admin, ORG_A, created.deal.id, c2.deal.row_version);
    expect(released.deal.stage).toBe("closed");
  });

  it("4b. external_lp, suspended, non-member, NULL uid, anon and service_role are denied on every RPC and change nothing", async () => {
    const before = await fingerprint();
    const ids = realA();

    for (const name of NAMES) {
      for (const user of [externalLp, SUSPENDED_USER, nonMember]) {
        await expectPgFailure(h.queryAsUser(user, SQL[name], paramsFor(name, ORG_A, ids)), "42501", "FORBIDDEN:");
      }

      // Authenticated role but no uid at all.
      await expectPgFailure(
        h.db.transaction(async (tx) => {
          await tx.exec("SET LOCAL ROLE authenticated;");
          return tx.query(SQL[name], paramsFor(name, ORG_A, ids));
        }),
        "42501",
        "FORBIDDEN:",
      );

      // anon and service_role hold no EXECUTE: rejected before the function body runs.
      await expectPostgresErrorCode(h.queryAsAnon(SQL[name], paramsFor(name, ORG_A, ids)), "42501");
      await expectPostgresErrorCode(
        h.db.transaction(async (tx) => {
          await tx.exec("SET LOCAL ROLE service_role;");
          return tx.query(SQL[name], paramsFor(name, ORG_A, ids));
        }),
        "42501",
      );
    }
    await expectPostgresErrorCode(
      h.queryAsAnon("SELECT public.fund_pipeline_summary($1::uuid, $2::uuid)", [ORG_A, w.fundId]),
      "42501",
    );
    await expectPostgresErrorCode(
      h.db.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE service_role;");
        return tx.query("SELECT public.fund_pipeline_summary($1::uuid, $2::uuid)", [ORG_A, w.fundId]);
      }),
      "42501",
    );
    expect(await fingerprint()).toEqual(before);

    // Positive control: the same SQL succeeds for an authorized owner (create is the only
    // call that needs no pre-existing state).
    const ok = await h.queryAsUser(owner, SQL.create, [ORG_A, w.fund2Id, w.lp.lantern]);
    expect(ok.rows).toHaveLength(1);
  });

  it("4c. direct INSERT, UPDATE, DELETE and TRUNCATE are denied on all three tables for every role", async () => {
    const principals: { label: string; run: (sql: string) => Promise<unknown> }[] = [
      { label: "owner", run: (sql) => h.queryAsUser(owner, sql) },
      { label: "admin", run: (sql) => h.queryAsUser(admin, sql) },
      { label: "deal_lead", run: (sql) => h.queryAsUser(dealLead, sql) },
      { label: "external_lp", run: (sql) => h.queryAsUser(externalLp, sql) },
      { label: "outsider", run: (sql) => h.queryAsUser(nonMember, sql) },
      { label: "anon", run: (sql) => h.queryAsAnon(sql) },
      {
        label: "service_role",
        run: (sql) =>
          h.db.transaction(async (tx) => {
            await tx.exec("SET LOCAL ROLE service_role;");
            return tx.query(sql);
          }),
      },
    ];
    const statements = [
      `INSERT INTO public.deals (organization_id, fund_id, lp_institution_id) VALUES ('${ORG_A}', '${w.fundId}', '${w.lp.lantern}')`,
      `UPDATE public.deals SET stage = 'declined', open_amount_cents = NULL WHERE id = '${dealA}'`,
      `DELETE FROM public.deals WHERE id = '${dealA}'`,
      `TRUNCATE public.deals CASCADE`,
      `INSERT INTO public.deal_commitments (organization_id, deal_id, fund_id, amount_cents, close_number, closed_on, client_request_id)
         VALUES ('${ORG_A}', '${dealA}', '${w.fundId}', 1, 7, '2026-12-09', '${requestId()}')`,
      `UPDATE public.deal_commitments SET amount_cents = 1 WHERE id = '${commitmentA}'`,
      `UPDATE public.deal_commitments SET voided_at = now(), voided_by = '${owner}', void_reason = 'forged void' WHERE id = '${commitmentA}'`,
      `DELETE FROM public.deal_commitments WHERE id = '${commitmentA}'`,
      `TRUNCATE public.deal_commitments CASCADE`,
      `INSERT INTO public.deal_stage_events (organization_id, deal_id, event_type) VALUES ('${ORG_A}', '${dealA}', 'created')`,
      `UPDATE public.deal_stage_events SET event_type = 'created'`,
      `DELETE FROM public.deal_stage_events`,
      `TRUNCATE public.deal_stage_events CASCADE`,
    ];

    const before = await fingerprint();
    for (const principal of principals) {
      for (const sql of statements) {
        await expectPostgresErrorCode(principal.run(sql), "42501");
      }
    }
    expect(await fingerprint()).toEqual(before);

    // Positive control: SELECT works for the owner on every table (the denials are about writes).
    for (const table of TABLES) {
      const rows = await h.queryAsUser<{ n: number }>(owner, `SELECT count(*)::int AS n FROM public.${table}`);
      expect(rows.rows[0]!.n).toBeGreaterThan(0);
    }
  });

  it("4d. sandbox organizations are locked for every pipeline RPC (a non-member still gets FORBIDDEN, not a sandbox oracle)", async () => {
    // Seed pipeline rows in the sandbox with a trusted seed session (the only allowed writer).
    const dealRow = await h.queryAsAdmin<{ id: string }>(
      "INSERT INTO public.deals (organization_id, fund_id, lp_institution_id) VALUES ($1, $2, $3) RETURNING id",
      [SANDBOX_ORG, SANDBOX_FUND, SANDBOX_INSTITUTION],
    );
    const sandboxDeal = dealRow.rows[0]!.id;
    await h.queryAsAdmin("UPDATE public.deals SET stage = 'hard_circle', open_amount_cents = 6000 WHERE id = $1", [sandboxDeal]);
    // Closes are seeded ONLY through the seed-only close core (a direct INSERT is rejected for every
    // session): 6000 open - 1000 closed = 5000 still open.
    const sandboxVersion = (await h.queryAsAdmin<{ v: number }>("SELECT row_version AS v FROM public.deals WHERE id = $1", [sandboxDeal])).rows[0]!.v;
    const seeded = await seedClose(h, SANDBOX_ORG, sandboxDeal, sandboxVersion, 1000, 1, requestId());
    const sandboxCommitment = seeded.commitment!.id;

    const sandbox = USERS.sandboxOwner;
    const ids = { fund: SANDBOX_FUND, lp: SEED_ORGS.redwoodSandbox.id, deal: sandboxDeal, commitment: sandboxCommitment };
    const before = await fingerprint();
    for (const name of NAMES) {
      await expectPgFailure(
        h.queryAsUser(sandbox, SQL[name], paramsFor(name, SANDBOX_ORG, name === "create" ? { ...ids, lp: SANDBOX_INSTITUTION } : ids)),
        "42501",
        "SANDBOX_LOCKED:",
      );
      // A non-member learns nothing about the sandbox flag.
      await expectPgFailure(
        h.queryAsUser(nonMember, SQL[name], paramsFor(name, SANDBOX_ORG, ids)),
        "42501",
        "FORBIDDEN:",
      );
    }
    expect(await fingerprint()).toEqual(before);

    // Sandbox reads still work.
    const read = await h.queryAsUser<{ n: number }>(sandbox, "SELECT count(*)::int AS n FROM public.deals WHERE organization_id = $1", [SANDBOX_ORG]);
    expect(read.rows[0]!.n).toBe(1);
    expect(await rpc.summary(h, sandbox, SANDBOX_ORG, SANDBOX_FUND)).toMatchObject({ closed_total_cents: 1000, hard_total_cents: 5000 });

    // Guards also lock a non-trusted writer (an authenticated session would be stopped even without the RPC).
    await expectPostgresErrorCode(
      h.db.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE authenticated;");
        await tx.query(
          "SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)",
          [JSON.stringify({ sub: sandbox, role: "authenticated" }), sandbox],
        );
        return tx.query("UPDATE public.deals SET stage = 'declined' WHERE id = $1", [sandboxDeal]);
      }),
      "42501",
    );
  });

  it("4e. authorization runs BEFORE any row lookup: real and random ids give identical errors to every unauthorized caller", async () => {
    // Caller with no usable role in org A -> identical FORBIDDEN for a real or a random id.
    for (const user of [nonMember, externalLp, SUSPENDED_USER, KESTREL_ADMIN]) {
      for (const name of NAMES) {
        const real = await capture(h.queryAsUser(user, SQL[name], paramsFor(name, ORG_A, realA())));
        const random = await capture(h.queryAsUser(user, SQL[name], paramsFor(name, ORG_A, randomIds)));
        expect(real).toEqual(random);
        expect(real.code).toBe("42501");
        expect(real.message).toMatch(/^FORBIDDEN:/);
        expect(real.message).not.toContain(dealA);
      }
    }

    // Deal lead: manager-only RPCs are rejected by role, again identical for real/random ids.
    for (const name of ["close", "void", "release"] as const) {
      const real = await capture(h.queryAsUser(dealLead, SQL[name], paramsFor(name, ORG_A, realA())));
      const random = await capture(h.queryAsUser(dealLead, SQL[name], paramsFor(name, ORG_A, randomIds)));
      expect(real).toEqual(random);
      expect(real.message).toMatch(/^FORBIDDEN:/);
    }

    // A member with the right role: a missing id is NOT_FOUND, and so is another tenant's id.
    const idsB = { fund: KESTREL_FUND, lp: KESTREL_INSTITUTION, deal: dealB, commitment: commitmentB };
    for (const name of NAMES) {
      const foreign = await capture(h.queryAsUser(owner, SQL[name], paramsFor(name, ORG_A, idsB)));
      const random = await capture(h.queryAsUser(owner, SQL[name], paramsFor(name, ORG_A, randomIds)));
      expect(foreign).toEqual(random);
      expect(foreign.code).toBe("P0002");
      expect(foreign.message).toMatch(/^NOT_FOUND:/);
      expect(foreign.message).not.toContain(dealB);
    }
  });

  // ---------------------------------------------------------------------------
  // 5. Tenant isolation
  // ---------------------------------------------------------------------------
  it("5a. each tenant reads only its own deals, commitments, events and summaries", async () => {
    const ids = async (user: string, table: string): Promise<string[]> =>
      (await h.queryAsUser<{ id: string }>(user, `SELECT id FROM public.${table}`)).rows.map((r) => r.id);

    // A-only user (Priya owns Cobalt and Solstice, never Kestrel).
    expect(await ids(owner, "deals")).toContain(dealA);
    expect(await ids(owner, "deals")).not.toContain(dealB);
    expect(await ids(owner, "deal_commitments")).toContain(commitmentA);
    expect(await ids(owner, "deal_commitments")).not.toContain(commitmentB);
    const eventsA = await h.queryAsUser<{ organization_id: string }>(owner, "SELECT organization_id FROM public.deal_stage_events");
    expect(eventsA.rows.length).toBeGreaterThan(0);
    expect(new Set(eventsA.rows.map((r) => r.organization_id))).toEqual(new Set([ORG_A]));

    // B-only admin sees B and nothing of A.
    expect(await ids(KESTREL_ADMIN, "deals")).toEqual([dealB]);
    expect(await ids(KESTREL_ADMIN, "deal_commitments")).toEqual([commitmentB]);
    const eventsB = await h.queryAsUser<{ organization_id: string }>(KESTREL_ADMIN, "SELECT organization_id FROM public.deal_stage_events");
    expect(eventsB.rows.length).toBeGreaterThan(0);
    expect(new Set(eventsB.rows.map((r) => r.organization_id))).toEqual(new Set([KESTREL_ORG]));

    // Explicit org filter on the other tenant returns nothing.
    for (const table of TABLES) {
      const r = await h.queryAsUser(owner, `SELECT id FROM public.${table} WHERE organization_id = $1`, [KESTREL_ORG]);
      expect(r.rows).toEqual([]);
    }

    // Summaries: own fund visible, foreign or unauthorized view is NULL (same as a random fund).
    expect(await rpc.summary(h, owner, ORG_A, w.fundId)).not.toBeNull();
    expect(await rpc.summary(h, KESTREL_ADMIN, KESTREL_ORG, KESTREL_FUND)).toMatchObject({ closed_total_cents: 4 * M });
    expect(await rpc.summary(h, owner, ORG_A, KESTREL_FUND)).toBeNull();
    expect(await rpc.summary(h, owner, KESTREL_ORG, KESTREL_FUND)).toBeNull();
    expect(await rpc.summary(h, KESTREL_ADMIN, KESTREL_ORG, w.fundId)).toBeNull();
    expect(await rpc.summary(h, owner, ORG_A, RANDOM_ID)).toBeNull();
    expect(await rpc.summary(h, externalLp, ORG_A, w.fundId)).toBeNull();
    expect(await rpc.summary(h, SUSPENDED_USER, ORG_A, w.fundId)).toBeNull();
    expect(await rpc.summary(h, nonMember, ORG_A, w.fundId)).toBeNull();
  });

  it("5b. external_lp, suspended, outsider and anon read nothing from the pipeline tables", async () => {
    for (const user of [externalLp, SUSPENDED_USER, nonMember]) {
      for (const table of TABLES) {
        const r = await h.queryAsUser(user, `SELECT id FROM public.${table}`);
        expect(r.rows).toEqual([]);
      }
    }
    for (const table of TABLES) {
      await expectPostgresErrorCode(h.queryAsAnon(`SELECT id FROM public.${table}`), "42501");
    }
    // Positive control: deal_lead and admin do read.
    for (const user of [dealLead, admin, owner]) {
      const r = await h.queryAsUser<{ n: number }>(user, "SELECT count(*)::int AS n FROM public.deals WHERE organization_id = $1", [ORG_A]);
      expect(r.rows[0]!.n).toBeGreaterThan(0);
    }
  });

  it("5c. an A user cannot act on B deals or commitments; a B user cannot act on A's; nothing changes", async () => {
    const before = await fingerprint();

    // A owner, org A, B's ids: NOT_FOUND. A owner, org B: not a member -> FORBIDDEN.
    await expectPgFailure(rpc.move(h, owner, ORG_A, dealB, 1, "engaged", null), "P0002", "NOT_FOUND:");
    await expectPgFailure(rpc.close(h, owner, ORG_A, dealB, 1, M, 1, requestId()), "P0002", "NOT_FOUND:");
    await expectPgFailure(rpc.void(h, owner, ORG_A, commitmentB), "P0002", "NOT_FOUND:");
    await expectPgFailure(rpc.release(h, owner, ORG_A, dealB, 1), "P0002", "NOT_FOUND:");
    await expectPgFailure(rpc.move(h, owner, KESTREL_ORG, dealB, 1, "engaged", null), "42501", "FORBIDDEN:");
    await expectPgFailure(rpc.void(h, owner, KESTREL_ORG, commitmentB), "42501", "FORBIDDEN:");

    // B-only admin the other way round.
    await expectPgFailure(rpc.move(h, KESTREL_ADMIN, KESTREL_ORG, dealA, 1, "engaged", null), "P0002", "NOT_FOUND:");
    await expectPgFailure(rpc.close(h, KESTREL_ADMIN, KESTREL_ORG, dealA, 1, M, 3, requestId()), "P0002", "NOT_FOUND:");
    await expectPgFailure(rpc.void(h, KESTREL_ADMIN, KESTREL_ORG, commitmentA), "P0002", "NOT_FOUND:");
    await expectPgFailure(rpc.release(h, KESTREL_ADMIN, KESTREL_ORG, dealA, 1), "P0002", "NOT_FOUND:");
    await expectPgFailure(rpc.void(h, KESTREL_ADMIN, ORG_A, commitmentA), "42501", "FORBIDDEN:");

    expect(await fingerprint()).toEqual(before);

    // Positive control: each tenant can act on its own rows.
    const dealRow = (await h.queryAsAdmin<{ v: number }>("SELECT row_version AS v FROM public.deals WHERE id = $1", [dealB])).rows[0]!;
    const ownB = await rpc.move(h, KESTREL_ADMIN, KESTREL_ORG, dealB, dealRow.v, "hard_circle", 4 * M);
    expect(ownB.deal.open_amount_cents).toBe(4 * M);
  });

  it("5d. cross-tenant fund and institution ids in create_deal fail identically to random ids", async () => {
    const before = await fingerprint();
    const attempt = (fund: string, lp: string) => capture(h.queryAsUser(owner, SQL.create, [ORG_A, fund, lp]));

    const foreignFund = await attempt(KESTREL_FUND, w.lp.lantern);
    const randomFund = await attempt(RANDOM_ID, w.lp.lantern);
    const foreignLp = await attempt(w.fundId, KESTREL_INSTITUTION);
    const randomLp = await attempt(w.fundId, RANDOM_ID);
    expect(foreignFund).toEqual(randomFund);
    expect(foreignLp).toEqual(randomLp);
    expect(foreignFund).toEqual(foreignLp);
    expect(foreignFund).toMatchObject({ code: "P0002", message: expect.stringMatching(/^NOT_FOUND:/) });

    // Also against B's org as a B-only admin using A's ids.
    const reverse = await capture(h.queryAsUser(KESTREL_ADMIN, SQL.create, [KESTREL_ORG, w.fundId, KESTREL_INSTITUTION]));
    expect(reverse).toEqual(foreignFund);
    expect(await fingerprint()).toEqual(before);

    // Positive control: matching tenant ids succeed.
    const ok = await rpc.createDeal(h, owner, ORG_A, w.fundId, w.lp.lantern);
    expect(ok.deal.organization_id).toBe(ORG_A);
  });

  // ---------------------------------------------------------------------------
  // Catalog audit of the new objects
  // ---------------------------------------------------------------------------
  it("catalog: RLS on, SELECT-only grants, single initPlan-wrapped SELECT policy, RPC EXECUTE only for authenticated", async () => {
    const tables = await h.queryAsAdmin<{
      relname: string;
      rls: boolean;
      anon_any: boolean;
      service_any: boolean;
      auth_sel: boolean;
      auth_write: boolean;
      auth_col_write: boolean;
      auth_truncate: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity AS rls,
         (has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) AS anon_any,
         (has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) AS service_any,
         has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_sel,
         (has_table_privilege('authenticated', c.oid, 'INSERT') OR has_table_privilege('authenticated', c.oid, 'UPDATE')
          OR has_table_privilege('authenticated', c.oid, 'DELETE')) AS auth_write,
         has_any_column_privilege('authenticated', c.oid, 'INSERT, UPDATE') AS auth_col_write,
         has_table_privilege('authenticated', c.oid, 'TRUNCATE') AS auth_truncate
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('deals', 'deal_commitments', 'deal_stage_events')
       ORDER BY c.relname`,
    );
    expect(tables.rows).toEqual(
      ["deal_commitments", "deal_stage_events", "deals"].map((relname) => ({
        relname,
        rls: true,
        anon_any: false,
        service_any: false,
        auth_sel: true,
        auth_write: false,
        auth_col_write: false,
        auth_truncate: false,
      })),
    );

    const policies = await h.queryAsAdmin<{ tablename: string; cmd: string; roles: string; qual: string | null; with_check: string | null }>(
      `SELECT tablename, cmd, roles::text AS roles, qual, with_check FROM pg_policies
       WHERE schemaname = 'public' AND tablename IN ('deals', 'deal_commitments', 'deal_stage_events') ORDER BY tablename`,
    );
    expect(policies.rows).toHaveLength(3);
    for (const p of policies.rows) {
      expect(p).toMatchObject({ cmd: "SELECT", roles: "{authenticated}", with_check: null });
      expect(p.qual).toMatch(/\( ?SELECT auth\.uid\(\)/);
      expect(p.qual).toContain("current_user_org_ids");
    }

    const fns = await h.queryAsAdmin<{
      proname: string;
      secdef: boolean;
      search_path: boolean;
      anon_exec: boolean;
      service_exec: boolean;
      auth_exec: boolean;
      public_exec: boolean;
    }>(
      `SELECT p.proname, p.prosecdef AS secdef,
         EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg ~ '^search_path=("")?$') AS search_path,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
         EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_exec
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN ('create_deal', 'move_deal_stage', 'record_deal_close', 'void_deal_commitment', 'release_deal_open_amount', 'fund_pipeline_summary')
       ORDER BY p.proname`,
    );
    expect(fns.rows.map((r) => r.proname)).toEqual([
      "create_deal",
      "fund_pipeline_summary",
      "move_deal_stage",
      "record_deal_close",
      "release_deal_open_amount",
      "void_deal_commitment",
    ]);
    for (const f of fns.rows) {
      expect(f).toMatchObject({ search_path: true, anon_exec: false, service_exec: false, auth_exec: true, public_exec: false });
      // Mutating RPCs are definers; the summary is an INVOKER so RLS applies.
      expect(f.secdef).toBe(f.proname !== "fund_pipeline_summary");
    }

    const privateFns = await h.queryAsAdmin<{ proname: string; any_exec: boolean }>(
      `SELECT p.proname,
         (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
          OR has_function_privilege('service_role', p.oid, 'EXECUTE')) AS any_exec
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'private'
         AND (p.proname LIKE 'pipeline\\_%' OR p.proname LIKE 'trg\\_deal%' OR p.proname IN ('trg_funds_pipeline_guard', 'trg_lp_institutions_pipeline_guard'))`,
    );
    expect(privateFns.rows.length).toBeGreaterThanOrEqual(11);
    expect(privateFns.rows.filter((r) => r.any_exec)).toEqual([]);
  });

  it("catalog: every foreign key on the pipeline tables is backed by an index, and organization_id leads an index", async () => {
    const unindexed = await h.queryAsAdmin<{ conname: string }>(
      `SELECT c.conname
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE c.contype = 'f' AND n.nspname = 'public'
         AND t.relname IN ('deals', 'deal_commitments', 'deal_stage_events')
         AND NOT EXISTS (
           SELECT 1 FROM pg_index i
           WHERE i.indrelid = c.conrelid
             AND (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)] = c.conkey
         )`,
    );
    expect(unindexed.rows).toEqual([]);

    const fkCount = await h.queryAsAdmin<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
       WHERE c.contype = 'f' AND t.relname IN ('deals', 'deal_commitments', 'deal_stage_events')`,
    );
    expect(fkCount.rows[0]!.n).toBe(8); // 3 organization FKs + 5 composite FKs

    for (const table of TABLES) {
      const lead = await h.queryAsAdmin<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0]
         WHERE t.relname = $1 AND a.attname = 'organization_id'`,
        [table],
      );
      expect(lead.rows[0]!.n).toBeGreaterThan(0);
    }
  });
});
