import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
  SEED_ORGS,
  SEED_USERS,
} from "./helpers/pglite-supabase-harness";

describe("Cycle 2 Retry 1: privileges hold under Supabase-style DEFAULT PRIVILEGES (a forgotten REVOKE would fail here)", () => {
  let harness: PGliteSupabaseHarness;

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
  });

  afterAll(async () => {
    await harness.close();
  });

  it("harness sanity: default privileges are really emulated (a new public table is readable by anon until revoked)", async () => {
    const acl = await harness.queryAsAdmin<{ c: string }>(
      "SELECT count(*)::text AS c FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace WHERE n.nspname = 'public'",
    );
    expect(Number(acl.rows[0]?.c)).toBeGreaterThanOrEqual(3);

    await harness.queryAsAdmin("CREATE TABLE public.zz_probe_default_privileges (id INT)");
    const probe = await harness.queryAsAnon("SELECT id FROM public.zz_probe_default_privileges");
    expect(probe.rows).toHaveLength(0);
    await harness.queryAsAdmin("DROP TABLE public.zz_probe_default_privileges");
  });

  it("anon cannot execute any RPC and cannot read any public table", async () => {
    const rpcs = [
      "SELECT public.create_organization_with_owner('Anon Org', 'anon-org', 'USD', NULL)",
      "SELECT public.add_organization_member_by_email(gen_random_uuid(), 'a@b.example', 'external_lp')",
      "SELECT public.accept_organization_invite(gen_random_uuid())",
      "SELECT * FROM public.list_my_pending_invitations()",
      "SELECT public.revoke_organization_invitation(gen_random_uuid(), gen_random_uuid())",
    ];
    for (const sql of rpcs) {
      await expectPostgresErrorCode(harness.queryAsAnon(sql), "42501");
    }

    for (const table of [
      "organizations",
      "organization_members",
      "audit_logs",
      "organization_invitations",
      "funds",
      "lp_institutions",
      "lp_contacts",
    ]) {
      await expectPostgresErrorCode(harness.queryAsAnon(`SELECT * FROM public.${table}`), "42501");
      await expectPostgresErrorCode(
        harness.queryAsAnon(`DELETE FROM public.${table}`),
        "42501",
      );
    }
    await expectPostgresErrorCode(
      harness.queryAsAnon("SELECT private.current_user_org_role($1)", [SEED_ORGS.solstice.id]),
      "42501",
    );
    await expectPostgresErrorCode(harness.queryAsAnon("SELECT * FROM private.invitee_profile()"), "42501");
  });

  it("catalog audit: no PUBLIC/anon EXECUTE on any function in public/private; anon has zero table privileges; RLS enabled everywhere", async () => {
    const leakyFunctions = await harness.queryAsAdmin<{ fn: string }>(
      `SELECT n.nspname || '.' || p.proname AS fn
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname IN ('public', 'private')
         AND (
           p.proacl IS NULL
           OR EXISTS (
             SELECT 1 FROM aclexplode(p.proacl) a
             WHERE a.privilege_type = 'EXECUTE'
               AND (a.grantee = 0 OR a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'anon'))
           )
         )`,
    );
    expect(leakyFunctions.rows).toEqual([]);

    const tables = await harness.queryAsAdmin<{
      relname: string;
      relrowsecurity: boolean;
      anon_any: boolean;
      auth_ins: boolean;
      auth_upd: boolean;
      auth_del: boolean;
      auth_sel: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity,
         (has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('anon', c.oid, 'INSERT')
          OR has_table_privilege('anon', c.oid, 'UPDATE') OR has_table_privilege('anon', c.oid, 'DELETE')) AS anon_any,
         has_table_privilege('authenticated', c.oid, 'INSERT') AS auth_ins,
         has_table_privilege('authenticated', c.oid, 'UPDATE') AS auth_upd,
         has_table_privilege('authenticated', c.oid, 'DELETE') AS auth_del,
         has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_sel
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
       ORDER BY c.relname`,
    );
    const byName = Object.fromEntries(tables.rows.map((r) => [r.relname, r]));
    expect(Object.keys(byName).sort()).toEqual([
      "ai_suggestions",
      "audit_logs",
      "communication_participants",
      "communications",
      "deal_commitments",
      "deal_stage_events",
      "deals",
      "funds",
      "lp_contacts",
      "lp_institutions",
      "lp_portal_access",
      "organization_invitations",
      "organization_members",
      "organizations",
      "sync_connections",
      "vdr_access_logs",
      "vdr_document_versions",
      "vdr_documents",
      "vdr_folders",
      "vdr_permissions",
      "webhook_events",
    ]);
    for (const row of tables.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.anon_any).toBe(false);
    }
    // authenticated: invitations & audit logs are SELECT-only; no INSERT anywhere.
    expect(byName["organization_invitations"]).toMatchObject({ auth_sel: true, auth_ins: false, auth_upd: false, auth_del: false });
    expect(byName["audit_logs"]).toMatchObject({ auth_sel: true, auth_ins: false, auth_upd: false, auth_del: false });
    expect(byName["organization_members"]).toMatchObject({ auth_ins: false });
    expect(byName["organizations"]).toMatchObject({ auth_ins: false });
  });

  it("Cycle 3: CRM tables grant nothing to anon/service_role, column-only writes to authenticated, and no DELETE on funds or institutions", async () => {
    const rows = await harness.queryAsAdmin<{
      relname: string;
      anon_any: boolean;
      service_any: boolean;
      auth_sel: boolean;
      auth_table_ins: boolean;
      auth_table_upd: boolean;
      auth_col_ins: boolean;
      auth_col_upd: boolean;
      auth_del: boolean;
      auth_truncate: boolean;
    }>(
      `SELECT c.relname,
         (has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) AS anon_any,
         (has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) AS service_any,
         has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_sel,
         has_table_privilege('authenticated', c.oid, 'INSERT') AS auth_table_ins,
         has_table_privilege('authenticated', c.oid, 'UPDATE') AS auth_table_upd,
         has_any_column_privilege('authenticated', c.oid, 'INSERT') AS auth_col_ins,
         has_any_column_privilege('authenticated', c.oid, 'UPDATE') AS auth_col_upd,
         has_table_privilege('authenticated', c.oid, 'DELETE') AS auth_del,
         has_table_privilege('authenticated', c.oid, 'TRUNCATE') AS auth_truncate
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('funds', 'lp_institutions', 'lp_contacts')
       ORDER BY c.relname`,
    );
    const common = {
      anon_any: false,
      service_any: false,
      auth_sel: true,
      auth_table_ins: false,
      auth_table_upd: false,
      auth_col_ins: true,
      auth_col_upd: true,
      auth_truncate: false,
    };
    expect(rows.rows).toEqual([
      { relname: "funds", ...common, auth_del: false },
      { relname: "lp_contacts", ...common, auth_del: true },
      { relname: "lp_institutions", ...common, auth_del: false },
    ]);

    const helpers = await harness.queryAsAdmin<{
      proname: string;
      auth_exec: boolean;
      anon_exec: boolean;
      service_exec: boolean;
    }>(
      `SELECT p.proname,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'private'
         AND (p.proname LIKE 'crm\\_%' OR p.proname LIKE 'trg\\_funds%' OR p.proname LIKE 'trg\\_lp%'
           OR p.proname IN ('current_user_org_ids', 'current_user_writable_org_ids', 'is_trusted_seed_session'))
       ORDER BY p.proname`,
    );
    expect(helpers.rows.every((row) => row.anon_exec === false)).toBe(true);
    expect(helpers.rows.filter((row) => row.auth_exec).map((row) => row.proname)).toEqual([
      "current_user_org_ids",
      "current_user_writable_org_ids",
    ]);
    expect(helpers.rows.length).toBeGreaterThanOrEqual(15);
    expect(helpers.rows.filter((row) => row.service_exec).map((row) => row.proname)).toEqual([]);

    for (const table of ["funds", "lp_institutions", "lp_contacts"]) {
      await expectPostgresErrorCode(
        harness.db.transaction(async (tx) => {
          await tx.exec("SET LOCAL ROLE service_role;");
          await tx.exec(`TRUNCATE public.${table} CASCADE`);
        }),
        "42501",
      );
    }
  });

  it("Cycle 7 (F2): service_role holds no privilege on the four Cycle 2 tables or ai_suggestions", async () => {
    const tables = ["ai_suggestions", "audit_logs", "organization_invitations", "organization_members", "organizations"];
    const rows = await harness.queryAsAdmin<{ relname: string; service_any: boolean }>(
      `SELECT c.relname,
         (has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) AS service_any
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) ORDER BY c.relname`,
      [tables],
    );
    expect(rows.rows).toEqual(tables.map((relname) => ({ relname, service_any: false })));
    for (const table of tables) {
      await expectPostgresErrorCode(harness.queryAsServiceRole(`SELECT 1 FROM public.${table}`), "42501");
      await expectPostgresErrorCode(harness.queryAsServiceRole(`DELETE FROM public.${table}`), "42501");
    }
  });

  it("authenticated users can execute the invitee/inviter RPCs but not the private invitee helper or trigger functions", async () => {
    const own = await harness.queryAsUser(
      SEED_USERS.nadia.id,
      "SELECT invitation_id FROM public.list_my_pending_invitations()",
    );
    expect(own.rows).toEqual([]);

    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.nadia.id, "SELECT * FROM private.invitee_profile()"),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.nadia.id, "SELECT private.trg_organization_invitations_before_update()"),
      "42501",
    );
  });
});
