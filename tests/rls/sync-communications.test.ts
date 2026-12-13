import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
} from "./helpers/pglite-supabase-harness";
import { RANDOM_ID, SANDBOX_ORG, USERS } from "./helpers/pipeline-fixtures";
import {
  adminWithCoreFlag,
  at,
  CIPHERTEXT,
  CIPHERTEXT_2,
  createConnection,
  deletion,
  disableConnection,
  EMAIL,
  getKey,
  ingest,
  insertContact,
  IV,
  KEK_CHECK,
  KEK_CHECK_2,
  meeting,
  ORG_A,
  ORG_B,
  retireConnections,
  rotateKey,
  seedSyncWorld,
  type SyncEvent,
  type SyncWorld,
  timeline,
  visibleRows,
} from "./helpers/sync-fixtures";
import { pgError } from "./helpers/vdr-fixtures";

const TABLES = ["communication_participants", "communications", "sync_connections", "webhook_events"];
const DATA_TABLES = ["communications", "communication_participants", "webhook_events"];

let h: PGliteSupabaseHarness;
let w: SyncWorld;

beforeAll(async () => {
  h = await createPGliteSupabaseHarness();
  w = await seedSyncWorld(h);
}, 120_000);

afterAll(async () => {
  await h.close();
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await h.queryAsAdmin<T>(sql, params)).rows;
}

async function count(table: string, where = "true", params: unknown[] = []): Promise<number> {
  const r = await rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params);
  return r[0]!.n;
}

/** Every column of one communication (by provider id) plus the row version marker `xmin`. */
async function commRow(connection: string, providerId: string): Promise<Record<string, unknown>> {
  const r = await rows(
    "SELECT *, xmin::text AS row_xmin FROM public.communications WHERE connection_id = $1 AND provider_communication_id = $2",
    [connection, providerId],
  );
  expect(r).toHaveLength(1);
  return r[0]!;
}

async function participants(communication: string): Promise<Record<string, unknown>[]> {
  return rows(
    "SELECT * FROM public.communication_participants WHERE communication_id = $1 ORDER BY position",
    [communication],
  );
}

describe("privileges, policies and indexes", () => {
  it("RLS is on; authenticated only SELECTs the three data tables; anon and service_role hold nothing", async () => {
    const r = await rows(
      `SELECT c.relname, c.relrowsecurity AS rls,
         (has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) AS anon_any,
         (has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) AS service_any,
         has_any_column_privilege('authenticated', c.oid, 'SELECT') AS auth_sel,
         (has_table_privilege('authenticated', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('authenticated', c.oid, 'INSERT, UPDATE, REFERENCES')) AS auth_write
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) ORDER BY c.relname`,
      [TABLES],
    );
    expect(r).toEqual(
      TABLES.map((relname) => ({
        relname,
        rls: true,
        anon_any: false,
        service_any: false,
        auth_sel: relname !== "sync_connections",
        auth_write: false,
      })),
    );
  });

  it("policies are SELECT-only for authenticated, with the initPlan uid subselect", async () => {
    const policies = await rows<{ policyname: string; cmd: string; roles: string; qual: string; with_check: string | null }>(
      `SELECT policyname, cmd, roles::text AS roles, qual, with_check FROM pg_policies
       WHERE schemaname = 'public' AND tablename = ANY($1::text[]) ORDER BY policyname`,
      [TABLES],
    );
    expect(policies.map((p) => p.policyname)).toEqual([
      "communication_participants_select_deal_lead",
      "communication_participants_select_owner_admin",
      "communications_select_deal_lead",
      "communications_select_owner_admin",
      "webhook_events_select_owner_admin",
    ]);
    for (const p of policies) {
      expect(p).toMatchObject({ cmd: "SELECT", roles: "{authenticated}", with_check: null });
      expect(p.qual).toMatch(/\( ?SELECT auth\.uid\(\)/);
      expect(p.qual).toContain("current_user_org_ids");
      expect(p.qual).not.toContain("external_lp");
    }
  });

  it("every foreign key is indexed, and the matching index on lp_contacts exists", async () => {
    const unindexed = await rows(
      `SELECT c.conname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
       WHERE c.contype = 'f' AND t.relname = ANY($1::text[])
         AND NOT EXISTS (
           SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid
             AND (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)] = c.conkey
         )`,
      [TABLES],
    );
    expect(unindexed).toEqual([]);
    expect(await count("pg_indexes", "indexname = 'idx_lp_contacts_org_email_active'")).toBe(1);
  });

  // PGlite's database collation is already "C", so only the definition can show the pin.
  it("the event-id tie-break is pinned to the C collation", async () => {
    const [fn] = await rows<{ src: string }>(
      "SELECT prosrc AS src FROM pg_proc WHERE proname = 'ingest_sync_event'",
    );
    expect(fn!.src).toContain('v_event_id COLLATE "C" > v_comm.last_provider_event_id COLLATE "C"');
  });

  it("the delivery ledger has no column for content or addresses", async () => {
    const cols = await rows<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'webhook_events' ORDER BY ordinal_position",
    );
    expect(cols.map((c) => c.column_name)).toEqual([
      "id",
      "organization_id",
      "connection_id",
      "provider_event_id",
      "event_type",
      "communication_kind",
      "provider_communication_id",
      "provider_updated_at",
      "payload_sha256",
      "key_version",
      "signed_at",
      "outcome",
      "communication_id",
      "received_at",
    ]);
  });

  it("RPC EXECUTE matrix: user RPCs to authenticated only, ingest and key read to service_role only", async () => {
    const fns = await rows(
      `SELECT p.proname, p.prosecdef AS secdef,
         EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg ~ '^search_path=("")?$') AS search_path,
         EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_exec,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND (p.proname LIKE '%sync%' OR p.proname = 'list_lp_communications')
       ORDER BY p.proname`,
    );
    const user = (proname: string, secdef = true) => ({
      proname, secdef, search_path: true, public_exec: false, anon_exec: false, auth_exec: true, service_exec: false,
    });
    const service = (proname: string) => ({ ...user(proname), auth_exec: false, service_exec: true });
    expect(fns).toEqual([
      user("create_sync_connection"),
      user("disable_sync_connection"),
      service("get_sync_connection_key"),
      service("ingest_sync_event"),
      user("list_lp_communications", false),
      user("list_sync_connections"),
      user("rotate_sync_connection_key"),
    ]);
  });

  it("private helpers and trigger functions are executable by no API role", async () => {
    const fns = await rows<{ proname: string; search_path: boolean; anon: boolean; auth: boolean; service: boolean }>(
      `SELECT p.proname,
         EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg ~ '^search_path=("")?$') AS search_path,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'private' AND (p.proname LIKE '%sync%' OR p.proname LIKE 'trg\\_comm%' OR p.proname LIKE 'trg\\_webhook%')`,
    );
    expect(fns).toHaveLength(13);
    for (const f of fns) {
      expect(f, f.proname).toMatchObject({ search_path: true, anon: false, auth: false, service: false });
    }
  });

  it("anon and authenticated cannot call the service RPCs; anon cannot read anything", async () => {
    for (const sql of [
      `SELECT public.get_sync_connection_key('${RANDOM_ID}')`,
      `SELECT public.ingest_sync_event('${RANDOM_ID}', 1, now(), '{}'::jsonb)`,
    ]) {
      await expectPostgresErrorCode(h.queryAsUser(USERS.owner, sql), "42501");
      await expectPostgresErrorCode(h.queryAsAnon(sql), "42501");
    }
    for (const table of TABLES) {
      await expectPostgresErrorCode(h.queryAsAnon(`SELECT 1 FROM public.${table}`), "42501");
      await expectPostgresErrorCode(h.queryAsServiceRole(`SELECT 1 FROM public.${table}`), "42501");
    }
    await expectPostgresErrorCode(h.queryAsUser(USERS.owner, "SELECT 1 FROM public.sync_connections"), "42501");
  });

  it("authenticated users cannot write any of the four tables directly", async () => {
    for (const table of TABLES) {
      await expectPostgresErrorCode(h.queryAsUser(USERS.owner, `DELETE FROM public.${table}`), "42501");
      await expectPostgresErrorCode(
        h.queryAsUser(USERS.owner, `UPDATE public.${table} SET organization_id = organization_id`),
        "42501",
      );
      await expectPostgresErrorCode(
        h.queryAsUser(USERS.owner, `INSERT INTO public.${table} (organization_id) VALUES ($1)`, [ORG_A]),
        "42501",
      );
    }
  });
});

