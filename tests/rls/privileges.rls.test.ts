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

    for (const table of ["organizations", "organization_members", "audit_logs", "organization_invitations"]) {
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
      "audit_logs",
      "organization_invitations",
      "organization_members",
      "organizations",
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
