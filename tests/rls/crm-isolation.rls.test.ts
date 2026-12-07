import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COBALT_ORG,
  createPGliteSupabaseHarness,
  createSyntheticAuthUser,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
  SEED_ORGS,
  SEED_USERS,
  seedCobaltRidgeOrg,
} from "./helpers/pglite-supabase-harness";

/**
 * Tenant / role isolation for the Cycle 3 CRM tables.
 * Tenant A = Cobalt Ridge (non-sandbox): priya owner, marcus admin, henrik deal_lead,
 * claire external_lp. Tenant B = Kestrel (non-sandbox) or Redwood (sandbox).
 */
const SUSPENDED_USER = "99999999-9999-4999-8999-999999999901";
const KESTREL_INSTITUTION = "77777777-7777-4777-8777-000000000301";
const KESTREL_PRIMARY_CONTACT = "88888888-8888-4888-8888-000000000301";
const KESTREL_FUND = "66666666-6666-4666-8666-000000000301";
const KESTREL_ARCHIVED_INSTITUTION = "77777777-7777-4777-8777-000000000307";
const REDWOOD_INSTITUTION = "77777777-7777-4777-8777-000000000101";
const REDWOOD_FUND = "66666666-6666-4666-8666-000000000101";
const TABLES = ["funds", "lp_institutions", "lp_contacts"] as const;

interface PgFailure {
  code: string;
  message: string;
}