describe("connections", () => {
  beforeEach(() => retireConnections(h));

  it("create returns the documented shape and list exposes safe columns only", async () => {
    const id = crypto.randomUUID();
    const created = await h.queryAsUser<{ r: Record<string, unknown> }>(
      USERS.admin,
      "SELECT public.create_sync_connection($1, $2, '  Primary mailbox  ', 1::smallint, $3, $4, $5) AS r",
      [ORG_A, id, KEK_CHECK, CIPHERTEXT, IV],
    );
    expect(Object.keys(created.rows[0]!.r).sort()).toEqual(["connection_id", "created_at", "key_version", "status"]);
    expect(created.rows[0]!.r).toMatchObject({ connection_id: id, key_version: 1, status: "active" });

    const list = await h.queryAsUser(USERS.owner, "SELECT * FROM public.list_sync_connections($1)", [ORG_A]);
    const row = list.rows.find((r) => (r as { id: string }).id === id) as Record<string, unknown>;
    expect(Object.keys(row).sort()).toEqual([
      "created_at", "current_key_version", "disabled_at", "id", "label",
      "last_event_received_at", "previous_key_expires_at", "provider", "status",
    ]);
    expect(row).toMatchObject({ label: "Primary mailbox", last_event_received_at: null });

    await ingest(h, id, meeting("evt_list_1", "mtg_list", "09:00", [EMAIL.dana]));
    const after = await h.queryAsUser<{ id: string; last_event_received_at: Date | null }>(
      USERS.owner,
      "SELECT * FROM public.list_sync_connections($1)",
      [ORG_A],
    );
    expect(after.rows.find((r) => r.id === id)!.last_event_received_at).not.toBeNull();
  });

  it("get_sync_connection_key: ciphertext shape, previous only during grace, NULL for unknown", async () => {
    const id = await createConnection(h);
    expect(await getKey(h, id)).toEqual({
      organization_id: ORG_A,
      kek_version: 1,
      kek_check: KEK_CHECK,
      current: { version: 1, ciphertext: CIPHERTEXT, iv: IV },
      previous: null,
    });
    const rotated = await rotateKey(h, id);
    expect(rotated).toMatchObject({ connection_id: id, key_version: 2 });
    expect(rotated.previous_key_expires_at).not.toBeNull();
    const key = await getKey(h, id);
    expect(key).toMatchObject({
      kek_check: KEK_CHECK_2,
      current: { version: 2, ciphertext: CIPHERTEXT_2 },
      previous: { version: 1, ciphertext: CIPHERTEXT, iv: IV },
    });
    expect(Object.keys(key!["previous"] as object).sort()).toEqual(["ciphertext", "expires_at", "iv", "version"]);
    expect(await getKey(h, RANDOM_ID)).toBeNull();
  });

  it("previous key: accepted in grace, rejected after expiry and immediately with grace 0", async () => {
    const id = await createConnection(h);
    await rotateKey(h, id);
    expect((await ingest(h, id, meeting("evt_g1", "g1", "09:00", [EMAIL.dana]), { keyVersion: 1 })).result).toBe("applied");
    expect((await ingest(h, id, meeting("evt_g2", "g2", "09:00", [EMAIL.dana]), { keyVersion: 2 })).result).toBe("applied");

    for (const keyVersion of [3, 0, null]) {
      const e = await pgError(ingest(h, id, meeting("evt_g3", "g3", "09:00", [EMAIL.dana]), { keyVersion }));
      expect(e.message).toContain("KEY_VERSION_REJECTED");
      expect(e.code).toBe("42501");
    }

    await h.db.transaction(async (tx) => {
      await tx.exec("ALTER TABLE public.sync_connections DISABLE TRIGGER trg_10_guard");
      await tx.query(
        "UPDATE public.sync_connections SET previous_key_expires_at = now() - interval '1 second' WHERE id = $1",
        [id],
      );
      await tx.exec("ALTER TABLE public.sync_connections ENABLE TRIGGER trg_10_guard");
    });
    const expired = await pgError(ingest(h, id, meeting("evt_g4", "g4", "09:00", [EMAIL.dana]), { keyVersion: 1 }));
    expect(expired.message).toContain("KEY_VERSION_REJECTED");
    expect((await getKey(h, id))!["previous"]).toBeNull();

    const immediate = await createConnection(h);
    const rotated = await rotateKey(h, immediate, { grace: 0 });
    expect(rotated.previous_key_expires_at).toBeNull();
    const rejected = await pgError(ingest(h, immediate, meeting("evt_g5", "g5", "09:00", [EMAIL.dana]), { keyVersion: 1 }));
    expect(rejected.message).toContain("KEY_VERSION_REJECTED");
    expect((await getKey(h, immediate))!["previous"]).toBeNull();
  });

  it("rotate: a stale expected version is INVALID_STATE and only grace 0 or 86400 is accepted", async () => {
    const id = await createConnection(h);
    await rotateKey(h, id);
    const stale = await pgError(rotateKey(h, id, { expected: 1 }));
    expect(stale).toMatchObject({ code: "P0001" });
    expect(stale.message).toContain("INVALID_STATE");
    const grace = await pgError(rotateKey(h, id, { expected: 2, grace: 3600 }));
    expect(grace).toMatchObject({ code: "22023" });
    expect((await rotateKey(h, id, { expected: 2 })).key_version).toBe(3);
  });

  it("disable erases all key material, is idempotent, and rejects ingest and rotation", async () => {
    const id = await createConnection(h);
    await rotateKey(h, id);
    expect(await disableConnection(h, id)).toEqual({ connection_id: id, already_disabled: false });
    expect(await disableConnection(h, id)).toEqual({ connection_id: id, already_disabled: true });

    const [row] = await rows(
      `SELECT status, current_key_ciphertext, current_key_iv, kek_check, previous_key_version, previous_key_ciphertext,
              previous_key_iv, previous_key_expires_at, disabled_by, disabled_at IS NOT NULL AS has_time
       FROM public.sync_connections WHERE id = $1`,
      [id],
    );
    expect(row).toEqual({
      status: "disabled",
      current_key_ciphertext: null,
      current_key_iv: null,
      kek_check: null,
      previous_key_version: null,
      previous_key_ciphertext: null,
      previous_key_iv: null,
      previous_key_expires_at: null,
      disabled_by: USERS.owner,
      has_time: true,
    });
    expect(await getKey(h, id)).toBeNull();
    for (const connection of [id, RANDOM_ID]) {
      const e = await pgError(ingest(h, connection, meeting("evt_d1", "d1", "09:00", [EMAIL.dana]), { keyVersion: 2 }));
      expect(e.code).toBe("42501");
      expect(e.message).toContain("CONNECTION_INACTIVE");
    }
    expect((await pgError(rotateKey(h, id, { expected: 2 }))).message).toContain("INVALID_STATE");
  });

  it("caps active connections at 10 and keeps labels unique among active ones", async () => {
    const make = (label: string) => createConnection(h, { user: USERS.kestrelOwner, org: ORG_CAP, label });
    await h.queryAsAdmin(
      `INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by)
       VALUES ($1, 'Lantern Ridge Partners', 'lantern-ridge-partners', 'USD', false, $2)`,
      [ORG_CAP, USERS.kestrelOwner],
    );
    await h.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, display_name, invited_by)
       VALUES ($1, $2, 'owner@lanternridge.example', 'owner', 'active', 'Lantern Owner', $2)`,
      [ORG_CAP, USERS.kestrelOwner],
    );
    const ids: string[] = [];
    for (let i = 1; i <= 10; i += 1) ids.push(await make(`Feed ${i}`));

    const capped = await pgError(make("Feed 11"));
    expect(capped).toMatchObject({ code: "P0001" });
    expect(capped.message).toContain("INVALID_STATE");

    await disableConnection(h, ids[9]!, { user: USERS.kestrelOwner, org: ORG_CAP });
    const duplicate = await pgError(make("  fEeD   1 "));
    expect(duplicate).toMatchObject({ code: "P0001" });
    expect(duplicate.message).toContain("label");
    // A disabled connection frees both its slot and its label.
    await make("Feed 10");
  });

  it("rejects bad key material and labels", async () => {
    const attempt = (label: string, ciphertext: string, iv: string, kekCheck: string | null = KEK_CHECK) =>
      h.queryAsUser(
        USERS.owner,
        "SELECT public.create_sync_connection($1, $2, $3, 1::smallint, $4, $5, $6)",
        [ORG_A, crypto.randomUUID(), label, kekCheck, ciphertext, iv],
      );
    await expectPostgresErrorCode(attempt("no check", CIPHERTEXT, IV, null), "22023");
    for (const bad of ["a".repeat(31), "a".repeat(33), "A".repeat(32), "g".repeat(32)]) {
      await expectPostgresErrorCode(attempt("bad check", CIPHERTEXT, IV, bad), "23514");
    }
    await expectPostgresErrorCode(attempt("", CIPHERTEXT, IV), "22023");
    await expectPostgresErrorCode(attempt("bad\nlabel", CIPHERTEXT, IV), "22023");
    await expectPostgresErrorCode(attempt("x".repeat(81), CIPHERTEXT, IV), "22023");
    await expectPostgresErrorCode(attempt("short key", "A".repeat(23), IV), "23514");
    await expectPostgresErrorCode(attempt("long key", "A".repeat(513), IV), "23514");
    await expectPostgresErrorCode(attempt("not base64", "!".repeat(64), IV), "23514");
    await expectPostgresErrorCode(attempt("bad iv", CIPHERTEXT, "B".repeat(12)), "23514");
  });

  it("guard: identity is immutable, keys change only by rotation, disabled rows are frozen, no delete", async () => {
    const id = await createConnection(h);
    const admin = (set: string) => h.queryAsAdmin(`UPDATE public.sync_connections SET ${set} WHERE id = $1`, [id]);
    for (const set of [
      `organization_id = '${ORG_B}'`,
      "id = gen_random_uuid()",
      "created_at = now() - interval '1 day'",
      `created_by = '${USERS.admin}'`,
      `current_key_ciphertext = '${CIPHERTEXT_2}'`,
      `kek_check = '${KEK_CHECK_2}'`,
      "current_key_version = 2",
      "current_key_version = 3, current_key_ciphertext = repeat('E', 40), current_key_iv = repeat('F', 16)",
    ]) {
      await expectPostgresErrorCode(admin(set), "42501");
    }
    await expectPostgresErrorCode(h.queryAsAdmin("DELETE FROM public.sync_connections WHERE id = $1", [id]), "42501");
    await disableConnection(h, id);
    await expectPostgresErrorCode(admin("label = 'revived'"), "42501");
  });

  it("table checks: a half-filled previous key is rejected even though its comparison is NULL", async () => {
    const id = await createConnection(h);
    await expectPostgresErrorCode(
      h.db.transaction(async (tx) => {
        await tx.exec("ALTER TABLE public.sync_connections DISABLE TRIGGER trg_10_guard");
        await tx.query(
          "UPDATE public.sync_connections SET previous_key_ciphertext = $2, previous_key_iv = $3, previous_key_expires_at = now() WHERE id = $1",
          [id, CIPHERTEXT, IV],
        );
      }),
      "23514",
    );
  });

  it("table checks: kek_check is required while active and erased once disabled", async () => {
    const active = await createConnection(h);
    const disabled = await createConnection(h);
    await disableConnection(h, disabled);
    for (const [id, value] of [[active, null], [disabled, KEK_CHECK]] as const) {
      await expectPostgresErrorCode(
        h.db.transaction(async (tx) => {
          await tx.exec("ALTER TABLE public.sync_connections DISABLE TRIGGER trg_10_guard");
          await tx.query("UPDATE public.sync_connections SET kek_check = $2 WHERE id = $1", [id, value]);
        }),
        "23514",
      );
    }
  });

  // Single-connection PGlite cannot show lock waits; assert the order in the definitions.
  it("ingest, rotate and disable take the same advisory lock before the row lock", async () => {
    const fns = await rows<{ proname: string; src: string; config: string }>(
      `SELECT proname, prosrc AS src, proconfig::text AS config FROM pg_proc
       WHERE proname IN ('ingest_sync_event', 'rotate_sync_connection_key', 'disable_sync_connection')
       ORDER BY proname`,
    );
    const expected = [
      ["disable_sync_connection", "pg_advisory_xact_lock(732006, hashtext(p_connection::text))", "FOR UPDATE", "private.vdr_authorize"],
      ["ingest_sync_event", "pg_advisory_xact_lock_shared(732006, hashtext(p_connection_id::text))", "FOR SHARE", "auth.uid()"],
      ["rotate_sync_connection_key", "pg_advisory_xact_lock(732006, hashtext(p_connection::text))", "FOR UPDATE", "private.vdr_authorize"],
    ] as const;
    expect(fns.map((f) => f.proname)).toEqual(expected.map(([name]) => name));
    for (const [i, [, lock, rowLock, authorization]] of expected.entries()) {
      // Comments mention the row lock, so strip them before comparing positions.
      const src = fns[i]!.src.replace(/--.*$/gm, "");
      expect(src).toContain(lock);
      expect(src.indexOf(authorization)).toBeGreaterThanOrEqual(0);
      expect(src.indexOf(authorization)).toBeLessThan(src.indexOf(lock));
      expect(src.indexOf(lock)).toBeLessThan(src.indexOf(rowLock));
    }
    expect(fns[1]!.config).toContain("lock_timeout=5s");
    // The only handler is the lost-race one, so a lock timeout reaches the caller unchanged.
    expect(fns[1]!.src.match(/EXCEPTION WHEN [^\n]*/g)).toEqual(["EXCEPTION WHEN SQLSTATE 'CB001' THEN"]);
  });

  // An aborted call releases its advisory lock, so pg_locks cannot show this; assert the order.
  it("rotate and disable prove the connection belongs to the org before queueing the advisory lock", async () => {
    const fns = await rows<{ src: string }>(
      `SELECT prosrc AS src FROM pg_proc
       WHERE proname IN ('rotate_sync_connection_key', 'disable_sync_connection')`,
    );
    expect(fns).toHaveLength(2);
    for (const { src } of fns) {
      const code = src.replace(/--.*$/gm, "").replace(/\s+/g, " ");
      const check = code.indexOf(
        "IF NOT EXISTS ( SELECT 1 FROM public.sync_connections c WHERE c.organization_id = p_org AND c.id = p_connection ) THEN PERFORM private.vdr_raise_not_found(); END IF;",
      );
      expect(check).toBeGreaterThan(code.indexOf("private.vdr_authorize"));
      expect(check).toBeLessThan(code.indexOf("pg_advisory_xact_lock("));
    }
  });

  it("audit: created / rotated / disabled with ids and versions only", async () => {
    const id = await createConnection(h, { label: "Audit canary label" });
    await rotateKey(h, id);
    await rotateKey(h, id, { expected: 2, grace: 0 });
    await disableConnection(h, id);
    await disableConnection(h, id);
    const logs = await rows<{ action: string; entity_type: string; actor_user_id: string; metadata: unknown }>(
      "SELECT action, entity_type, actor_user_id, metadata FROM public.audit_logs WHERE entity_id = $1 ORDER BY created_at, action",
      [id],
    );
    expect(logs.map((l) => [l.action, l.metadata])).toEqual([
      ["sync_connection.created", { connection_id: id, key_version: 1 }],
      ["sync_connection.key_rotated", { connection_id: id, key_version: 2, grace_seconds: 86400 }],
      ["sync_connection.key_rotated", { connection_id: id, key_version: 3, grace_seconds: 0 }],
      ["sync_connection.disabled", { connection_id: id }],
    ]);
    for (const l of logs) expect(l).toMatchObject({ entity_type: "sync_connection", actor_user_id: USERS.owner });
    const text = JSON.stringify(logs);
    for (const secret of ["Audit canary", CIPHERTEXT, CIPHERTEXT_2, IV, KEK_CHECK, KEK_CHECK_2]) {
      expect(text).not.toContain(secret);
    }
  });
});

const ORG_CAP = "22222222-2222-4222-8222-222222222298";

describe("isolation, roles and sandbox", () => {
  let connectionA: string;
  let connectionB: string;
  let commA: string;
  let commB: string;

  beforeAll(async () => {
    await retireConnections(h);
    connectionA = await createConnection(h);
    connectionB = await createConnection(h, { user: USERS.outsider, org: ORG_B });
    commA = (await ingest(h, connectionA, meeting("evt_iso_a", "iso_a", "09:00", [EMAIL.dana]))).communication_id!;
    commB = (await ingest(h, connectionB, meeting("evt_iso_b", "iso_b", "09:00", [EMAIL.other]))).communication_id!;
  });

  it("tenant A sees none of tenant B's communications, participants, events or connections", async () => {
    for (const user of [USERS.owner, USERS.admin, USERS.dealLead]) {
      expect(await visibleRows(h, user, commB)).toEqual([0, 0]);
      for (const table of DATA_TABLES.filter((t) => t !== "webhook_events" || user !== USERS.dealLead)) {
        const r = await h.queryAsUser(user, `SELECT 1 FROM public.${table} WHERE organization_id = $1`, [ORG_B]);
        expect(r.rows).toEqual([]);
      }
    }
    expect(await timeline(h, USERS.owner, w.orgBInstitution, { org: ORG_B })).toEqual([]);
    expect(await timeline(h, USERS.owner, w.orgBInstitution)).toEqual([]);
    await expectPostgresErrorCode(
      h.queryAsUser(USERS.owner, "SELECT * FROM public.list_sync_connections($1)", [ORG_B]),
      "42501",
    );
    // And tenant B sees its own.
    expect(await visibleRows(h, USERS.outsider, commB)).toEqual([1, 2]);
    expect(await visibleRows(h, USERS.outsider, commA)).toEqual([0, 0]);
  });

  it("rotate / disable of a foreign connection answers exactly like a random id", async () => {
    for (const run of [
      (org: string, id: string) => rotateKey(h, id, { org }),
      (org: string, id: string) => disableConnection(h, id, { org }),
    ]) {
      const foreignOrg = await pgError(run(ORG_B, connectionB));
      expect(foreignOrg).toEqual(await pgError(run(RANDOM_ID, RANDOM_ID)));
      expect(foreignOrg.code).toBe("42501");
      const foreignId = await pgError(run(ORG_A, connectionB));
      expect(foreignId).toEqual(await pgError(run(ORG_A, RANDOM_ID)));
      expect(foreignId.code).toBe("P0002");
    }
    expect(await getKey(h, connectionB)).toMatchObject({ current: { version: 1 } });
  });

  it("deal_lead and external_lp cannot manage or list connections", async () => {
    for (const user of [USERS.dealLead, USERS.externalLp]) {
      for (const attempt of [
        () => h.queryAsUser(user, "SELECT * FROM public.list_sync_connections($1)", [ORG_A]),
        () => createConnection(h, { user }),
        () => rotateKey(h, connectionA, { user }),
        () => disableConnection(h, connectionA, { user }),
      ]) {
        const e = await pgError(attempt());
        expect(e.code).toBe("42501");
        expect(e.message).toContain("FORBIDDEN");
      }
    }
  });

  it("webhook_events: owner/admin read them, deal_lead and external_lp do not", async () => {
    const select = "SELECT 1 FROM public.webhook_events WHERE communication_id = $1";
    expect((await h.queryAsUser(USERS.owner, select, [commA])).rows).toHaveLength(1);
    expect((await h.queryAsUser(USERS.admin, select, [commA])).rows).toHaveLength(1);
    expect((await h.queryAsUser(USERS.dealLead, select, [commA])).rows).toHaveLength(0);
    expect((await h.queryAsUser(USERS.externalLp, select, [commA])).rows).toHaveLength(0);
  });

  it("external_lp, suspended and removed members see nothing", async () => {
    const seesNothing = async (user: string): Promise<void> => {
      expect(await visibleRows(h, user, commA)).toEqual([0, 0]);
      expect(await timeline(h, user, w.lp.beacon)).toEqual([]);
      expect((await h.queryAsUser(user, "SELECT 1 FROM public.webhook_events")).rows).toEqual([]);
    };
    await seesNothing(USERS.externalLp);
    expect(await visibleRows(h, USERS.dealLead, commA)).toEqual([1, 2]);

    await h.queryAsUser(
      USERS.owner,
      "UPDATE public.organization_members SET status = 'suspended' WHERE organization_id = $1 AND user_id = $2",
      [ORG_A, USERS.admin],
    );
    await seesNothing(USERS.admin);
    await expectPostgresErrorCode(
      h.queryAsUser(USERS.admin, "SELECT * FROM public.list_sync_connections($1)", [ORG_A]),
      "42501",
    );
    await h.queryAsUser(USERS.owner, "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2", [
      ORG_A,
      USERS.admin,
    ]);
    await seesNothing(USERS.admin);
    await h.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, display_name)
       VALUES ($1, $2, 'marcus.thorne@redwoodcrest.example', 'admin', 'active', 'Marcus Thorne')`,
      [ORG_A, USERS.admin],
    );
  });

  it("sandbox: writes are locked, reads work, and ingest into a seeded connection is rejected", async () => {
    const id = crypto.randomUUID();
    await h.queryAsAdmin(
      `INSERT INTO public.sync_connections (id, organization_id, label, kek_version, kek_check, current_key_ciphertext, current_key_iv, current_key_created_at)
       VALUES ($1, $2, 'Sandbox feed', 1, $3, $4, $5, now())`,
      [id, SANDBOX_ORG, KEK_CHECK, CIPHERTEXT, IV],
    );
    for (const attempt of [
      () => createConnection(h, { user: USERS.sandboxOwner, org: SANDBOX_ORG }),
      () => rotateKey(h, id, { user: USERS.sandboxOwner, org: SANDBOX_ORG }),
      () => disableConnection(h, id, { user: USERS.sandboxOwner, org: SANDBOX_ORG }),
      () => ingest(h, id, meeting("evt_sbx", "sbx", "09:00", [EMAIL.dana])),
    ]) {
      const e = await pgError(attempt());
      expect(e.code).toBe("42501");
      expect(e.message).toContain("SANDBOX_LOCKED");
    }
    expect(await getKey(h, id)).toBeNull();
    const list = await h.queryAsUser(USERS.sandboxOwner, "SELECT * FROM public.list_sync_connections($1)", [SANDBOX_ORG]);
    expect(list.rows).toHaveLength(1);
    const read = await h.queryAsUser(USERS.sandboxOwner, "SELECT 1 FROM public.communications");
    expect(read.rows).toEqual([]);
  });

  it("ingest refuses a session that carries a user id", async () => {
    await expect(
      h.db.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE service_role");
        await tx.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [USERS.owner]);
        await tx.query("SELECT public.ingest_sync_event($1, 1, now(), $2::text::jsonb)", [
          connectionA,
          JSON.stringify(meeting("evt_uid", "uid", "09:00", [EMAIL.dana])),
        ]);
      }),
    ).rejects.toThrow(/FORBIDDEN/);
  });
});

