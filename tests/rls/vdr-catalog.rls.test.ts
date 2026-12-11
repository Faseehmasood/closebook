import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPGliteSupabaseHarness, type PGliteSupabaseHarness } from "./helpers/pglite-supabase-harness";

/** Cycle 5 catalog checks: RLS, grants, policies, FK index coverage and function privileges. */
const TABLES = [
  "lp_portal_access",
  "vdr_access_logs",
  "vdr_document_versions",
  "vdr_documents",
  "vdr_folders",
  "vdr_permissions",
];

const AUTHENTICATED_RPCS = [
  "archive_vdr_document",
  "archive_vdr_folder",
  "authorize_vdr_access",
  "authorize_vdr_discard",
  "begin_vdr_replacement",
  "begin_vdr_upload",
  "create_vdr_folder",
  "finalize_vdr_upload",
  "grant_lp_portal_access",
  "list_lp_shared_vdr_documents",
  "rename_vdr_folder",
  "revoke_lp_portal_access",
  "revoke_vdr_permission",
  "set_vdr_document_internal_only",
  "share_vdr_document",
];
const SERVICE_RPCS = ["finalize_vdr_discard", "record_vdr_sign_result"];

describe("Cycle 5 VDR catalog", () => {
  let h: PGliteSupabaseHarness;

  beforeAll(async () => {
    h = await createPGliteSupabaseHarness();
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  it("tables: RLS on, authenticated SELECT only, nothing for anon / service_role", async () => {
    const rows = await h.queryAsAdmin<Record<string, unknown>>(
      `SELECT c.relname, c.relrowsecurity AS rls,
         (has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) AS anon_any,
         (has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) AS service_any,
         has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_sel,
         (has_table_privilege('authenticated', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
          OR has_any_column_privilege('authenticated', c.oid, 'INSERT, UPDATE')) AS auth_write
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
       ORDER BY c.relname`,
      [TABLES],
    );
    expect(rows.rows).toEqual(
      TABLES.map((relname) => ({ relname, rls: true, anon_any: false, service_any: false, auth_sel: true, auth_write: false })),
    );
  });

  it("policies: one SELECT policy per table for authenticated, with the initPlan uid subselect", async () => {
    const policies = await h.queryAsAdmin<{ tablename: string; cmd: string; roles: string; qual: string; with_check: string | null }>(
      `SELECT tablename, cmd, roles::text AS roles, qual, with_check FROM pg_policies
       WHERE schemaname = 'public' AND tablename = ANY($1::text[]) ORDER BY tablename`,
      [TABLES],
    );
    expect(policies.rows.map((p) => p.tablename)).toEqual(TABLES);
    for (const p of policies.rows) {
      expect(p).toMatchObject({ cmd: "SELECT", roles: "{authenticated}", with_check: null });
      expect(p.qual).toMatch(/\( ?SELECT auth\.uid\(\)/);
      expect(p.qual).toContain("current_user_org_ids");
      expect(p.qual).not.toContain("external_lp");
    }
  });

  it("every foreign key is backed by an index, and organization_id leads an index on every table", async () => {
    const unindexed = await h.queryAsAdmin<{ conname: string }>(
      `SELECT c.conname
       FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
       WHERE c.contype = 'f' AND t.relname = ANY($1::text[])
         AND NOT EXISTS (
           SELECT 1 FROM pg_index i
           WHERE i.indrelid = c.conrelid
             AND (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)] = c.conkey
         )`,
      [TABLES],
    );
    expect(unindexed.rows).toEqual([]);

    const fkCount = await h.queryAsAdmin<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
       WHERE c.contype = 'f' AND t.relname = ANY($1::text[])`,
      [TABLES],
    );
    // 6 organization FKs + 11 composite FKs.
    expect(fkCount.rows[0]!.n).toBe(17);

    const triggers = await h.queryAsAdmin<{ tgname: string; relname: string }>(
      `SELECT t.tgname, c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
       WHERE NOT t.tgisinternal AND (t.tgname LIKE '%vdr%' OR c.relname = ANY($1::text[]))
       ORDER BY c.relname, t.tgname`,
      [TABLES],
    );
    expect(triggers.rows).toEqual([
      { relname: "funds", tgname: "trg_45_vdr_revoke" },
      { relname: "lp_institutions", tgname: "trg_45_vdr_revoke" },
      { relname: "lp_portal_access", tgname: "trg_10_guard" },
      { relname: "lp_portal_access", tgname: "trg_40_audit" },
      { relname: "organization_members", tgname: "trg_organization_members_vdr_revoke" },
      { relname: "vdr_access_logs", tgname: "trg_10_guard" },
      { relname: "vdr_document_versions", tgname: "trg_10_guard" },
      { relname: "vdr_document_versions", tgname: "trg_40_audit" },
      { relname: "vdr_documents", tgname: "trg_10_guard" },
      { relname: "vdr_documents", tgname: "trg_40_audit" },
      { relname: "vdr_folders", tgname: "trg_10_guard" },
      { relname: "vdr_folders", tgname: "trg_40_audit" },
      { relname: "vdr_permissions", tgname: "trg_10_guard" },
      { relname: "vdr_permissions", tgname: "trg_40_audit" },
    ]);
  });

  it("public RPCs: definer, empty search_path; user RPCs to authenticated only, writers to service_role only", async () => {
    const fns = await h.queryAsAdmin<{
      proname: string;
      secdef: boolean;
      search_path: boolean;
      public_exec: boolean;
      anon_exec: boolean;
      auth_exec: boolean;
      service_exec: boolean;
    }>(
      `SELECT p.proname, p.prosecdef AS secdef,
         EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg ~ '^search_path=("")?$') AS search_path,
         EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_exec,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = ANY($1::text[])
       ORDER BY p.proname`,
      [[...AUTHENTICATED_RPCS, ...SERVICE_RPCS]],
    );
    expect(fns.rows.map((f) => f.proname)).toEqual([...AUTHENTICATED_RPCS, ...SERVICE_RPCS].sort());
    for (const f of fns.rows) {
      const service = SERVICE_RPCS.includes(f.proname);
      expect(f, f.proname).toEqual({
        proname: f.proname,
        secdef: true,
        search_path: true,
        public_exec: false,
        anon_exec: false,
        auth_exec: !service,
        service_exec: service,
      });
    }
  });

  it("private VDR helpers: empty search_path; only the storage policy helper is executable (by authenticated)", async () => {
    const fns = await h.queryAsAdmin<{ proname: string; search_path: boolean; anon: boolean; auth: boolean; service: boolean }>(
      `SELECT p.proname,
         EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg ~ '^search_path=("")?$') AS search_path,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'private' AND (p.proname LIKE '%vdr%' OR p.proname LIKE 'trg\\_lp\\_portal%')`,
    );
    expect(fns.rows.length).toBeGreaterThanOrEqual(25);
    for (const f of fns.rows) {
      expect(f.search_path, f.proname).toBe(true);
      expect(f.anon, f.proname).toBe(false);
      expect(f.service, f.proname).toBe(false);
    }
    expect(fns.rows.filter((f) => f.auth).map((f) => f.proname)).toEqual(["vdr_can_insert_object"]);
  });

  it("the migration never changes storage.objects ownership or RLS (the harness set them)", async () => {
    const migration = await import("node:fs").then((fs) =>
      fs.readFileSync("supabase/migrations/20261210000001_vdr.sql", "utf8"),
    );
    expect(migration).not.toMatch(/ALTER\s+TABLE\s+storage\.objects/i);
    expect(migration).not.toMatch(/OWNER\s+TO/i);
    expect(migration).not.toMatch(/service_role_key|SUPABASE_SERVICE_ROLE_KEY/i);
  });
});
