import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  fundStatusSchema,
  investmentStrategySchema,
  lpInstitutionTypeSchema,
  mapFundRow,
  mapLpContactRow,
  mapLpInstitutionRow,
  FUND_COLUMNS,
  LP_CONTACT_COLUMNS,
  LP_INSTITUTION_COLUMNS,
} from "@/lib/schemas/crm";
import {
  COBALT_ORG,
  createPGliteSupabaseHarness,
  expectPostgresErrorCode,
  listMigrationFiles,
  type PGliteSupabaseHarness,
  SEED_ORGS,
  SEED_USERS,
  seedCobaltRidgeOrg,
} from "./helpers/pglite-supabase-harness";

const MAX_SAFE = "9007199254740991";
const OVER_MAX_SAFE = "9007199254740992";

describe("Cycle 3 CRM: lifecycle, integrity, audit and seed", () => {
  let harness: PGliteSupabaseHarness;
  const owner = SEED_USERS.priya.id;

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
    await seedCobaltRidgeOrg(harness);
  });

  afterAll(async () => {
    await harness.close();
  });

  async function newInstitution(name: string): Promise<string> {
    const result = await harness.queryAsUser<{ id: string }>(
      owner,
      `INSERT INTO public.lp_institutions (organization_id, name, institution_type)
       VALUES ($1, $2, 'endowment') RETURNING id`,
      [COBALT_ORG.id, name],
    );
    return result.rows[0]!.id;
  }

  async function newContact(
    institutionId: string,
    fullName: string,
    email: string | null = null,
    isPrimary = false,
  ): Promise<string> {
    const result = await harness.queryAsUser<{ id: string }>(
      owner,
      `INSERT INTO public.lp_contacts (organization_id, lp_institution_id, full_name, email, is_primary)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [COBALT_ORG.id, institutionId, fullName, email, isPrimary],
    );
    return result.rows[0]!.id;
  }

  function asOwner(sql: string, params: unknown[] = []) {
    return harness.queryAsUser<Record<string, unknown>>(owner, sql, params);
  }

  async function primaryCount(institutionId: string): Promise<number> {
    const result = await harness.queryAsAdmin<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.lp_contacts WHERE lp_institution_id = $1 AND is_primary",
      [institutionId],
    );
    return result.rows[0]!.n;
  }

  async function expectArchivedRecord(operation: Promise<unknown>): Promise<void> {
    await expect(operation).rejects.toMatchObject({
      code: "42501",
      message: expect.stringMatching(/^ARCHIVED_RECORD:/),
    });
  }

  it("harness rejects a migration whose filename does not match the timestamp pattern", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "closebook-migrations-"));
    try {
      fs.writeFileSync(path.join(dir, "20261209000001_ok.sql"), "");
      fs.writeFileSync(path.join(dir, "20261208000001_ok.sql"), "");
      expect(listMigrationFiles(dir).map((p) => path.basename(p))).toEqual([
        "20261208000001_ok.sql",
        "20261209000001_ok.sql",
      ]);
      fs.writeFileSync(path.join(dir, "fix-funds.sql"), "");
      expect(() => listMigrationFiles(dir)).toThrow(/Invalid migration filename/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enum parity: Zod enums equal the database enums, in order", async () => {
    for (const [type, options] of [
      ["investment_strategy", investmentStrategySchema.options],
      ["fund_status", fundStatusSchema.options],
      ["lp_institution_type", lpInstitutionTypeSchema.options],
    ] as const) {
      const result = await harness.queryAsAdmin<{ label: string }>(
        `SELECT unnest(enum_range(NULL::public.${type}))::text AS label`,
      );
      expect(result.rows.map((r) => r.label)).toEqual([...options]);
    }
  });

  it("row schemas accept every seeded row as the database returns it", async () => {
    for (const [table, columns, map] of [
      ["funds", FUND_COLUMNS, mapFundRow],
      ["lp_institutions", LP_INSTITUTION_COLUMNS, mapLpInstitutionRow],
      ["lp_contacts", LP_CONTACT_COLUMNS, mapLpContactRow],
    ] as const) {
      // to_json mirrors PostgREST: bigint as number, timestamptz with offset, enum arrays as JSON arrays.
      const result = await harness.queryAsAdmin<{ row: unknown }>(
        `SELECT to_json(t) AS row FROM (SELECT ${columns} FROM public.${table}) t`,
      );
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.rows.filter((r) => map(r.row) === null)).toEqual([]);
    }
  });

  it("seed: expected CRM shape, and replaying seed.sql changes nothing", async () => {
    const shape = await harness.queryAsAdmin<Record<string, number>>(
      `SELECT
         (SELECT count(*)::int FROM public.lp_institutions WHERE organization_id = $1 AND archived_at IS NULL) AS redwood_active,
         (SELECT count(*)::int FROM public.lp_institutions WHERE organization_id = $2) AS solstice,
         (SELECT count(DISTINCT check_size_currency)::int FROM public.lp_institutions WHERE organization_id = $3) AS kestrel_currencies,
         (SELECT count(*)::int FROM public.lp_institutions WHERE organization_id = $3 AND archived_at IS NOT NULL) AS kestrel_archived,
         (SELECT count(*)::int FROM public.lp_institutions i JOIN public.organizations o ON o.name = i.name) AS tenant_names_reused`,
      [SEED_ORGS.redwoodSandbox.id, SEED_ORGS.solstice.id, SEED_ORGS.kestrel.id],
    );
    expect(shape.rows[0]).toEqual({
      redwood_active: 28,
      solstice: 3,
      kestrel_currencies: 3,
      kestrel_archived: 1,
      tenant_names_reused: 0,
    });

    const fingerprint = `SELECT
      (SELECT jsonb_agg(jsonb_build_array(id, row_version) ORDER BY id) FROM public.funds) AS funds,
      (SELECT jsonb_agg(jsonb_build_array(id, row_version) ORDER BY id) FROM public.lp_institutions) AS institutions,
      (SELECT jsonb_agg(jsonb_build_array(id, row_version, is_primary) ORDER BY id) FROM public.lp_contacts) AS contacts,
      (SELECT count(*)::int FROM public.audit_logs) AS audit`;
    const before = (await harness.queryAsAdmin(fingerprint)).rows[0];
    await harness.db.exec(fs.readFileSync(path.join(process.cwd(), "supabase/seed.sql"), "utf8"));
    expect((await harness.queryAsAdmin(fingerprint)).rows[0]).toEqual(before);
  });

  it("seed: no LP contact reuses a seeded auth user's email", async () => {
    const counts = await harness.queryAsAdmin<{ contacts: number; users: number }>(
      `SELECT
         (SELECT count(*)::int FROM public.lp_contacts WHERE email IS NOT NULL) AS contacts,
         (SELECT count(*)::int FROM auth.users WHERE email IS NOT NULL) AS users`,
    );
    expect(counts.rows[0]!.contacts).toBeGreaterThan(0);
    expect(counts.rows[0]!.users).toBeGreaterThan(0);

    const reused = await harness.queryAsAdmin<{ email: string }>(
      `SELECT c.email FROM public.lp_contacts c
       JOIN auth.users u ON lower(u.email) = lower(c.email)
       ORDER BY c.email`,
    );
    expect(reused.rows).toEqual([]);
  });

  it("ticket filter: inclusive boundaries, one-sided ranges, currency match, unknown sizes excluded", async () => {
    const million = 100_000_000;
    // Same predicates the directory service sends to PostgREST.
    const matches = async (currency: string, ticket: number, includeArchived = false): Promise<string[]> => {
      const result = await harness.queryAsUser<{ name: string }>(
        SEED_USERS.henrik.id,
        `SELECT name FROM public.lp_institutions
         WHERE organization_id = $1 AND ($4::boolean OR archived_at IS NULL)
           AND check_size_currency = $2 AND check_size_min_eff <= $3 AND check_size_max_eff >= $3
         ORDER BY name_key, id`,
        [SEED_ORGS.kestrel.id, currency, ticket, includeArchived],
      );
      return result.rows.map((r) => r.name.split(" ")[0]!);
    };

    expect(await matches("EUR", 10 * million)).toEqual(["Aurelia", "Drystone", "Elmhaven"]);
    expect(await matches("EUR", 10 * million - 1)).toEqual(["Drystone", "Elmhaven"]);
    expect(await matches("EUR", 50 * million)).toEqual(["Aurelia", "Drystone"]);
    expect(await matches("EUR", 50 * million + 1)).toEqual(["Drystone"]);
    expect(await matches("EUR", 5 * million)).toEqual(["Drystone", "Elmhaven"]);
    expect(await matches("EUR", 15 * million)).toEqual(["Aurelia", "Drystone", "Elmhaven"]);
    expect(await matches("EUR", 15 * million, true)).toEqual(["Aurelia", "Drystone", "Elmhaven", "Greycliff"]);
    expect(await matches("GBP", 10 * million)).toEqual(["Birchfield"]);
    expect(await matches("USD", 30 * million)).toEqual(["Castellan"]);
    expect(await matches("EUR", 1)).not.toContain("Foxglove");
  });

  it("7. archiving a primary contact clears is_primary and the CHECK forbids an archived primary", async () => {
    const institution = await newInstitution("Larkfield Archive Test Fund");
    const contact = await newContact(institution, "Primary Person", null, true);
    const archived = await asOwner(
      "UPDATE public.lp_contacts SET archived_at = now() WHERE id = $1 RETURNING is_primary, archived_by",
      [contact],
    );
    expect(archived.rows[0]).toEqual({ is_primary: false, archived_by: owner });
    await expectArchivedRecord(asOwner("UPDATE public.lp_contacts SET is_primary = true WHERE id = $1", [contact]));
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        `INSERT INTO public.lp_contacts (organization_id, lp_institution_id, full_name, is_primary, archived_at)
         VALUES ($1, $2, 'Impossible', true, now())`,
        [COBALT_ORG.id, institution],
      ),
      "23514",
    );
  });

  it("7. archived institutions block new contacts and contact edits, but allow archiving a contact", async () => {
    const institution = await newInstitution("Mossbank Parent Archive LP");
    const first = await newContact(institution, "Existing One", null, true);
    await asOwner("UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [institution]);

    await expectArchivedRecord(newContact(institution, "Too Late"));
    await expectArchivedRecord(asOwner("UPDATE public.lp_contacts SET title = 'x' WHERE id = $1", [first]));
    await expectArchivedRecord(
      asOwner("UPDATE public.lp_contacts SET archived_at = now(), full_name = 'Sneaky' WHERE id = $1", [first]),
    );
    const archived = await asOwner(
      "UPDATE public.lp_contacts SET archived_at = now() WHERE id = $1 RETURNING id",
      [first],
    );
    expect(archived.rows).toHaveLength(1);
    await expectArchivedRecord(asOwner("UPDATE public.lp_contacts SET archived_at = NULL WHERE id = $1", [first]));
  });

  it("7. archived rows are read-only; unarchive may carry only a new name/email, which resolves collisions", async () => {
    const original = await newInstitution("Nightjar Collision LP");
    await asOwner("UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [original]);
    await expectArchivedRecord(asOwner("UPDATE public.lp_institutions SET name = 'Edited' WHERE id = $1", [original]));
    await expectArchivedRecord(asOwner("UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [original]));
    await expectArchivedRecord(
      harness.queryAsAdmin("UPDATE public.lp_institutions SET name = 'Edited' WHERE id = $1", [original]),
    );
    await newInstitution("  nightjar   COLLISION lp ");
    await expectPostgresErrorCode(
      asOwner("UPDATE public.lp_institutions SET archived_at = NULL WHERE id = $1", [original]),
      "23505",
    );
    await expectArchivedRecord(
      asOwner(
        "UPDATE public.lp_institutions SET archived_at = NULL, name = 'Nightjar Renamed', country_code = 'US' WHERE id = $1",
        [original],
      ),
    );
    const restored = await asOwner(
      "UPDATE public.lp_institutions SET archived_at = NULL, name = 'Nightjar Renamed' WHERE id = $1 RETURNING name",
      [original],
    );
    expect(restored.rows[0]).toEqual({ name: "Nightjar Renamed" });

    const institution = await newInstitution("Osprey Email Collision LP");
    const old = await newContact(institution, "Old Holder", "shared@osprey.example");
    await asOwner("UPDATE public.lp_contacts SET archived_at = now() WHERE id = $1", [old]);
    await expectArchivedRecord(asOwner("UPDATE public.lp_contacts SET title = 'x' WHERE id = $1", [old]));
    await newContact(institution, "New Holder", "shared@osprey.example"); // reuse of archived email is fine
    await expectPostgresErrorCode(
      asOwner("UPDATE public.lp_contacts SET archived_at = NULL WHERE id = $1", [old]),
      "23505",
    );
    await expectArchivedRecord(
      asOwner("UPDATE public.lp_contacts SET archived_at = NULL, full_name = 'Renamed' WHERE id = $1", [old]),
    );
    const contact = await asOwner(
      "UPDATE public.lp_contacts SET archived_at = NULL, email = 'new@osprey.example' WHERE id = $1 RETURNING email",
      [old],
    );
    expect(contact.rows[0]).toEqual({ email: "new@osprey.example" });
  });

  it("archived funds are read-only except for a status-only restore", async () => {
    const created = await asOwner(
      `INSERT INTO public.funds (organization_id, name, strategy, currency, target_size_cents)
       VALUES ($1, 'Archive Rules Fund', 'secondaries', 'USD', 100) RETURNING id`,
      [COBALT_ORG.id],
    );
    const id = created.rows[0]!["id"];
    await asOwner("UPDATE public.funds SET status = 'archived' WHERE id = $1", [id]);
    await expectArchivedRecord(asOwner("UPDATE public.funds SET name = 'x2' WHERE id = $1", [id]));
    await expectArchivedRecord(asOwner("UPDATE public.funds SET status = 'raising', name = 'x2' WHERE id = $1", [id]));
    const restored = await asOwner("UPDATE public.funds SET status = 'raising' WHERE id = $1 RETURNING status", [id]);
    expect(restored.rows[0]).toEqual({ status: "raising" });
    const audit = await harness.queryAsAdmin<{ action: string }>(
      "SELECT action FROM public.audit_logs WHERE entity_id = $1 ORDER BY action",
      [id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      "fund.created",
      "fund.status_changed",
      "fund.status_changed",
    ]);
    await expectPostgresErrorCode(
      asOwner(
        `INSERT INTO public.funds (organization_id, name, strategy, currency, target_size_cents)
         VALUES ($1, ' archive  rules FUND', 'buyout', 'USD', 100)`,
        [COBALT_ORG.id],
      ),
      "23505",
    );
  });

  it("8. duplicate email within one institution fails; another institution may use it", async () => {
    const a = await newInstitution("Pinyon Email LP One");
    const b = await newInstitution("Pinyon Email LP Two");
    await newContact(a, "Same Address", "dup@pinyon.example");
    await expect(newContact(a, "Same Address Again", "dup@pinyon.example")).rejects.toMatchObject({
      code: "23505",
      message: expect.stringContaining('"uq_lp_contacts_org_institution_email_active"'),
    });
    await expect(newContact(b, "Elsewhere", "dup@pinyon.example")).resolves.toBeTruthy();
    await expectPostgresErrorCode(newContact(a, "Upper", "UPPER@pinyon.example"), "23514");
  });

  it("primary contact is single: nominating a new primary demotes the old one", async () => {
    const institution = await newInstitution("Quartz Primary LP");
    const first = await newContact(institution, "A First", null, true);
    const second = await newContact(institution, "B Second", null, true);
    const rows = await harness.queryAsAdmin<{ id: string }>(
      "SELECT id FROM public.lp_contacts WHERE lp_institution_id = $1 AND is_primary",
      [institution],
    );
    expect(rows.rows).toEqual([{ id: second }]);
    await asOwner("UPDATE public.lp_contacts SET is_primary = true WHERE id = $1", [first]);
    expect(await primaryCount(institution)).toBe(1);
  });

  it("9. a bulk is_primary=true statement errors and never leaves two primaries", async () => {
    for (const startWithPrimary of [true, false]) {
      const institution = await newInstitution(`Redstart Bulk LP ${String(startWithPrimary)}`);
      await newContact(institution, "A", null, startWithPrimary);
      await newContact(institution, "B");
      await newContact(institution, "C");
      await expect(
        asOwner("UPDATE public.lp_contacts SET is_primary = true WHERE lp_institution_id = $1", [institution]),
      ).rejects.toMatchObject({ code: expect.stringMatching(/^(27000|23505)$/) });
      expect(await primaryCount(institution)).toBe(startWithPrimary ? 1 : 0);
    }
  });

  it("10. immutable columns are rejected for clients (grants) and for every other caller (trigger)", async () => {
    const institution = await newInstitution("Sandpiper Immutable LP");
    const other = await newInstitution("Sandpiper Other LP");
    const contact = await newContact(institution, "Fixed");
    const fund = (
      await asOwner(
        `INSERT INTO public.funds (organization_id, name, strategy, currency, target_size_cents)
         VALUES ($1, 'Immutable Fund', 'buyout', 'USD', 100) RETURNING id`,
        [COBALT_ORG.id],
      )
    ).rows[0]!["id"] as string;

    const newId = "99999999-9999-4999-8999-999999999999";
    const common = [
      `id = '${newId}'`,
      `organization_id = '${SEED_ORGS.kestrel.id}'`,
      `created_by = '${newId}'`,
      "created_at = '2001-01-01T00:00:00Z'",
    ];
    const targets: Array<[string, string, string[]]> = [
      ["funds", fund, [...common, "currency = 'EUR'"]],
      ["lp_institutions", institution, common],
      ["lp_contacts", contact, [...common, `lp_institution_id = '${other}'`]],
    ];
    for (const [table, id, assignments] of targets) {
      for (const assignment of assignments) {
        const sql = `UPDATE public.${table} SET ${assignment} WHERE id = $1`;
        await expectPostgresErrorCode(asOwner(sql, [id]), "42501");
        await expect(harness.queryAsAdmin(sql, [id])).rejects.toMatchObject({
          code: "42501",
          message: expect.stringMatching(/^IMMUTABLE_COLUMN:/),
        });
      }
      await expectPostgresErrorCode(asOwner(`UPDATE public.${table} SET row_version = 99 WHERE id = $1`, [id]), "42501");
      await expectPostgresErrorCode(asOwner(`UPDATE public.${table} SET updated_by = $1`, [newId]), "42501");
    }

    for (const column of ["id", "created_by", "row_version"]) {
      const value = column === "row_version" ? "7" : `'${newId}'`;
      for (const sql of [
        `INSERT INTO public.funds (${column}, organization_id, name, strategy, currency, target_size_cents)
         VALUES (${value}, '${COBALT_ORG.id}', 'Forged', 'buyout', 'USD', 1)`,
        `INSERT INTO public.lp_institutions (${column}, organization_id, name, institution_type)
         VALUES (${value}, '${COBALT_ORG.id}', 'Forged', 'bank')`,
        `INSERT INTO public.lp_contacts (${column}, organization_id, lp_institution_id, full_name)
         VALUES (${value}, '${COBALT_ORG.id}', '${institution}', 'Forged')`,
      ]) {
        await expectPostgresErrorCode(asOwner(sql), "42501");
      }
    }
  });

  it("11. LP institution and contact audit metadata holds only ids and column names", async () => {
    const institution = await newInstitution("Tanager Confidential Endowment");
    const contact = await newContact(institution, "Secret Person", "secret.person@tanager.example", true);
    await asOwner("UPDATE public.lp_contacts SET phone = '+1 555 019 9999', full_name = 'Renamed Secret' WHERE id = $1", [contact]);
    await asOwner("UPDATE public.lp_institutions SET name = 'Tanager Renamed Endowment' WHERE id = $1", [institution]);
    await asOwner("DELETE FROM public.lp_contacts WHERE id = $1", [contact]);

    const logs = await harness.queryAsAdmin<{
      action: string;
      actor_user_id: string;
      metadata: Record<string, unknown>;
    }>(
      "SELECT action, actor_user_id, metadata FROM public.audit_logs WHERE entity_id = ANY($1::uuid[])",
      [[institution, contact]],
    );
    expect(logs.rows.length).toBe(5);
    for (const log of logs.rows) {
      expect(log.actor_user_id).toBe(owner);
      expect(
        Object.keys(log.metadata).filter(
          (key) => !["lp_institution_id", "lp_contact_id", "changed_fields"].includes(key),
        ),
      ).toEqual([]);
      expect(JSON.stringify(log.metadata)).not.toMatch(/Tanager|Secret|@|555/);
    }
    const contactUpdate = logs.rows.find((l) => l.action === "lp_contact.updated");
    expect(contactUpdate?.metadata["changed_fields"]).toEqual(["full_name", "phone"]);

    const allCrm = await harness.queryAsAdmin(
      `SELECT id FROM public.audit_logs
       WHERE entity_type IN ('lp_institution', 'lp_contact') AND metadata::text LIKE '%@%'`,
    );
    expect(allCrm.rows).toHaveLength(0);
  });

  it("12. a non-sandbox organization with CRM data cascades on delete; a sandbox organization still cannot", async () => {
    const nadia = SEED_USERS.nadia.id;
    const org = await harness.queryAsUser<{ id: string }>(
      nadia,
      "SELECT id FROM public.create_organization_with_owner('Umber Hill Partners', 'umber-hill-partners', 'USD', 'Nadia Okafor')",
    );
    const orgId = org.rows[0]!.id;
    await harness.queryAsUser(
      nadia,
      `INSERT INTO public.funds (organization_id, name, strategy, currency, target_size_cents)
       VALUES ($1, 'Umber Fund', 'buyout', 'USD', 100)`,
      [orgId],
    );
    const institution = await harness.queryAsUser<{ id: string }>(
      nadia,
      `INSERT INTO public.lp_institutions (organization_id, name, institution_type)
       VALUES ($1, 'Vireo Foundation', 'foundation') RETURNING id`,
      [orgId],
    );
    await harness.queryAsUser(
      nadia,
      `INSERT INTO public.lp_contacts (organization_id, lp_institution_id, full_name, is_primary)
       VALUES ($1, $2, 'Wren Contact', true)`,
      [orgId, institution.rows[0]!.id],
    );
    const deleted = await harness.queryAsUser(
      nadia,
      "DELETE FROM public.organizations WHERE id = $1 RETURNING id",
      [orgId],
    );
    expect(deleted.rows).toHaveLength(1);
    for (const table of ["funds", "lp_institutions", "lp_contacts", "audit_logs"]) {
      const left = await harness.queryAsAdmin(
        `SELECT id FROM public.${table} WHERE organization_id = $1`,
        [orgId],
      );
      expect(left.rows).toHaveLength(0);
    }

    await expect(
      harness.queryAsAdmin("DELETE FROM public.organizations WHERE id = $1", [SEED_ORGS.redwoodSandbox.id]),
    ).rejects.toMatchObject({ message: expect.stringMatching(/^SANDBOX_LOCKED:/) });
  });

  it("13. money, ticket-range and mandate constraints", async () => {
    const fund = (target: string, hardCap: string = "NULL") =>
      asOwner(
        `INSERT INTO public.funds (organization_id, name, strategy, currency, target_size_cents, hard_cap_cents)
         VALUES ($1, 'Constraint ' || gen_random_uuid(), 'buyout', 'USD', ${target}, ${hardCap})`,
        [COBALT_ORG.id],
      );
    await expectPostgresErrorCode(fund("0"), "23514");
    await expectPostgresErrorCode(fund(OVER_MAX_SAFE), "23514");
    await expectPostgresErrorCode(fund("100", "99"), "23514");
    await expectPostgresErrorCode(fund("100", OVER_MAX_SAFE), "23514");
    await expect(fund(MAX_SAFE, MAX_SAFE)).resolves.toBeTruthy();

    const institution = (currency: string, min: string, max: string, strategies = "'{}'") =>
      asOwner(
        `INSERT INTO public.lp_institutions
           (organization_id, name, institution_type, check_size_currency, check_size_min_cents, check_size_max_cents, mandate_strategies)
         VALUES ($1, 'Constraint ' || gen_random_uuid(), 'bank', ${currency}, ${min}, ${max}, ${strategies})`,
        [COBALT_ORG.id],
      );
    for (const operation of [
      () => institution("'USD'", "0", "NULL"),
      () => institution("'USD'", "NULL", "0"),
      () => institution("'USD'", OVER_MAX_SAFE, "NULL"),
      () => institution("'USD'", "NULL", OVER_MAX_SAFE),
      () => institution("'USD'", "200", "100"),
      () => institution("NULL", "100", "NULL"),
      () => institution("'USD'", "NULL", "NULL"),
      () => institution("NULL", "NULL", "NULL", "ARRAY['buyout', NULL]::public.investment_strategy[]"),
      () => institution("NULL", "NULL", "NULL", "'{{buyout},{secondaries}}'"),
    ]) {
      await expectPostgresErrorCode(operation(), "23514");
    }

    const created = await asOwner(
      `INSERT INTO public.lp_institutions (organization_id, name, institution_type, mandate_strategies)
       VALUES ($1, 'Xenops Sorting LP', 'bank', '{secondaries,buyout,secondaries,venture_capital,buyout}')
       RETURNING id, mandate_strategies::text[] AS s`,
      [COBALT_ORG.id],
    );
    expect(created.rows[0]!["s"]).toEqual(["buyout", "venture_capital", "secondaries"]);
    const updated = await asOwner(
      `UPDATE public.lp_institutions SET mandate_strategies = '{special_situations,real_estate,real_estate}'
       WHERE id = $1 RETURNING mandate_strategies::text[] AS s`,
      [created.rows[0]!["id"]],
    );
    expect(updated.rows[0]!["s"]).toEqual(["real_estate", "special_situations"]);

    const contactSql = (column: string, value: string) =>
      asOwner(
        `INSERT INTO public.lp_contacts (organization_id, lp_institution_id, full_name, ${column})
         VALUES ($1, $2, 'Constraint Contact', ${value})`,
        [COBALT_ORG.id, created.rows[0]!["id"]],
      );
    await expectPostgresErrorCode(contactSql("phone", "'abc-defg'"), "23514");
    await expectPostgresErrorCode(contactSql("email", "'not-an-email'"), "23514");
  });
});