describe("ingest outcomes and ordering", () => {
  let c: string;

  beforeAll(async () => {
    await retireConnections(h);
    c = await createConnection(h);
  });

  it("applies once; identical and re-serialised retries are duplicates; changed content conflicts", async () => {
    const event = meeting("evt_1001", "mtg_8842", "09:00", [EMAIL.dana]);
    const first = await ingest(h, c, event);
    expect(Object.keys(first).sort()).toEqual(["communication_id", "result", "webhook_event_id"]);
    expect(first.result).toBe("applied");

    const retry = await ingest(h, c, event);
    expect(retry).toEqual({
      result: "duplicate",
      original_result: "applied",
      webhook_event_id: first.webhook_event_id,
      communication_id: first.communication_id,
    });
    const reordered = `{ "communication": ${JSON.stringify(event.communication)},\n "type":"communication.upsert", "event_id":"evt_1001", "schema_version":1 }`;
    expect((await ingest(h, c, reordered)).result).toBe("duplicate");

    const before = await commRow(c, "mtg_8842");
    const changed = meeting("evt_1001", "mtg_8842", "09:30", [EMAIL.dana], { subject: "Changed" });
    expect(await ingest(h, c, changed)).toEqual({ result: "conflict" });
    // The same event id for another communication also conflicts and creates nothing.
    expect(await ingest(h, c, meeting("evt_1001", "mtg_other", "09:00", [EMAIL.dana]))).toEqual({ result: "conflict" });
    expect(await commRow(c, "mtg_8842")).toEqual(before);
    expect(await count("public.communications", "connection_id = $1", [c])).toBe(1);
    expect(await count("public.webhook_events", "connection_id = $1", [c])).toBe(1);

    const [ledger] = await rows(
      "SELECT outcome, key_version, octet_length(payload_sha256) AS hash_len, event_type, communication_kind FROM public.webhook_events WHERE connection_id = $1",
      [c],
    );
    expect(ledger).toEqual({
      outcome: "applied",
      key_version: 1,
      hash_len: 32,
      event_type: "communication.upsert",
      communication_kind: "meeting",
    });
  });

  it("an older update is stale_ignored, recorded, and changes nothing", async () => {
    await ingest(h, c, meeting("evt_s2", "stale", "09:00", [EMAIL.dana]));
    const before = await commRow(c, "stale");
    const older = await ingest(h, c, meeting("evt_s1", "stale", "08:55", [EMAIL.rafael], { subject: "Old" }));
    expect(older.result).toBe("stale_ignored");
    expect(await commRow(c, "stale")).toEqual(before);
    expect(await count("public.webhook_events", "provider_event_id = 'evt_s1'")).toBe(1);
  });

  it("equal timestamps: the larger event id (C collation) wins in both arrival orders", async () => {
    // "a" > "B" in the C collation (the opposite of most locale collations).
    const lower = (id: string) => meeting(`B_${id}`, id, "09:00", [EMAIL.dana], { subject: "from B" });
    const higher = (id: string) => meeting(`a_${id}`, id, "09:00", [EMAIL.dana], { subject: "from a" });
    expect((await ingest(h, c, lower("tie1"))).result).toBe("applied");
    expect((await ingest(h, c, higher("tie1"))).result).toBe("applied");
    expect((await ingest(h, c, higher("tie2"))).result).toBe("applied");
    expect((await ingest(h, c, lower("tie2"))).result).toBe("stale_ignored");
    expect((await commRow(c, "tie1"))["subject"]).toBe("from a");
    expect((await commRow(c, "tie2"))["subject"]).toBe("from a");
  });

  it("a delete wins over an active row with an older, equal or newer timestamp", async () => {
    for (const [id, time] of [["del_old", "08:00"], ["del_eq", "09:00"], ["del_new", "10:00"]] as const) {
      // The upsert's event id sorts after the delete's, so the ordering tuple alone would keep it.
      await ingest(h, c, meeting(`z_${id}`, id, "09:00", [EMAIL.dana]));
      const result = await ingest(h, c, deletion(`a_${id}`, id, time));
      expect(result.result).toBe("deleted");
      const row = await commRow(c, id);
      expect(row).toMatchObject({
        subject: null, body_text: null, snippet: null, occurred_at: null, ends_at: null, match_state: null,
        participant_count: 0, matched_institution_count: 0, unknown_participant_count: 0,
        last_provider_event_id: `a_${id}`,
      });
      expect(row["provider_updated_at"]).toEqual(new Date(at(time)));
      expect(row["deleted_at"]).not.toBeNull();
      expect(await participants(result.communication_id!)).toEqual([]);
    }
  });

  it("delete before create tombstones; a tombstone is final and never updated", async () => {
    expect((await ingest(h, c, deletion("evt_t1", "early", "10:00"))).result).toBe("tombstoned");
    const tombstone = await commRow(c, "early");
    expect((await ingest(h, c, meeting("evt_t2", "early", "09:30", [EMAIL.dana]))).result).toBe("ignored_after_delete");
    expect((await ingest(h, c, meeting("evt_t3", "early", "23:00", [EMAIL.dana]))).result).toBe("ignored_after_delete");
    expect((await ingest(h, c, deletion("evt_t4", "early", "11:00"))).result).toBe("already_deleted");
    // Same xmin: no UPDATE was issued on the frozen row.
    expect(await commRow(c, "early")).toEqual(tombstone);
    expect(await count("public.webhook_events", "provider_communication_id = 'early'")).toBe(4);
    expect(await participants(tombstone["id"] as string)).toEqual([]);
  });

  it.each([false, true])(
    "delete(09:15) and upsert(09:30) converge to the same tombstone (pre-existing 09:00 row: %s)",
    async (seeded) => {
      const run = async (events: SyncEvent[]): Promise<Record<string, unknown>> => {
        const connection = await createConnection(h);
        if (seeded) await ingest(h, connection, meeting("evt_seed", "conv", "09:00", [EMAIL.dana]));
        for (const event of events) await ingest(h, connection, event);
        const row = await commRow(connection, "conv");
        expect(await participants(row["id"] as string)).toEqual([]);
        // Ignore only the surrogate id, the connection (one per run) and server timestamps.
        for (const key of ["id", "connection_id", "created_at", "updated_at", "row_xmin"]) delete row[key];
        expect(row["deleted_at"]).not.toBeNull();
        delete row["deleted_at"];
        await disableConnection(h, connection);
        return row;
      };
      const del = deletion("evt_del", "conv", "09:15");
      const up = meeting("evt_up", "conv", "09:30", [EMAIL.dana]);
      const deleteFirst = await run([del, up]);
      const upsertFirst = await run([up, del]);
      expect(upsertFirst).toEqual(deleteFirst);
      expect(deleteFirst["provider_updated_at"]).toEqual(new Date(at("09:15")));
      expect(deleteFirst["last_provider_event_id"]).toBe("evt_del");
    },
  );

  it("email and meeting ids are separate namespaces", async () => {
    await ingest(h, c, meeting("evt_k1", "same_id", "09:00", [EMAIL.dana]));
    expect((await ingest(h, c, deletion("evt_k2", "same_id", "10:00", "email"))).result).toBe("tombstoned");
    expect(await count("public.communications", "connection_id = $1 AND provider_communication_id = 'same_id' AND deleted_at IS NULL", [c])).toBe(1);
  });

  it("accepts signed_at within 300 s either way and rejects beyond it", async () => {
    let i = 0;
    for (const offset of [-300, 300]) {
      i += 1;
      const r = await ingest(h, c, meeting(`evt_w${i}`, `window${i}`, "09:00", [EMAIL.dana]), { signedOffsetSeconds: offset });
      expect(r.result).toBe("applied");
    }
    for (const offset of [-301, 301]) {
      const e = await pgError(ingest(h, c, meeting("evt_w9", "window9", "09:00", [EMAIL.dana]), { signedOffsetSeconds: offset }));
      expect(e.code).toBe("42501");
      expect(e.message).toContain("SIGNATURE_EXPIRED");
    }
  });

  it("a lost ledger race rolls back every write of the event", async () => {
    // Test-only trigger: makes the ledger key already exist when ingest inserts it.
    await h.queryAsAdmin(`
      CREATE FUNCTION public.test_race() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $f$
      BEGIN
        INSERT INTO public.webhook_events (organization_id, connection_id, provider_event_id, event_type,
          communication_kind, provider_communication_id, provider_updated_at, payload_sha256, key_version,
          signed_at, outcome, communication_id)
        VALUES (NEW.organization_id, NEW.connection_id, NEW.last_provider_event_id, 'communication.upsert',
          NEW.kind, NEW.provider_communication_id, NEW.provider_updated_at, sha256('x'), 1, now(), 'applied', NEW.id);
        RETURN NULL;
      END $f$`);
    await h.queryAsAdmin(
      "CREATE TRIGGER test_race AFTER INSERT ON public.communications FOR EACH ROW EXECUTE FUNCTION public.test_race()",
    );
    try {
      const e = await pgError(ingest(h, c, meeting("evt_race", "race", "09:00", [EMAIL.dana])));
      expect(e.code).toBe("CB001");
    } finally {
      await h.queryAsAdmin("DROP TRIGGER test_race ON public.communications");
      await h.queryAsAdmin("DROP FUNCTION public.test_race()");
    }
    expect(await count("public.communications", "provider_communication_id = 'race'")).toBe(0);
    expect(await count("public.webhook_events", "provider_event_id = 'evt_race'")).toBe(0);
  });
});

