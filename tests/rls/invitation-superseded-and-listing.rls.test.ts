import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  createSyntheticAuthUser,
  expectPostgresErrorCode,
  isBlocked,
  type PGliteSupabaseHarness,
  SEED_ORGS,
  SEED_USERS,
} from "./helpers/pglite-supabase-harness";

const ORG_A = { id: "22222222-2222-4222-8222-222222222206", slug: "juniper-hollow-capital" } as const;
const ORG_B = { id: "22222222-2222-4222-8222-222222222207", slug: "obsidian-lake-partners" } as const;

const INVITE_SQL =
  "SELECT public.add_organization_member_by_email($1, $2, $3::public.org_member_role)::text AS result";
const LIST_SQL =
  "SELECT id, email, role::text AS role, invited_by, is_expired, is_acceptable, expires_at FROM public.list_org_invitations($1)";
const ISO_FMT = `to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

interface ListRow {
  id: string;
  email: string;
  role: string;
  invited_by: string;
  is_expired: boolean;
  is_acceptable: boolean;
  expires_at: string | Date;
}

interface SupersededRow {
  id: string;
  actor_user_id: string | null;
  entity_type: string;
  entity_id: string;
  metadata: Record<string, unknown>;
}

describe("Cycle 2 final cleanup: superseded-invitation audit + owner/admin invitation listing", () => {
  let harness: PGliteSupabaseHarness;
  let counter = 0;

  const uid = (n: number): string =>
    `99999999-9999-4999-8999-9999999999${String(n).padStart(2, "0")}`;

  async function addUser(n: number): Promise<{ id: string; email: string }> {
    const u = { id: uid(n), email: `person.${n}@juniperhollow.example` };
    await createSyntheticAuthUser(harness, u);
    return u;
  }

  async function addMember(
    n: number,
    role: string,
    status = "active",
    orgId: string = ORG_A.id,
  ): Promise<string> {
    const u = await addUser(n);
    await harness.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, invited_by)
       VALUES ($1, $2, $3, $4::public.org_member_role, $5::public.org_member_status, $6)`,
      [orgId, u.id, u.email, role, status, SEED_USERS.priya.id],
    );
    return u.id;
  }

  /** Next fresh, unique invitee email (no auth.users row needed: the RPC never reads auth.users). */
  function nextEmail(): string {
    counter += 1;
    return `lp.contact.${counter}@juniperhollow.example`;
  }

  async function plant(opts: {
    orgId?: string;
    email: string;
    role: string;
    invitedBy: string;
    createdDaysAgo?: number;
    expiresInDays: number;
  }): Promise<string> {
    const res = await harness.queryAsAdmin<{ id: string }>(
      `INSERT INTO public.organization_invitations (organization_id, email, role, invited_by, created_at, updated_at, expires_at)
       VALUES ($1, $2, $3::public.org_member_role, $4,
               now() - make_interval(days => $5::int), now() - make_interval(days => $5::int),
               now() + make_interval(days => $6::int))
       RETURNING id`,
      [
        opts.orgId ?? ORG_A.id,
        opts.email,
        opts.role,
        opts.invitedBy,
        opts.createdDaysAgo ?? 0,
        opts.expiresInDays,
      ],
    );
    return res.rows[0]!.id;
  }

  async function invite(userId: string, email: string, role: string): Promise<string> {
    const res = await harness.queryAsUser<{ result: string }>(userId, INVITE_SQL, [ORG_A.id, email, role]);
    return res.rows[0]!.result;
  }

  async function superseded(orgId: string = ORG_A.id): Promise<SupersededRow[]> {
    const res = await harness.queryAsAdmin<SupersededRow>(
      `SELECT id, actor_user_id, entity_type, entity_id, metadata
       FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.invitation_superseded'
       ORDER BY created_at, id`,
      [orgId],
    );
    return res.rows;
  }

  async function auditCount(orgId: string = ORG_A.id): Promise<number> {
    const res = await harness.queryAsAdmin<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.audit_logs WHERE organization_id = $1",
      [orgId],
    );
    return res.rows[0]!.n;
  }

  async function invitationsFor(email: string): Promise<{ id: string; invited_by: string; iso: string }[]> {
    const res = await harness.queryAsAdmin<{ id: string; invited_by: string; iso: string }>(
      `SELECT id, invited_by, ${ISO_FMT} AS iso FROM public.organization_invitations
       WHERE organization_id = $1 AND email = $2`,
      [ORG_A.id, email],
    );
    return res.rows;
  }

  async function oldExpiryIso(id: string): Promise<string> {
    const res = await harness.queryAsAdmin<{ iso: string }>(
      `SELECT ${ISO_FMT} AS iso FROM public.organization_invitations WHERE id = $1`,
      [id],
    );
    return res.rows[0]!.iso;
  }

  async function listAs(userId: string, orgId: string = ORG_A.id): Promise<ListRow[]> {
    const res = await harness.queryAsUser<ListRow>(userId, LIST_SQL, [orgId]);
    return res.rows;
  }

  async function listFor(userId: string, email: string): Promise<ListRow> {
    const rows = (await listAs(userId)).filter((r) => r.email === email);
    expect(rows).toHaveLength(1);
    return rows[0]!;
  }

  const PRIYA = SEED_USERS.priya.id;
  const MARCUS = SEED_USERS.marcus.id;

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
    await harness.queryAsAdmin(
      `INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by)
       VALUES ($1, 'Juniper Hollow Capital', $2, 'USD', false, $3),
              ($4, 'Obsidian Lake Partners', $5, 'USD', false, $6)`,
      [ORG_A.id, ORG_A.slug, PRIYA, ORG_B.id, ORG_B.slug, MARCUS],
    );
    await harness.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, display_name, invited_by)
       VALUES ($1, $2, $3, 'owner', 'active', 'Priya Nair', $2),
              ($4, $5, $6, 'owner', 'active', 'Marcus Thorne', $5)`,
      [ORG_A.id, PRIYA, SEED_USERS.priya.email, ORG_B.id, MARCUS, SEED_USERS.marcus.email],
    );
  });

  afterAll(async () => {
    await harness.close();
  });

  // ---------------------------------------------------------------------------------------------
  // Item 2: member.invitation_superseded audit row
  // ---------------------------------------------------------------------------------------------
  describe("member.invitation_superseded audit row", () => {
    it("expired invitation replaced: exactly one superseded row with old id/role/inviter/expiry; new invitation exists", async () => {
      const email = nextEmail();
      const oldId = await plant({
        email,
        role: "deal_lead",
        invitedBy: PRIYA,
        createdDaysAgo: 20,
        expiresInDays: -6,
      });
      const expectedIso = await oldExpiryIso(oldId);
      const before = (await superseded()).length;

      await invite(PRIYA, email, "external_lp");

      const rows = (await superseded()).slice(before);
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.entity_type).toBe("organization_invitation");
      expect(row.entity_id).toBe(oldId);
      expect(row.actor_user_id).toBe(PRIYA);
      expect(row.metadata).toMatchObject({
        invitation_id: oldId,
        role: "deal_lead",
        invited_by: PRIYA,
        expires_at: expectedIso,
        reason: "expired",
      });
      expect(String(row.metadata["expires_at"])).toMatch(/Z$/);

      const fresh = await invitationsFor(email);
      expect(fresh).toHaveLength(1);
      expect(fresh[0]!.id).not.toBe(oldId);

      const invitedEvents = await harness.queryAsAdmin(
        "SELECT id FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.invited' AND entity_id = $2",
        [ORG_A.id, fresh[0]!.id],
      );
      expect(invitedEvents.rows).toHaveLength(1);
    });

    it("inviter lost authority: exactly one superseded row, reason inviter_not_authorized, actor is the replacing caller", async () => {
      const exAdmin = await addMember(1, "deal_lead");
      const replacer = await addMember(2, "admin");
      const email = nextEmail();
      const oldId = await plant({ email, role: "external_lp", invitedBy: exAdmin, expiresInDays: 10 });
      const expectedIso = await oldExpiryIso(oldId);
      const before = (await superseded()).length;

      await invite(replacer, email, "deal_lead");

      const rows = (await superseded()).slice(before);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.entity_id).toBe(oldId);
      expect(rows[0]!.actor_user_id).toBe(replacer);
      expect(rows[0]!.metadata).toMatchObject({
        invitation_id: oldId,
        role: "external_lp",
        invited_by: exAdmin,
        expires_at: expectedIso,
        reason: "inviter_not_authorized",
      });
      expect((await invitationsFor(email))[0]!.id).not.toBe(oldId);
    });

    it("expired AND inviter lost authority: reason is 'expired'", async () => {
      const exAdmin = await addMember(3, "external_lp");
      const email = nextEmail();
      const oldId = await plant({
        email,
        role: "deal_lead",
        invitedBy: exAdmin,
        createdDaysAgo: 30,
        expiresInDays: -2,
      });
      const before = (await superseded()).length;
      await invite(PRIYA, email, "deal_lead");
      const rows = (await superseded()).slice(before);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.entity_id).toBe(oldId);
      expect(rows[0]!.metadata["reason"]).toBe("expired");
    });

    it("re-send of a still-valid invitation: no superseded row, audit count unchanged, original invitation kept", async () => {
      const email = nextEmail();
      await invite(PRIYA, email, "external_lp");
      const original = (await invitationsFor(email))[0]!;
      const supersededBefore = (await superseded()).length;
      const auditBefore = await auditCount();

      await invite(PRIYA, email, "admin");

      expect((await superseded()).length).toBe(supersededBefore);
      expect(await auditCount()).toBe(auditBefore);
      expect((await invitationsFor(email))[0]!.id).toBe(original.id);
    });

    it("first-time invite: member.invited only, zero superseded", async () => {
      const email = nextEmail();
      const supersededBefore = (await superseded()).length;
      const auditBefore = await auditCount();

      await invite(PRIYA, email, "external_lp");

      expect((await superseded()).length).toBe(supersededBefore);
      expect(await auditCount()).toBe(auditBefore + 1);
    });

    it("RPC response is byte-identical for first-time, replaced-expired, replaced-unauthorized, re-send and already-member cases", async () => {
      const results: string[] = [];

      results.push(await invite(PRIYA, nextEmail(), "external_lp")); // first time

      const expiredEmail = nextEmail();
      await plant({ email: expiredEmail, role: "external_lp", invitedBy: PRIYA, createdDaysAgo: 20, expiresInDays: -1 });
      results.push(await invite(PRIYA, expiredEmail, "external_lp")); // replaced: expired

      const exAdmin = await addMember(4, "external_lp");
      const orphanEmail = nextEmail();
      await plant({ email: orphanEmail, role: "external_lp", invitedBy: exAdmin, expiresInDays: 5 });
      results.push(await invite(PRIYA, orphanEmail, "external_lp")); // replaced: unauthorized

      const resendEmail = nextEmail();
      await invite(PRIYA, resendEmail, "external_lp");
      results.push(await invite(PRIYA, resendEmail, "external_lp")); // re-send

      results.push(await invite(PRIYA, SEED_USERS.priya.email, "external_lp")); // already a member

      expect(new Set(results).size).toBe(1);
      expect(JSON.parse(results[0]!)).toMatchObject({ accepted: true });
    });

    it("cross-tenant: org B owner cannot read org A's superseded audit rows; org A owner can; rows stay immutable", async () => {
      expect((await superseded()).length).toBeGreaterThan(0);

      const asB = await harness.queryAsUser(
        MARCUS,
        "SELECT id FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.invitation_superseded'",
        [ORG_A.id],
      );
      expect(asB.rows).toHaveLength(0);

      const asA = await harness.queryAsUser(
        PRIYA,
        "SELECT id FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.invitation_superseded'",
        [ORG_A.id],
      );
      expect(asA.rows.length).toBe((await superseded()).length);

      // Immutable even for the superuser path used by the harness (trigger-enforced).
      await expectPostgresErrorCode(
        harness.queryAsAdmin(
          "UPDATE public.audit_logs SET metadata = '{}'::jsonb WHERE action = 'member.invitation_superseded'",
        ),
        "42501",
      );
      await expectPostgresErrorCode(
        harness.queryAsAdmin("DELETE FROM public.audit_logs WHERE action = 'member.invitation_superseded'"),
        "42501",
      );
      // And an authenticated owner cannot write audit rows at all.
      expect(
        await isBlocked(
          harness.queryAsUser(PRIYA, "DELETE FROM public.audit_logs WHERE action = 'member.invitation_superseded'"),
        ),
      ).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------------------------
  // Item 3: list_org_invitations
  // ---------------------------------------------------------------------------------------------
  describe("list_org_invitations (DB-computed eligibility)", () => {
    it("(a) unexpired + authorized inviter -> not expired, acceptable", async () => {
      const email = nextEmail();
      await invite(PRIYA, email, "deal_lead");
      const row = await listFor(PRIYA, email);
      expect(row).toMatchObject({ is_expired: false, is_acceptable: true, role: "deal_lead", invited_by: PRIYA });
      expect(new Date(row.expires_at).getTime()).toBeGreaterThan(Date.now());
    });

    it("(b) past expires_at -> expired", async () => {
      const email = nextEmail();
      await plant({ email, role: "external_lp", invitedBy: PRIYA, createdDaysAgo: 20, expiresInDays: -6 });
      const row = await listFor(PRIYA, email);
      expect(row).toMatchObject({ is_expired: true, is_acceptable: false });
    });

    it("(c) unexpired but inviter removed / demoted / suspended -> not expired, not acceptable", async () => {
      const removed = await addMember(10, "admin");
      const demoted = await addMember(11, "admin");
      const suspended = await addMember(12, "admin");
      const emails = { removed: nextEmail(), demoted: nextEmail(), suspended: nextEmail() };
      await invite(removed, emails.removed, "external_lp");
      await invite(demoted, emails.demoted, "external_lp");
      await invite(suspended, emails.suspended, "external_lp");
      for (const e of Object.values(emails)) {
        expect(await listFor(PRIYA, e)).toMatchObject({ is_expired: false, is_acceptable: true });
      }

      await harness.queryAsUser(
        PRIYA,
        "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
        [ORG_A.id, removed],
      );
      await harness.queryAsUser(
        PRIYA,
        "UPDATE public.organization_members SET role = 'deal_lead' WHERE organization_id = $1 AND user_id = $2",
        [ORG_A.id, demoted],
      );
      await harness.queryAsUser(
        PRIYA,
        "UPDATE public.organization_members SET status = 'suspended' WHERE organization_id = $1 AND user_id = $2",
        [ORG_A.id, suspended],
      );

      for (const e of Object.values(emails)) {
        expect(await listFor(PRIYA, e)).toMatchObject({ is_expired: false, is_acceptable: false });
      }
    });

    it("(d) expired AND inviter lost authority -> expired flag set (service maps this to 'expired')", async () => {
      const exInviter = await addMember(13, "external_lp");
      const email = nextEmail();
      await plant({ email, role: "deal_lead", invitedBy: exInviter, createdDaysAgo: 30, expiresInDays: -3 });
      expect(await listFor(PRIYA, email)).toMatchObject({ is_expired: true, is_acceptable: false });
    });

    it("(e) owner-role invitation whose inviter was demoted owner -> admin is not acceptable", async () => {
      const owner2 = await addMember(14, "owner");
      const ownerEmail = nextEmail();
      const leadEmail = nextEmail();
      await invite(owner2, ownerEmail, "owner");
      await invite(owner2, leadEmail, "deal_lead");
      await harness.queryAsUser(
        PRIYA,
        "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
        [ORG_A.id, owner2],
      );
      expect(await listFor(PRIYA, ownerEmail)).toMatchObject({ is_expired: false, is_acceptable: false });
      // positive control: an admin may still grant deal_lead
      expect(await listFor(PRIYA, leadEmail)).toMatchObject({ is_expired: false, is_acceptable: true });
    });

    it("(f) access: only ACTIVE owners/admins of the org get rows; everyone else gets zero rows or a denial", async () => {
      const email = nextEmail();
      await invite(PRIYA, email, "external_lp");

      const admin = await addMember(20, "admin");
      const dealLead = await addMember(21, "deal_lead");
      const lp = await addMember(22, "external_lp");
      const suspendedAdmin = await addMember(23, "admin", "suspended");
      const outsider = await addUser(24); // member of nothing

      expect((await listAs(PRIYA)).some((r) => r.email === email)).toBe(true);
      expect((await listAs(admin)).some((r) => r.email === email)).toBe(true);

      for (const denied of [dealLead, lp, suspendedAdmin, outsider.id, MARCUS /* owner of ANOTHER org */]) {
        expect(await listAs(denied)).toHaveLength(0);
      }

      // anon: EXECUTE revoked
      expect(await isBlocked(harness.queryAsAnon(LIST_SQL, [ORG_A.id]))).toBe(true);

      // sandbox-demo caller: no sandbox invitations exist in the seed, and she gets nothing from other orgs
      expect(await listAs(SEED_USERS.elena.id, ORG_A.id)).toHaveLength(0);
      expect(await listAs(SEED_USERS.elena.id, SEED_ORGS.solstice.id)).toHaveLength(0); // deal_lead there
      // Parity with the table's RLS in a sandbox org she OWNS: whatever the table shows, the RPC shows.
      await harness.queryAsAdmin(
        `INSERT INTO public.organization_invitations (organization_id, email, role, invited_by)
         VALUES ($1, 'sandbox.probe@redwoodcrest.example', 'external_lp', $2)`,
        [SEED_ORGS.redwoodSandbox.id, SEED_USERS.elena.id],
      );
      const viaTable = await harness.queryAsUser<{ id: string }>(
        SEED_USERS.elena.id,
        "SELECT id FROM public.organization_invitations WHERE organization_id = $1 ORDER BY id",
        [SEED_ORGS.redwoodSandbox.id],
      );
      const viaRpc = await listAs(SEED_USERS.elena.id, SEED_ORGS.redwoodSandbox.id);
      expect(viaRpc.map((r) => r.id).sort()).toEqual(viaTable.rows.map((r) => r.id).sort());
      // sandbox external_lp (Claire) is not an owner/admin there
      expect(await listAs(SEED_USERS.claire.id, SEED_ORGS.redwoodSandbox.id)).toHaveLength(0);

      // cross-tenant: org B's owner asking for org A, and A's owner asking for B
      expect(await listAs(MARCUS, ORG_A.id)).toHaveLength(0);
      expect(await listAs(PRIYA, ORG_B.id)).toHaveLength(0);
      // org B's own listing never includes org A rows
      await harness.queryAsUser(MARCUS, INVITE_SQL, [ORG_B.id, "orbit.contact@obsidianlake.example", "external_lp"]);
      const bRows = await listAs(MARCUS, ORG_B.id);
      expect(bRows.map((r) => r.email)).toEqual(["orbit.contact@obsidianlake.example"]);

      // null / unknown org id
      expect(
        (await harness.queryAsUser(PRIYA, "SELECT * FROM public.list_org_invitations(NULL)")).rows,
      ).toHaveLength(0);
    });

    it("(g) revoke still works on expired and inactive rows", async () => {
      const expiredEmail = nextEmail();
      const expiredId = await plant({ email: expiredEmail, role: "external_lp", invitedBy: PRIYA, createdDaysAgo: 20, expiresInDays: -6 });
      const exInviter = await addMember(30, "external_lp");
      const inactiveEmail = nextEmail();
      const inactiveId = await plant({ email: inactiveEmail, role: "external_lp", invitedBy: exInviter, expiresInDays: 8 });

      expect(await listFor(PRIYA, expiredEmail)).toMatchObject({ is_expired: true });
      expect(await listFor(PRIYA, inactiveEmail)).toMatchObject({ is_expired: false, is_acceptable: false });

      for (const id of [expiredId, inactiveId]) {
        await harness.queryAsUser(PRIYA, "SELECT public.revoke_organization_invitation($1, $2)", [ORG_A.id, id]);
      }
      const remaining = (await listAs(PRIYA)).filter((r) => [expiredEmail, inactiveEmail].includes(r.email));
      expect(remaining).toHaveLength(0);
    });

    it("(h) direct-table RLS SELECT is unchanged: owner/admin see rows; deal_lead, other-org owner and anon do not", async () => {
      const email = nextEmail();
      await invite(PRIYA, email, "external_lp");
      const sql = "SELECT id FROM public.organization_invitations WHERE organization_id = $1 AND email = $2";

      const asOwner = await harness.queryAsUser(PRIYA, sql, [ORG_A.id, email]);
      expect(asOwner.rows).toHaveLength(1);
      const asAdmin = await harness.queryAsUser(uid(20), sql, [ORG_A.id, email]);
      expect(asAdmin.rows).toHaveLength(1);
      expect((await harness.queryAsUser(uid(21), sql, [ORG_A.id, email])).rows).toHaveLength(0); // deal_lead
      expect((await harness.queryAsUser(uid(23), sql, [ORG_A.id, email])).rows).toHaveLength(0); // suspended admin
      expect((await harness.queryAsUser(MARCUS, sql, [ORG_A.id, email])).rows).toHaveLength(0);
      expect(await isBlocked(harness.queryAsAnon(sql, [ORG_A.id, email]))).toBe(true);

      // Table and RPC agree on the set of ids visible to the owner.
      const tableIds = (
        await harness.queryAsUser<{ id: string }>(
          PRIYA,
          "SELECT id FROM public.organization_invitations WHERE organization_id = $1",
          [ORG_A.id],
        )
      ).rows.map((r) => r.id);
      const rpcIds = (await listAs(PRIYA)).map((r) => r.id);
      expect(rpcIds.slice().sort()).toEqual(tableIds.slice().sort());
    });
  });
});