describe("Cycle 3 CRM: tenant and role isolation", () => {
  let harness: PGliteSupabaseHarness;
  let fundId = "";
  let institutionId = "";
  let contactId = "";

  const priya = SEED_USERS.priya.id;
  const marcus = SEED_USERS.marcus.id;
  const dealLead = SEED_USERS.henrik.id;
  const externalLp = SEED_USERS.claire.id;
  const outsider = SEED_USERS.nadia.id;

  const insertFund = `INSERT INTO public.funds (organization_id, name, strategy, currency, target_size_cents)
    VALUES ($1, $2, 'buyout', 'USD', 1000) RETURNING id`;
  const insertInstitution = `INSERT INTO public.lp_institutions (organization_id, name, institution_type)
    VALUES ($1, $2, 'endowment') RETURNING id`;
  const insertContact = `INSERT INTO public.lp_contacts (organization_id, lp_institution_id, full_name, is_primary)
    VALUES ($1, $2, $3, $4) RETURNING id`;

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
    await seedCobaltRidgeOrg(harness);
    await createSyntheticAuthUser(harness, {
      id: SUSPENDED_USER,
      email: "suspended.member@cobaltridge.example",
    });
    await harness.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'suspended')`,
      [COBALT_ORG.id, SUSPENDED_USER],
    );

    const fund = await harness.queryAsUser<{ id: string }>(priya, insertFund, [
      COBALT_ORG.id,
      "Cobalt Ridge Fund I",
    ]);
    fundId = fund.rows[0]!.id;
    const institution = await harness.queryAsUser<{ id: string }>(priya, insertInstitution, [
      COBALT_ORG.id,
      "Borealis University Endowment",
    ]);
    institutionId = institution.rows[0]!.id;
    const contact = await harness.queryAsUser<{ id: string }>(priya, insertContact, [
      COBALT_ORG.id,
      institutionId,
      "Avery Stone",
      true,
    ]);
    contactId = contact.rows[0]!.id;
  });

  afterAll(async () => {
    await harness.close();
  });

  async function failureOf(operation: Promise<unknown>): Promise<PgFailure> {
    try {
      await operation;
    } catch (error) {
      const pg = error as PgFailure;
      return { code: pg.code, message: pg.message };
    }
    throw new Error("Expected the statement to fail");
  }

  /** Runs one statement under a role with temporary grants/policies, then rolls everything back. */
  async function runRolledBack(
    setupSql: string,
    role: string,
    claims: string,
    sql: string,
    params: unknown[] = [],
  ): Promise<{ failure: PgFailure | null; affected: number }> {
    const rollback = new Error("rollback");
    let outcome: { failure: PgFailure | null; affected: number } = { failure: null, affected: 0 };
    await harness.db
      .transaction(async (tx) => {
        await tx.exec(setupSql);
        await tx.exec(`SET LOCAL ROLE ${role};`);
        await tx.query("SELECT set_config('request.jwt.claim.sub', '', true)");
        await tx.query("SELECT set_config('request.jwt.claims', $1, true)", [claims]);
        try {
          const result = await tx.query(sql, params);
          outcome = { failure: null, affected: result.affectedRows ?? result.rows.length };
        } catch (error) {
          const pg = error as PgFailure;
          outcome = { failure: { code: pg.code, message: pg.message }, affected: 0 };
        }
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    return outcome;
  }

  async function snapshot(organizationId: string): Promise<unknown> {
    const rows = await harness.queryAsAdmin(
      `SELECT
         (SELECT jsonb_agg(jsonb_build_array(id, row_version, updated_by, is_primary) ORDER BY id)
            FROM public.lp_contacts WHERE organization_id = $1) AS contacts,
         (SELECT jsonb_agg(jsonb_build_array(id, row_version, updated_by) ORDER BY id)
            FROM public.lp_institutions WHERE organization_id = $1) AS institutions,
         (SELECT count(*)::int FROM public.audit_logs WHERE organization_id = $1) AS audit_count`,
      [organizationId],
    );
    return rows.rows[0];
  }

  it("positive control: owner, admin and deal_lead read; deal_lead creates and edits LPs and contacts with server-set fields", async () => {
    for (const user of [priya, marcus, dealLead]) {
      for (const table of TABLES) {
        const result = await harness.queryAsUser(
          user,
          `SELECT id FROM public.${table} WHERE organization_id = $1`,
          [COBALT_ORG.id],
        );
        expect(result.rows.length).toBeGreaterThan(0);
      }
    }

    const created = await harness.queryAsUser<{ id: string; created_by: string; row_version: number }>(
      dealLead,
      `INSERT INTO public.lp_institutions (organization_id, name, institution_type)
       VALUES ($1, 'Kinglet Family Office', 'family_office') RETURNING id, created_by, row_version`,
      [COBALT_ORG.id],
    );
    expect(created.rows[0]).toMatchObject({ created_by: dealLead, row_version: 1 });
    const updated = await harness.queryAsUser<{ row_version: number; updated_by: string }>(
      dealLead,
      "UPDATE public.lp_institutions SET country_code = 'US' WHERE id = $1 RETURNING row_version, updated_by",
      [created.rows[0]!.id],
    );
    expect(updated.rows[0]).toEqual({ row_version: 2, updated_by: dealLead });

    const contact = await harness.queryAsUser<{ id: string }>(dealLead, insertContact, [
      COBALT_ORG.id,
      created.rows[0]!.id,
      "Rowan Pike",
      false,
    ]);
    const edited = await harness.queryAsUser(
      dealLead,
      "UPDATE public.lp_contacts SET title = 'Principal' WHERE id = $1 RETURNING id",
      [contact.rows[0]!.id],
    );
    expect(edited.rows).toHaveLength(1);
  });

  it("1. deal_lead cannot insert, update or upsert funds, archive anything, delete contacts or delete institutions", async () => {
    await expectPostgresErrorCode(
      harness.queryAsUser(dealLead, insertFund, [COBALT_ORG.id, "Deal Lead Fund"]),
      "42501",
    );
    const update = await harness.queryAsUser(
      dealLead,
      "UPDATE public.funds SET name = 'Hijacked' WHERE id = $1 RETURNING id",
      [fundId],
    );
    expect(update.rows).toHaveLength(0);
    await expectPostgresErrorCode(
      harness.queryAsUser(
        dealLead,
        `INSERT INTO public.funds (organization_id, name, strategy, currency, target_size_cents)
         VALUES ($1, 'Cobalt Ridge Fund I', 'buyout', 'USD', 5)
         ON CONFLICT (organization_id, name_key) DO UPDATE SET target_size_cents = 5`,
        [COBALT_ORG.id],
      ),
      "42501",
    );

    for (const [table, id] of [
      ["lp_institutions", institutionId],
      ["lp_contacts", contactId],
    ] as const) {
      const failure = await failureOf(
        harness.queryAsUser(dealLead, `UPDATE public.${table} SET archived_at = now() WHERE id = $1`, [id]),
      );
      expect(failure.code).toBe("42501");
      expect(failure.message).toMatch(/^FORBIDDEN:/);
    }

    const deleted = await harness.queryAsUser(
      dealLead,
      "DELETE FROM public.lp_contacts WHERE id = $1 RETURNING id",
      [contactId],
    );
    expect(deleted.rows).toHaveLength(0);

    // No DELETE grant exists for institutions or funds, for any role.
    for (const user of [dealLead, priya]) {
      await expectPostgresErrorCode(
        harness.queryAsUser(user, "DELETE FROM public.lp_institutions WHERE id = $1", [institutionId]),
        "42501",
      );
      await expectPostgresErrorCode(
        harness.queryAsUser(user, "DELETE FROM public.funds WHERE id = $1", [fundId]),
        "42501",
      );
    }

    const intact = await harness.queryAsAdmin<{ name: string; target: number }>(
      "SELECT name, target_size_cents::int AS target FROM public.funds WHERE id = $1",
      [fundId],
    );
    expect(intact.rows[0]).toEqual({ name: "Cobalt Ridge Fund I", target: 1000 });
  });

  it("2. external_lp, suspended, non-member and anon see zero rows and cannot write any CRM table", async () => {
    const before = await snapshot(COBALT_ORG.id);

    for (const user of [externalLp, SUSPENDED_USER, outsider]) {
      for (const table of TABLES) {
        const result = await harness.queryAsUser(
          user,
          `SELECT id FROM public.${table} WHERE organization_id = $1`,
          [COBALT_ORG.id],
        );
        expect(result.rows).toHaveLength(0);
      }
      await expectPostgresErrorCode(
        harness.queryAsUser(user, insertFund, [COBALT_ORG.id, "Intruder Fund"]),
        "42501",
      );
      await expectPostgresErrorCode(
        harness.queryAsUser(user, insertInstitution, [COBALT_ORG.id, "Intruder LP"]),
        "42501",
      );
      await expectPostgresErrorCode(
        harness.queryAsUser(user, insertContact, [COBALT_ORG.id, institutionId, "Intruder", false]),
        "42501",
      );
      for (const sql of [
        "UPDATE public.funds SET name = 'Intruder' WHERE organization_id = $1 RETURNING id",
        "UPDATE public.lp_institutions SET name = 'Intruder' WHERE organization_id = $1 RETURNING id",
        "UPDATE public.lp_contacts SET full_name = 'Intruder' WHERE organization_id = $1 RETURNING id",
        "DELETE FROM public.lp_contacts WHERE organization_id = $1 RETURNING id",
      ]) {
        const result = await harness.queryAsUser(user, sql, [COBALT_ORG.id]);
        expect(result.rows).toHaveLength(0);
      }
    }

    for (const table of TABLES) {
      await expectPostgresErrorCode(harness.queryAsAnon(`SELECT id FROM public.${table}`), "42501");
    }
    await expectPostgresErrorCode(
      harness.queryAsAnon(insertInstitution, [COBALT_ORG.id, "Anon LP"]),
      "42501",
    );
    await expectPostgresErrorCode(harness.queryAsAnon("UPDATE public.funds SET name = 'x'"), "42501");
    await expectPostgresErrorCode(harness.queryAsAnon("DELETE FROM public.lp_contacts"), "42501");

    expect(await snapshot(COBALT_ORG.id)).toEqual(before);
  });

  it("cross-tenant: tenant A owner cannot read, update, delete or insert tenant B records", async () => {
    const before = await snapshot(SEED_ORGS.kestrel.id);
    for (const [table, id] of [
      ["funds", KESTREL_FUND],
      ["lp_institutions", KESTREL_INSTITUTION],
      ["lp_contacts", KESTREL_PRIMARY_CONTACT],
    ] as const) {
      const read = await harness.queryAsUser(priya, `SELECT id FROM public.${table} WHERE id = $1`, [id]);
      expect(read.rows).toHaveLength(0);
    }
    for (const sql of [
      `UPDATE public.funds SET name = 'x' WHERE id = '${KESTREL_FUND}' RETURNING id`,
      `UPDATE public.lp_institutions SET name = 'x' WHERE id = '${KESTREL_INSTITUTION}' RETURNING id`,
      `UPDATE public.lp_contacts SET full_name = 'x' WHERE id = '${KESTREL_PRIMARY_CONTACT}' RETURNING id`,
      `DELETE FROM public.lp_contacts WHERE id = '${KESTREL_PRIMARY_CONTACT}' RETURNING id`,
    ]) {
      expect((await harness.queryAsUser(priya, sql)).rows).toHaveLength(0);
    }
    await expectPostgresErrorCode(
      harness.queryAsUser(priya, insertInstitution, [SEED_ORGS.kestrel.id, "Cross Tenant LP"]),
      "42501",
    );
    expect(await snapshot(SEED_ORGS.kestrel.id)).toEqual(before);
  });

  it("3. own org + foreign institution + is_primary=true fails on the FK and leaves the foreign tenant untouched", async () => {
    for (const [foreignOrg, foreignInstitution] of [
      [SEED_ORGS.kestrel.id, KESTREL_INSTITUTION],
      [SEED_ORGS.redwoodSandbox.id, REDWOOD_INSTITUTION],
    ] as const) {
      const before = await snapshot(foreignOrg);
      const failure = await failureOf(
        harness.queryAsUser(priya, insertContact, [COBALT_ORG.id, foreignInstitution, "Probe", true]),
      );
      expect(failure.code).toBe("23503");
      expect(failure.message).not.toContain("SANDBOX_LOCKED");
      expect(failure.message).not.toContain("ARCHIVED_RECORD");
      expect(await snapshot(foreignOrg)).toEqual(before);
    }
  });

  it("4. foreign sandbox and foreign non-sandbox inserts fail with an identical code and message", async () => {
    const cases: Array<[string, (org: string, institution: string) => unknown[]]> = [
      [insertFund, (org) => [org, "Oracle Probe Fund"]],
      [insertInstitution, (org) => [org, "Oracle Probe LP"]],
      [insertContact, (org, institution) => [org, institution, "Oracle Probe", true]],
    ];
    for (const [sql, params] of cases) {
      const sandbox = await failureOf(
        harness.queryAsUser(outsider, sql, params(SEED_ORGS.redwoodSandbox.id, REDWOOD_INSTITUTION)),
      );
      const live = await failureOf(
        harness.queryAsUser(outsider, sql, params(SEED_ORGS.kestrel.id, KESTREL_INSTITUTION)),
      );
      expect(sandbox.code).toBe("42501");
      expect(sandbox).toEqual(live);
      expect(sandbox.message).not.toContain("SANDBOX");
    }
  });

  it("sandbox members get SANDBOX_LOCKED on insert/update and silently delete nothing", async () => {
    const elena = SEED_USERS.elena.id;
    for (const operation of [
      harness.queryAsUser(elena, insertFund, [SEED_ORGS.redwoodSandbox.id, "Sandbox Write"]),
      harness.queryAsUser(elena, insertInstitution, [SEED_ORGS.redwoodSandbox.id, "Sandbox Write"]),
      harness.queryAsUser(elena, insertContact, [SEED_ORGS.redwoodSandbox.id, REDWOOD_INSTITUTION, "X", true]),
      harness.queryAsUser(elena, "UPDATE public.funds SET name = 'Sandbox' WHERE id = $1", [REDWOOD_FUND]),
      harness.queryAsUser(elena, "UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [
        REDWOOD_INSTITUTION,
      ]),
    ]) {
      const failure = await failureOf(operation);
      expect(failure.code).toBe("42501");
      expect(failure.message).toMatch(/^SANDBOX_LOCKED:/);
    }
    const deleted = await harness.queryAsUser(
      elena,
      "DELETE FROM public.lp_contacts WHERE organization_id = $1 RETURNING id",
      [SEED_ORGS.redwoodSandbox.id],
    );
    expect(deleted.rows).toHaveLength(0);
    // Reads stay available in the sandbox.
    const reads = await harness.queryAsUser(
      elena,
      "SELECT id FROM public.lp_institutions WHERE organization_id = $1",
      [SEED_ORGS.redwoodSandbox.id],
    );
    expect(reads.rows).toHaveLength(29);
  });

  it("5. NULL-uid callers: the sandbox guard stops non-authenticated roles; RLS rejects authenticated ones", async () => {
    const openGrants = `
      GRANT USAGE ON SCHEMA public TO service_role;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.funds, public.lp_institutions, public.lp_contacts TO service_role;
    `;
    const writes: Array<[string, unknown[]]> = [
      [insertFund, [SEED_ORGS.redwoodSandbox.id, "Null Uid Fund"]],
      [insertInstitution, [SEED_ORGS.redwoodSandbox.id, "Null Uid LP"]],
      [insertContact, [SEED_ORGS.redwoodSandbox.id, REDWOOD_INSTITUTION, "Null Uid", false]],
      ["UPDATE public.funds SET name = 'Null Uid' WHERE id = $1", [REDWOOD_FUND]],
      ["DELETE FROM public.lp_contacts WHERE organization_id = $1", [SEED_ORGS.redwoodSandbox.id]],
    ];

    // service_role emulation: JWT claims present, no sub, BYPASSRLS.
    for (const [sql, params] of writes) {
      const result = await runRolledBack(openGrants, "service_role", '{"role":"service_role"}', sql, params);
      expect(result.failure?.code).toBe("42501");
      expect(result.failure?.message).toMatch(/^SANDBOX_LOCKED:/);
    }
    // Role-switched callers WITHOUT any claims are not "trusted" either.
    for (const [sql, params] of writes) {
      const result = await runRolledBack(openGrants, "service_role", "", sql, params);
      expect(result.failure?.message).toMatch(/^SANDBOX_LOCKED:/);
    }
    // `authenticated` with no sub is left to RLS: no sandbox flag read and no parent lock, so a
    // sandbox org, a live org and a live ARCHIVED institution are indistinguishable.
    const targets: Array<[string, string]> = [
      [SEED_ORGS.redwoodSandbox.id, REDWOOD_INSTITUTION],
      [SEED_ORGS.kestrel.id, KESTREL_INSTITUTION],
      [SEED_ORGS.kestrel.id, KESTREL_ARCHIVED_INSTITUTION],
    ];
    const noSubInserts: Array<[string, string, (org: string, institution: string) => unknown[]]> = [
      ["funds", insertFund, (org) => [org, "No Sub Fund"]],
      ["lp_institutions", insertInstitution, (org) => [org, "No Sub LP"]],
      ["lp_contacts", insertContact, (org, institution) => [org, institution, "No Sub", true]],
    ];
    for (const claims of ["", '{"role":"authenticated"}']) {
      for (const [table, sql, buildParams] of noSubInserts) {
        for (const [org, institution] of targets) {
          const result = await runRolledBack("SELECT 1", "authenticated", claims, sql, buildParams(org, institution));
          expect(result.failure).toEqual({
            code: "42501",
            message: `new row violates row-level security policy for table "${table}"`,
          });
        }
      }
    }

    // Control: the same opened grants do allow a non-sandbox write, so the rejections come from the guard.
    const live = await runRolledBack(openGrants, "service_role", '{"role":"service_role"}', insertFund, [
      SEED_ORGS.kestrel.id,
      "Control Fund",
    ]);
    expect(live.failure).toBeNull();

    // Without temporary grants, role-switched writes fail on privileges (incl. TRUNCATE).
    for (const sql of [
      "SELECT id FROM public.funds",
      "UPDATE public.funds SET name = 'x'",
      "DELETE FROM public.lp_contacts",
      "TRUNCATE public.funds, public.lp_institutions, public.lp_contacts",
    ]) {
      const result = await runRolledBack("SELECT 1", "service_role", "", sql);
      expect(result.failure?.code).toBe("42501");
    }

    // The trusted seed path (direct postgres session, no JWT) can write the sandbox.
    const seedPath = await harness.queryAsAdmin<{ id: string }>(insertInstitution, [
      SEED_ORGS.redwoodSandbox.id,
      "Trusted Seed LP",
    ]);
    expect(seedPath.rows).toHaveLength(1);
    // ...but a postgres session that carries JWT claims is not trusted.
    const claimed = await runRolledBack("SELECT 1", "postgres", '{"role":"service_role"}', insertInstitution, [
      SEED_ORGS.redwoodSandbox.id,
      "Claimed Postgres LP",
    ]);
    expect(claimed.failure?.message).toMatch(/^SANDBOX_LOCKED:/);
    await harness.queryAsAdmin("DELETE FROM public.lp_institutions WHERE id = $1", [seedPath.rows[0]!.id]);
  });

  it("6. archive attempts by a caller with a NULL role raise instead of slipping through", async () => {
    const open = `
      GRANT SELECT, UPDATE ON public.funds, public.lp_institutions, public.lp_contacts TO service_role;
      CREATE POLICY zz_open_i ON public.lp_institutions TO authenticated USING (true) WITH CHECK (true);
      CREATE POLICY zz_open_c ON public.lp_contacts TO authenticated USING (true) WITH CHECK (true);
      CREATE POLICY zz_open_f ON public.funds TO authenticated USING (true) WITH CHECK (true);
    `;
    const attempts: Array<[string, string]> = [
      ["UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", institutionId],
      ["UPDATE public.lp_contacts SET archived_at = now() WHERE id = $1", contactId],
      ["UPDATE public.funds SET status = 'archived' WHERE id = $1", fundId],
    ];
    for (const [sql, id] of attempts) {
      const service = await runRolledBack(open, "service_role", '{"role":"service_role"}', sql, [id]);
      expect(service.failure?.message).toMatch(/^FORBIDDEN:/);

      const nonMember = await runRolledBack(
        open,
        "authenticated",
        JSON.stringify({ sub: outsider, role: "authenticated" }),
        sql,
        [id],
      );
      expect(nonMember.failure?.code).toBe("42501");
      expect(nonMember.failure?.message).toMatch(/^FORBIDDEN:/);
    }
  });

  it("deal_lead cannot restore an archived institution, contact or fund", async () => {
    const created = async (sql: string, params: unknown[]): Promise<string> =>
      (await harness.queryAsUser<{ id: string }>(priya, sql, params)).rows[0]!.id;

    const archivedInstitution = await created(insertInstitution, [COBALT_ORG.id, "Restore Guard LP"]);
    // The archived contact sits under an ACTIVE institution, so only the role check can reject it.
    const activeInstitution = await created(insertInstitution, [COBALT_ORG.id, "Restore Guard Parent LP"]);
    const archivedContact = await created(insertContact, [
      COBALT_ORG.id,
      activeInstitution,
      "Restore Guard Contact",
      false,
    ]);
    const archivedFund = await created(insertFund, [COBALT_ORG.id, "Restore Guard Fund"]);

    const targets = [
      ["lp_institutions", "archived_at = now()", "archived_at = NULL", archivedInstitution],
      ["lp_contacts", "archived_at = now()", "archived_at = NULL", archivedContact],
      ["funds", "status = 'archived'", "status = 'raising'", archivedFund],
    ] as const;
    const readRow = async (table: string, id: string): Promise<unknown> =>
      (
        await harness.queryAsAdmin<{ row: unknown }>(
          `SELECT to_jsonb(t) AS row FROM public.${table} t WHERE id = $1`,
          [id],
        )
      ).rows[0]!.row;

    for (const [table, archive, restore, id] of targets) {
      await harness.queryAsUser(priya, `UPDATE public.${table} SET ${archive} WHERE id = $1`, [id]);
      const before = await readRow(table, id);
      const attempt = harness.queryAsUser(
        dealLead,
        `UPDATE public.${table} SET ${restore} WHERE id = $1 RETURNING id`,
        [id],
      );

      if (table === "funds") {
        // deal_lead has no UPDATE policy on funds: the row is filtered out before any trigger.
        expect((await attempt).rows).toHaveLength(0);
      } else {
        const failure = await failureOf(attempt);
        expect(failure.code).toBe("42501");
        expect(failure.message).toMatch(/^FORBIDDEN:/);
      }
      expect(await readRow(table, id)).toEqual(before);

      // Control: the identical statement succeeds for the owner.
      const restored = await harness.queryAsUser(
        priya,
        `UPDATE public.${table} SET ${restore} WHERE id = $1 RETURNING id`,
        [id],
      );
      expect(restored.rows).toHaveLength(1);
    }
  });

  it("admins can archive and restore, and delete contacts", async () => {
    const institution = await harness.queryAsUser<{ id: string }>(marcus, insertInstitution, [
      COBALT_ORG.id,
      "Admin Lifecycle LP",
    ]);
    const id = institution.rows[0]!.id;
    const contact = await harness.queryAsUser<{ id: string }>(marcus, insertContact, [
      COBALT_ORG.id,
      id,
      "Delete Me",
      false,
    ]);
    const archived = await harness.queryAsUser<{ archived_by: string }>(
      marcus,
      "UPDATE public.lp_institutions SET archived_at = '2001-01-01T00:00:00Z' WHERE id = $1 RETURNING archived_by",
      [id],
    );
    expect(archived.rows[0]?.archived_by).toBe(marcus);
    // Delete stays allowed to owner/admin under an archived institution.
    const deleted = await harness.queryAsUser(
      marcus,
      "DELETE FROM public.lp_contacts WHERE id = $1 RETURNING id",
      [contact.rows[0]!.id],
    );
    expect(deleted.rows).toHaveLength(1);
    const restored = await harness.queryAsUser<{ archived_at: string | null; archived_by: string | null }>(
      marcus,
      "UPDATE public.lp_institutions SET archived_at = NULL WHERE id = $1 RETURNING archived_at, archived_by",
      [id],
    );
    expect(restored.rows[0]).toEqual({ archived_at: null, archived_by: null });

    const audit = await harness.queryAsAdmin<{ action: string }>(
      `SELECT action FROM public.audit_logs WHERE entity_id = ANY($1::uuid[]) ORDER BY action`,
      [[id, contact.rows[0]!.id]],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      "lp_contact.created",
      "lp_contact.deleted",
      "lp_institution.archived",
      "lp_institution.created",
      "lp_institution.unarchived",
    ]);
  });
});