describe("lost race and lock timeout", () => {
  let c: string;

  beforeAll(async () => {
    await retireConnections(h);
    c = await createConnection(h);
  });

  /**
   * Makes the fast-path lookup miss once, as if the winning delivery had not committed yet.
   * A sequence counts the calls because it survives the subtransaction rollback.
   */
  async function withFirstLookupMissing(run: () => Promise<void>): Promise<number> {
    const [fn] = await rows<{ def: string }>(
      "SELECT pg_get_functiondef('private.sync_event_replay(uuid,uuid,text,bytea)'::regprocedure) AS def",
    );
    await h.queryAsAdmin("CREATE SEQUENCE public.test_lookup_calls");
    await h.queryAsAdmin(`
      CREATE OR REPLACE FUNCTION private.sync_event_replay(p_org UUID, p_connection UUID, p_event_id TEXT, p_hash BYTEA)
      RETURNS JSONB LANGUAGE plpgsql SET search_path = '' AS $f$
      BEGIN
        IF nextval('public.test_lookup_calls') = 1 THEN
          RETURN NULL;
        END IF;
        RETURN (
          SELECT CASE
            WHEN e.payload_sha256 = p_hash THEN jsonb_build_object('result', 'duplicate',
              'original_result', e.outcome, 'webhook_event_id', e.id, 'communication_id', e.communication_id)
            ELSE jsonb_build_object('result', 'conflict')
          END
          FROM public.webhook_events e
          WHERE e.organization_id = p_org AND e.connection_id = p_connection AND e.provider_event_id = p_event_id
        );
      END $f$`);
    try {
      await run();
      const [calls] = await rows<{ n: number }>("SELECT last_value::int AS n FROM public.test_lookup_calls");
      return calls!.n;
    } finally {
      await h.queryAsAdmin(fn!.def);
      await h.queryAsAdmin("DROP SEQUENCE public.test_lookup_calls");
    }
  }

  it("answers 'duplicate' from the winner's ledger row and writes nothing", async () => {
    const event = meeting("evt_lost_dup", "lost_dup", "09:00", [EMAIL.dana]);
    const winner = await ingest(h, c, event);
    const before = await commRow(c, "lost_dup");
    const calls = await withFirstLookupMissing(async () => {
      expect(await ingest(h, c, event)).toEqual({
        result: "duplicate",
        original_result: "applied",
        webhook_event_id: winner.webhook_event_id,
        communication_id: winner.communication_id,
      });
    });
    expect(calls).toBe(2);
    expect(await commRow(c, "lost_dup")).toEqual(before);
  });

  it("answers 'conflict' for different content and rolls back the loser's writes", async () => {
    await ingest(h, c, meeting("evt_lost_con", "lost_con", "09:00", [EMAIL.dana]));
    const before = await commRow(c, "lost_con");
    const calls = await withFirstLookupMissing(async () => {
      // Newer, so the loser really updates the communication before it loses the ledger insert.
      const loser = meeting("evt_lost_con", "lost_con", "09:30", [EMAIL.rafael], { subject: "Loser" });
      expect(await ingest(h, c, loser)).toEqual({ result: "conflict" });
    });
    expect(calls).toBe(2);
    expect(await commRow(c, "lost_con")).toEqual(before);
    expect((await participants(before["id"] as string)).map((p) => p["email"])).toEqual([EMAIL.internal, EMAIL.dana]);
  });

  it("passes a lock timeout (55P03) through unmapped and writes nothing", async () => {
    await h.queryAsAdmin(`
      CREATE FUNCTION public.test_timeout() RETURNS TRIGGER LANGUAGE plpgsql AS $f$
      BEGIN RAISE EXCEPTION 'canceling statement due to lock timeout' USING ERRCODE = '55P03'; END $f$`);
    await h.queryAsAdmin(
      "CREATE TRIGGER test_timeout AFTER INSERT ON public.communications FOR EACH ROW EXECUTE FUNCTION public.test_timeout()",
    );
    try {
      const e = await pgError(ingest(h, c, meeting("evt_timeout", "timeout", "09:00", [EMAIL.dana])));
      expect(e).toEqual({ code: "55P03", message: "canceling statement due to lock timeout" });
    } finally {
      await h.queryAsAdmin("DROP TRIGGER test_timeout ON public.communications");
      await h.queryAsAdmin("DROP FUNCTION public.test_timeout()");
    }
    expect(await count("public.communications", "provider_communication_id = 'timeout'")).toBe(0);
  });
});

describe("payload validation in the database", () => {
  let c: string;

  beforeAll(async () => {
    await retireConnections(h);
    c = await createConnection(h);
  });

  const base = (): SyncEvent => meeting("evt_v", "valid", "09:00", [EMAIL.dana]);
  const withComm = (patch: Record<string, unknown>): SyncEvent => {
    const e = base();
    return { ...e, communication: { ...e.communication, ...patch } };
  };
  const email = (participantsList: unknown[]): SyncEvent => {
    const e = withComm({ kind: "email", participants: participantsList });
    delete e.communication["ends_at"];
    return e;
  };

  const invalid: [string, unknown][] = [
    ["organization_id at the top", { ...base(), organization_id: ORG_B }],
    ["organization_id in the communication", withComm({ organization_id: ORG_B })],
    ["unknown participant key", withComm({ participants: [{ email: EMAIL.dana, role: "organizer", x: 1 }] })],
    ["schema version", { ...base(), schema_version: 2 }],
    ["event id with @", { ...base(), event_id: "a@b.example" }],
    ["communication id with @", withComm({ id: "a@b.example" })],
    ["type", { ...base(), type: "communication.purge" }],
    ["kind", withComm({ kind: "call" })],
    ["timestamp without zone", withComm({ updated_at: "2026-12-11T09:00:00" })],
    ["impossible date", withComm({ occurred_at: "2026-02-30T09:00:00Z" })],
    ["ends before it starts", withComm({ ends_at: "2026-12-15T13:00:00Z" })],
    ["control character in subject", withComm({ subject: "a\nb" })],
    ["501 character subject", withComm({ subject: "s".repeat(501) })],
    ["body over 65536 bytes", withComm({ body_text: `${"é".repeat(32768)}a` })],
    ["body not a string", withComm({ body_text: null })],
    ["no participants", withComm({ participants: [] })],
    ["51 participants", withComm({
      participants: [
        { email: EMAIL.internal, role: "organizer" },
        ...Array.from({ length: 50 }, (_, i) => ({ email: `p${i}@crowd.example`, role: "attendee" })),
      ],
    })],
    ["bad address", withComm({ participants: [{ email: "nobody", role: "organizer" }] })],
    ["control character in name", withComm({ participants: [{ email: EMAIL.dana, role: "organizer", name: "a\tb" }] })],
    ["email role on a meeting", withComm({ participants: [{ email: EMAIL.dana, role: "from" }] })],
    ["two organizers", withComm({
      participants: [{ email: EMAIL.dana, role: "organizer" }, { email: EMAIL.noah, role: "organizer" }],
    })],
    ["duplicate role and address", withComm({
      participants: [
        { email: EMAIL.internal, role: "organizer" },
        { email: EMAIL.dana, role: "attendee" },
        { email: ` ${EMAIL.dana.toUpperCase()} `, role: "attendee" },
      ],
    })],
    ["two senders", email([
      { email: EMAIL.dana, role: "from" }, { email: EMAIL.noah, role: "from" }, { email: EMAIL.internal, role: "to" },
    ])],
    ["no recipient", email([{ email: EMAIL.dana, role: "from" }])],
    ["ends_at on an email", withComm({
      kind: "email", participants: [{ email: EMAIL.dana, role: "from" }, { email: EMAIL.internal, role: "to" }],
    })],
    ["extra key on a delete", { ...deletion("evt_v2", "valid", "09:00"), communication: { kind: "meeting", id: "valid", updated_at: at("09:00"), subject: "x" } }],
  ];

  it.each(invalid)("rejects %s without writing anything", async (_name, event) => {
    const e = await pgError(ingest(h, c, event as SyncEvent));
    expect(e.code).toBe("22023");
    expect(e.message).toContain("VALIDATION_ERROR");
    expect(await count("public.communications", "connection_id = $1", [c])).toBe(0);
    expect(await count("public.webhook_events", "connection_id = $1", [c])).toBe(0);
  });

  it("accepts exactly 65536 bytes of multibyte text and 50 participants", async () => {
    const r = await ingest(h, c, withComm({
      body_text: "é".repeat(32768),
      participants: [
        { email: EMAIL.internal, role: "organizer" },
        ...Array.from({ length: 49 }, (_, i) => ({ email: `p${i}@crowd.example`, role: "attendee", name: "  " })),
      ],
    }));
    expect(r.result).toBe("applied");
    const row = await commRow(c, "valid");
    expect(row["participant_count"]).toBe(50);
    expect((row["snippet"] as string).length).toBe(240);
    expect((await participants(r.communication_id!))[1]!["display_name"]).toBeNull();
    // The table constraint itself counts bytes, not characters.
    await expectPostgresErrorCode(
      adminWithCoreFlag(h, "UPDATE public.communications SET body_text = $2 WHERE id = $1", [
        r.communication_id,
        `${"é".repeat(32768)}a`,
      ]),
      "23514",
    );
  });
});

describe("matching", () => {
  let c: string;

  beforeAll(async () => {
    await retireConnections(h);
    c = await createConnection(h);
  });

  const kinds = async (communication: string) =>
    (await participants(communication)).map((p) => [p["email"], p["participant_kind"], p["lp_institution_id"]]);

  it("classifies lp_contact, ambiguous, internal and unknown with normalised exact addresses", async () => {
    const r = await ingest(h, c, meeting("evt_m1", "m1", "09:00", [
      ` ${EMAIL.dana.toUpperCase()} `,
      EMAIL.shared,
      EMAIL.former,
      EMAIL.dormant,
      EMAIL.other,
      EMAIL.lpMember,
      EMAIL.unknown,
    ]));
    expect(await kinds(r.communication_id!)).toEqual([
      [EMAIL.internal, "internal", null],
      [EMAIL.dana, "lp_contact", w.lp.beacon],
      [EMAIL.shared, "ambiguous", null],
      [EMAIL.former, "unknown", null],
      [EMAIL.dormant, "unknown", null],
      // A contact of another tenant never matches here.
      [EMAIL.other, "unknown", null],
      [EMAIL.lpMember, "unknown", null],
      [EMAIL.unknown, "unknown", null],
    ]);
    expect(await commRow(c, "m1")).toMatchObject({
      match_state: "matched", participant_count: 8, matched_institution_count: 1, unknown_participant_count: 5,
    });
    const [dana] = await rows("SELECT lp_contact_id FROM public.communication_participants WHERE communication_id = $1 AND email = $2", [
      r.communication_id,
      EMAIL.dana,
    ]);
    expect(dana!["lp_contact_id"]).toBe(w.danaContact);
  });

  it("a suspended team member is not internal", async () => {
    const setStatus = (status: string) =>
      h.queryAsUser(
        USERS.owner,
        "UPDATE public.organization_members SET status = $3::text::public.org_member_status WHERE organization_id = $1 AND user_id = $2",
        [ORG_A, USERS.dealLead, status],
      );
    await setStatus("suspended");
    const r = await ingest(h, c, meeting("evt_m2", "m2", "09:00", [EMAIL.dana]));
    await setStatus("active");
    expect((await kinds(r.communication_id!))[0]).toEqual([EMAIL.internal, "unknown", null]);
  });

  it("re-matches on a newer upsert only", async () => {
    const late = "late.joiner@beaconendowment.example";
    const first = await ingest(h, c, meeting("evt_m3", "m3", "09:00", [late]));
    expect(await commRow(c, "m3")).toMatchObject({ match_state: "unmatched", unknown_participant_count: 1 });
    await insertContact(h, w.lp.beacon, late);
    expect(await commRow(c, "m3")).toMatchObject({ match_state: "unmatched" });
    expect((await ingest(h, c, meeting("evt_m4", "m3", "09:30", [late]))).result).toBe("applied");
    expect(await commRow(c, "m3")).toMatchObject({ match_state: "matched", unknown_participant_count: 0 });
    expect((await kinds(first.communication_id!))[1]).toEqual([late, "lp_contact", w.lp.beacon]);
  });

  it("deleting a contact keeps organization and institution and leaves the item on the timeline", async () => {
    const temp = "temp.contact@solsticepension.example";
    const contact = await insertContact(h, w.solstice, temp);
    const r = await ingest(h, c, meeting("evt_m5", "m5", "09:00", [temp]));
    await h.queryAsUser(USERS.owner, "DELETE FROM public.lp_contacts WHERE id = $1", [contact]);
    const [row] = await rows(
      "SELECT organization_id, lp_contact_id, lp_institution_id, participant_kind FROM public.communication_participants WHERE communication_id = $1 AND email = $2",
      [r.communication_id, temp],
    );
    expect(row).toEqual({
      organization_id: ORG_A, lp_contact_id: null, lp_institution_id: w.solstice, participant_kind: "lp_contact",
    });
    expect((await timeline(h, USERS.owner, w.solstice)).map((t) => t.id)).toContain(r.communication_id);
  });
});

describe("deal_lead visibility and timelines", () => {
  let c: string;
  let clean: string;
  let mixed: string;

  beforeAll(async () => {
    await retireConnections(h);
    c = await createConnection(h);
    clean = (await ingest(h, c, meeting("evt_c1", "clean", "09:00", [EMAIL.dana, EMAIL.noah, EMAIL.rafael]))).communication_id!;
    mixed = (await ingest(h, c, meeting("evt_x1", "mixed", "09:00", [EMAIL.dana, EMAIL.rafael, EMAIL.unknown]))).communication_id!;
  });

  const ids = async (user: string, institution: string) => (await timeline(h, user, institution)).map((t) => t.id);

  it("a clean multi-LP meeting is one row on both timelines, with every participant, for deal_lead", async () => {
    for (const user of [USERS.owner, USERS.dealLead]) {
      for (const institution of [w.lp.beacon, w.solstice]) {
        expect((await ids(user, institution)).filter((id) => id === clean)).toHaveLength(1);
      }
      expect(await visibleRows(h, user, clean)).toEqual([1, 4]);
    }
    expect(await count("public.communications", "connection_id = $1 AND provider_communication_id = 'clean'", [c])).toBe(1);
    expect(await commRow(c, "clean")).toMatchObject({ matched_institution_count: 2, unknown_participant_count: 0 });
    expect((await participants(clean)).map((p) => p["deal_lead_visible"])).toEqual([true, true, true, true]);
  });

  it("an unknown participant withholds the whole communication from deal_lead", async () => {
    expect(await visibleRows(h, USERS.owner, mixed)).toEqual([1, 4]);
    expect(await visibleRows(h, USERS.admin, mixed)).toEqual([1, 4]);
    expect(await visibleRows(h, USERS.dealLead, mixed)).toEqual([0, 0]);
    for (const institution of [w.lp.beacon, w.solstice]) {
      expect(await ids(USERS.owner, institution)).toContain(mixed);
      expect(await ids(USERS.dealLead, institution)).not.toContain(mixed);
    }
    expect((await participants(mixed)).map((p) => p["deal_lead_visible"])).toEqual([false, false, false, false]);
  });

  it("an unmatched communication without unknown participants is still hidden from deal_lead", async () => {
    const r = await ingest(h, c, meeting("evt_u1", "unmatched", "09:00", [EMAIL.shared]));
    expect(await commRow(c, "unmatched")).toMatchObject({ match_state: "unmatched", unknown_participant_count: 0 });
    expect(await visibleRows(h, USERS.owner, r.communication_id!)).toEqual([1, 2]);
    expect(await visibleRows(h, USERS.dealLead, r.communication_id!)).toEqual([0, 0]);
  });

  it("an update that adds or removes an unknown participant flips visibility atomically", async () => {
    const first = await ingest(h, c, meeting("evt_f1", "flip", "09:00", [EMAIL.dana]));
    const id = first.communication_id!;
    expect(await visibleRows(h, USERS.dealLead, id)).toEqual([1, 2]);
    await ingest(h, c, meeting("evt_f2", "flip", "09:10", [EMAIL.dana, EMAIL.unknown]));
    expect(await visibleRows(h, USERS.dealLead, id)).toEqual([0, 0]);
    await ingest(h, c, meeting("evt_f3", "flip", "09:20", [EMAIL.dana]));
    expect(await visibleRows(h, USERS.dealLead, id)).toEqual([1, 2]);
    expect((await participants(id)).map((p) => p["deal_lead_visible"])).toEqual([true, true]);
  });

  it("a deleted communication disappears for every role, including the tombstone row", async () => {
    const r = await ingest(h, c, meeting("evt_z1", "gone", "09:00", [EMAIL.dana]));
    await ingest(h, c, deletion("evt_z2", "gone", "10:00"));
    for (const user of [USERS.owner, USERS.admin, USERS.dealLead]) {
      expect(await visibleRows(h, user, r.communication_id!)).toEqual([0, 0]);
      expect(await ids(user, w.lp.beacon)).not.toContain(r.communication_id);
    }
  });

  it("pages by (occurred_at, id) without gaps or repeats and clamps the limit", async () => {
    const connection = await createConnection(h);
    for (let i = 0; i < 53; i += 1) {
      // Pairs share occurred_at, so the id tie-break is exercised.
      const day = String(1 + Math.floor(i / 2)).padStart(2, "0");
      await ingest(h, connection, meeting(`evt_p${i}`, `page${i}`, "09:00", [EMAIL.noah], {
        occurred_at: `2027-01-${day}T10:00:00Z`,
        ends_at: `2027-01-${day}T11:00:00Z`,
      }));
    }
    const institution = w.lp.beacon;
    expect(await timeline(h, USERS.owner, institution, { limit: 1000 })).toHaveLength(51);
    expect(await timeline(h, USERS.owner, institution)).toHaveLength(51);
    expect(await timeline(h, USERS.owner, institution, { limit: 0 })).toHaveLength(1);

    const seen: string[] = [];
    let beforeAt: string | null = null;
    let beforeId: string | null = null;
    for (;;) {
      const page: { id: string; occurred_at: Date }[] = await timeline(h, USERS.owner, institution, {
        beforeAt,
        beforeId,
        limit: 7,
      });
      if (page.length === 0) break;
      seen.push(...page.map((p) => p.id));
      const last = page[page.length - 1]!;
      beforeAt = last.occurred_at.toISOString();
      beforeId = last.id;
    }
    const all = await rows<{ id: string }>(
      `SELECT c.id FROM public.communications c WHERE c.deleted_at IS NULL AND c.organization_id = $1
         AND EXISTS (SELECT 1 FROM public.communication_participants p WHERE p.communication_id = c.id AND p.lp_institution_id = $2)
       ORDER BY c.occurred_at DESC, c.id DESC`,
      [ORG_A, institution],
    );
    expect(seen).toEqual(all.map((r) => r.id));
  });
});

describe("guards behind the ingest flag, and cascades", () => {
  let c: string;
  let id: string;
  let deleted: string;

  beforeAll(async () => {
    await retireConnections(h);
    c = await createConnection(h);
    id = (await ingest(h, c, meeting("evt_q1", "guarded", "09:00", [EMAIL.dana]))).communication_id!;
    deleted = (await ingest(h, c, deletion("evt_q2", "guarded_gone", "09:00"))).communication_id!;
  });

  it("without the flag even the table owner cannot write communications, participants or events", async () => {
    for (const sql of [
      `UPDATE public.communications SET subject = 'x' WHERE id = '${id}'`,
      `UPDATE public.communication_participants SET display_name = 'x' WHERE communication_id = '${id}'`,
      `DELETE FROM public.communication_participants WHERE communication_id = '${id}'`,
      `INSERT INTO public.communications (organization_id, connection_id, kind, provider_communication_id, provider_updated_at, last_provider_event_id, deleted_at)
       VALUES ('${ORG_A}', '${c}', 'email', 'direct', now(), 'e', now())`,
      `INSERT INTO public.communication_participants (organization_id, communication_id, position, role, email, participant_kind, deal_lead_visible)
       VALUES ('${ORG_A}', '${id}', 40, 'attendee', 'x@y.example', 'unknown', false)`,
      `INSERT INTO public.webhook_events (organization_id, connection_id, provider_event_id, event_type, communication_kind, provider_communication_id, provider_updated_at, payload_sha256, key_version, signed_at, outcome, communication_id)
       VALUES ('${ORG_A}', '${c}', 'direct', 'communication.upsert', 'meeting', 'guarded', now(), sha256('x'), 1, now(), 'applied', '${id}')`,
    ]) {
      await expectPostgresErrorCode(h.queryAsAdmin(sql), "42501");
    }
  });

  it("the flag does not outlive an ingest call", async () => {
    await expectPostgresErrorCode(
      h.db.transaction(async (tx) => {
        await tx.query("SELECT public.ingest_sync_event($1, 1, now(), $2::text::jsonb)", [
          c,
          JSON.stringify(meeting("evt_flag", "flag", "09:00", [EMAIL.dana])),
        ]);
        await tx.query("UPDATE public.communications SET subject = 'x' WHERE id = $1", [id]);
      }),
      "42501",
    );
  });

  it("with the flag: identity is immutable, time never goes back, tombstones are frozen, no deletes", async () => {
    for (const set of [
      `organization_id = '${ORG_B}'`,
      "id = gen_random_uuid()",
      "connection_id = gen_random_uuid()",
      "kind = 'email'",
      "provider_communication_id = 'renamed'",
      "created_at = now() - interval '1 day'",
      "provider_updated_at = provider_updated_at - interval '1 second'",
    ]) {
      await expectPostgresErrorCode(
        adminWithCoreFlag(h, `UPDATE public.communications SET ${set} WHERE id = $1`, [id]),
        "42501",
      );
    }
    await expectPostgresErrorCode(
      adminWithCoreFlag(h, "UPDATE public.communications SET last_provider_event_id = 'x' WHERE id = $1", [deleted]),
      "42501",
    );
    await expectPostgresErrorCode(adminWithCoreFlag(h, "DELETE FROM public.communications WHERE id = $1", [deleted]), "42501");
    // A live row may not lose its match state (a NULL CHECK result would otherwise pass).
    await expectPostgresErrorCode(
      adminWithCoreFlag(h, "UPDATE public.communications SET match_state = NULL WHERE id = $1", [id]),
      "23514",
    );
  });

  it("participants and ledger rows cannot be updated even with the flag", async () => {
    for (const sql of [
      "UPDATE public.communication_participants SET deal_lead_visible = false WHERE communication_id = $1",
      // Nulling the contact is only the FK action of a real contact delete.
      "UPDATE public.communication_participants SET lp_contact_id = NULL WHERE communication_id = $1 AND lp_contact_id IS NOT NULL",
      "UPDATE public.webhook_events SET outcome = 'deleted' WHERE communication_id = $1",
      "DELETE FROM public.webhook_events WHERE communication_id = $1",
    ]) {
      await expectPostgresErrorCode(adminWithCoreFlag(h, sql, [id]), "42501");
    }
  });

  it("an organization delete cascades through every sync table", async () => {
    const connection = await createConnection(h, { user: USERS.outsider, org: ORG_B });
    await ingest(h, connection, meeting("evt_org1", "org1", "09:00", [EMAIL.other, EMAIL.unknown]));
    await ingest(h, connection, deletion("evt_org2", "org2", "09:00"));
    for (const table of TABLES) {
      expect(await count(`public.${table}`, "organization_id = $1", [ORG_B])).toBeGreaterThan(0);
    }
    await h.queryAsAdmin("DELETE FROM public.organizations WHERE id = $1", [ORG_B]);
    for (const table of TABLES) {
      expect(await count(`public.${table}`, "organization_id = $1", [ORG_B])).toBe(0);
    }
  });
});
