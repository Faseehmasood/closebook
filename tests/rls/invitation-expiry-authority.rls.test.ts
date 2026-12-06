import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  createSyntheticAuthUser,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
  SEED_USERS,
} from "./helpers/pglite-supabase-harness";

const ORG = {
  id: "22222222-2222-4222-8222-222222222205",
  slug: "tamarack-ridge-capital",
} as const;

const INVITE_SQL =
  "SELECT public.add_organization_member_by_email($1, $2, $3::public.org_member_role)::text AS result";
const ACCEPT_SQL = "SELECT id, role, status FROM public.accept_organization_invite($1)";
const LIST_SQL =
  "SELECT invitation_id, org_id, invited_role, invitation_expires_at FROM public.list_my_pending_invitations()";

describe("Cycle 2 Retry 2 (M-B): invitation expiry and inviter re-authorization", () => {
  let harness: PGliteSupabaseHarness;

  const uid = (n: number): string =>
    `88888888-8888-4888-8888-8888888888${String(n).padStart(2, "0")}`;

  const invitee = (n: number): { id: string; email: string } => ({
    id: uid(n),
    email: `invitee.${n}@tamarackridge.example`,
  });

  async function addInvitee(n: number): Promise<{ id: string; email: string }> {
    const u = invitee(n);
    await createSyntheticAuthUser(harness, u);
    return u;
  }

  /** Inserts a fictitious inviter account + active membership (admin context, no triggers on INSERT). */
  async function addMember(n: number, role: string): Promise<string> {
    const u = invitee(n);
    await createSyntheticAuthUser(harness, u);
    await harness.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, invited_by)
       VALUES ($1, $2, $3, $4::public.org_member_role, 'active', $5)`,
      [ORG.id, u.id, u.email, role, SEED_USERS.priya.id],
    );
    return u.id;
  }

  /** Plants an invitation directly as the superuser (never weakens the production trigger). */
  async function plantInvitation(opts: {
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
      [ORG.id, opts.email, opts.role, opts.invitedBy, opts.createdDaysAgo ?? 0, opts.expiresInDays],
    );
    return res.rows[0]!.id;
  }

  async function listFor(userId: string): Promise<{ invitation_id: string; invited_role: string }[]> {
    const res = await harness.queryAsUser<{ invitation_id: string; invited_role: string }>(userId, LIST_SQL);
    return res.rows;
  }

  async function accept(userId: string): Promise<unknown> {
    return harness.queryAsUser(userId, ACCEPT_SQL, [ORG.id]);
  }

  async function invitationFor(email: string): Promise<
    { id: string; invited_by: string; role: string; expires_in_days: number }[]
  > {
    const res = await harness.queryAsAdmin<{
      id: string;
      invited_by: string;
      role: string;
      expires_in_days: number;
    }>(
      `SELECT id, invited_by, role::text AS role,
              (extract(epoch FROM (expires_at - now())) / 86400.0)::float8 AS expires_in_days
       FROM public.organization_invitations WHERE organization_id = $1 AND email = $2`,
      [ORG.id, email],
    );
    return res.rows;
  }

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
    await harness.queryAsAdmin(
      `INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by)
       VALUES ($1, 'Tamarack Ridge Capital', $2, 'USD', false, $3)`,
      [ORG.id, ORG.slug, SEED_USERS.priya.id],
    );
    await harness.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, display_name, invited_by)
       VALUES ($1, $2, $3, 'owner', 'active', 'Priya Nair', $2)`,
      [ORG.id, SEED_USERS.priya.id, SEED_USERS.priya.email],
    );
  });

  afterAll(async () => {
    await harness.close();
  });

  it("(a)+(g) a valid invitation is listed with a ~14 day expiry and accepted", async () => {
    const u = await addInvitee(1);
    await harness.queryAsUser(SEED_USERS.priya.id, INVITE_SQL, [ORG.id, u.email, "deal_lead"]);

    const rows = await invitationFor(u.email);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.expires_in_days).toBeGreaterThan(13.99);
    expect(rows[0]!.expires_in_days).toBeLessThanOrEqual(14.0001);

    const exact = await harness.queryAsAdmin<{ span: string }>(
      "SELECT (expires_at - created_at)::text AS span FROM public.organization_invitations WHERE email = $1",
      [u.email],
    );
    expect(exact.rows[0]?.span).toBe("14 days");

    const listed = await harness.queryAsUser<{
      invitation_id: string;
      invitation_expires_at: string | Date;
    }>(u.id, LIST_SQL);
    expect(listed.rows).toHaveLength(1);
    expect(new Date(listed.rows[0]!.invitation_expires_at).getTime()).toBeGreaterThan(Date.now());

    const accepted = await harness.queryAsUser<{ role: string; status: string }>(u.id, ACCEPT_SQL, [ORG.id]);
    expect(accepted.rows[0]).toMatchObject({ role: "deal_lead", status: "active" });
  });

  it("(b) an expired invitation is not listed and cannot be accepted (uniform P0002), but inviters still see and can revoke it", async () => {
    const u = await addInvitee(2);
    const invitationId = await plantInvitation({
      email: u.email,
      role: "deal_lead",
      invitedBy: SEED_USERS.priya.id,
      createdDaysAgo: 20,
      expiresInDays: -6,
    });

    expect(await listFor(u.id)).toHaveLength(0);
    await expectPostgresErrorCode(accept(u.id), "P0002");

    // No member row was created.
    const members = await harness.queryAsAdmin(
      "SELECT id FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [ORG.id, u.id],
    );
    expect(members.rows).toHaveLength(0);

    // Inviters (RLS list) still see the expired row, with its expiry, so they can revoke it.
    const inviterView = await harness.queryAsUser<{ id: string; expires_at: string | Date }>(
      SEED_USERS.priya.id,
      "SELECT id, expires_at FROM public.organization_invitations WHERE id = $1",
      [invitationId],
    );
    expect(inviterView.rows).toHaveLength(1);
    expect(new Date(inviterView.rows[0]!.expires_at).getTime()).toBeLessThan(Date.now());

    await harness.queryAsUser(SEED_USERS.priya.id, "SELECT public.revoke_organization_invitation($1, $2)", [
      ORG.id,
      invitationId,
    ]);
    expect(await invitationFor(u.email)).toHaveLength(0);
  });

  it("(b2) the expiry CHECK rejects expires_at <= created_at", async () => {
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        `INSERT INTO public.organization_invitations (organization_id, email, role, invited_by, expires_at)
         VALUES ($1, 'bad.expiry@tamarackridge.example', 'external_lp', $2, now() - interval '1 day')`,
        [ORG.id, SEED_USERS.priya.id],
      ),
      "23514",
    );
  });

  it("(c) inviter removed from the org: invitation is not listed, cannot be accepted, but can still be revoked", async () => {
    const inviterId = await addMember(10, "admin");
    const u = await addInvitee(11);
    await harness.queryAsUser(inviterId, INVITE_SQL, [ORG.id, u.email, "external_lp"]);

    // Control: acceptable while the inviter is an active admin.
    expect(await listFor(u.id)).toHaveLength(1);

    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [ORG.id, inviterId],
    );

    expect(await listFor(u.id)).toHaveLength(0);
    await expectPostgresErrorCode(accept(u.id), "P0002");

    const orphan = (await invitationFor(u.email))[0]!;
    const view = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT id FROM public.organization_invitations WHERE id = $1",
      [orphan.id],
    );
    expect(view.rows).toHaveLength(1);
    await harness.queryAsUser(SEED_USERS.priya.id, "SELECT public.revoke_organization_invitation($1, $2)", [
      ORG.id,
      orphan.id,
    ]);
    expect(await invitationFor(u.email)).toHaveLength(0);
  });

  it("(d) inviter demoted from admin to a non-inviting role (or suspended): invitation cannot be accepted", async () => {
    const demoted = await addMember(12, "admin");
    const suspended = await addMember(13, "admin");
    const a = await addInvitee(14);
    const b = await addInvitee(15);
    await harness.queryAsUser(demoted, INVITE_SQL, [ORG.id, a.email, "external_lp"]);
    await harness.queryAsUser(suspended, INVITE_SQL, [ORG.id, b.email, "external_lp"]);
    expect(await listFor(a.id)).toHaveLength(1);
    expect(await listFor(b.id)).toHaveLength(1);

    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organization_members SET role = 'deal_lead' WHERE organization_id = $1 AND user_id = $2",
      [ORG.id, demoted],
    );
    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organization_members SET status = 'suspended' WHERE organization_id = $1 AND user_id = $2",
      [ORG.id, suspended],
    );

    expect(await listFor(a.id)).toHaveLength(0);
    expect(await listFor(b.id)).toHaveLength(0);
    await expectPostgresErrorCode(accept(a.id), "P0002");
    await expectPostgresErrorCode(accept(b.id), "P0002");
  });

  it("(e) owner-role invitation whose inviter was demoted owner -> admin cannot be accepted; the inviter's admin-grantable invitations still can", async () => {
    const owner2 = await addMember(16, "owner");
    const ownerInvitee = await addInvitee(17);
    const leadInvitee = await addInvitee(18);
    await harness.queryAsUser(owner2, INVITE_SQL, [ORG.id, ownerInvitee.email, "owner"]);
    await harness.queryAsUser(owner2, INVITE_SQL, [ORG.id, leadInvitee.email, "deal_lead"]);
    expect(await listFor(ownerInvitee.id)).toHaveLength(1);

    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
      [ORG.id, owner2],
    );

    // Owner invite: an admin may not grant owner, so it is dead.
    expect(await listFor(ownerInvitee.id)).toHaveLength(0);
    await expectPostgresErrorCode(accept(ownerInvitee.id), "P0002");
    const notMember = await harness.queryAsAdmin(
      "SELECT id FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [ORG.id, ownerInvitee.id],
    );
    expect(notMember.rows).toHaveLength(0);

    // Positive control (predicate is not over-strict): a deal_lead invite by an active admin is still valid.
    expect(await listFor(leadInvitee.id)).toHaveLength(1);
    const ok = await harness.queryAsUser<{ role: string }>(leadInvitee.id, ACCEPT_SQL, [ORG.id]);
    expect(ok.rows[0]?.role).toBe("deal_lead");
  });

  it("(f) re-invite after expiry or after the inviter lost authority succeeds with an identical response and the new invitation is accepted", async () => {
    const freshInvitee = await addInvitee(20);
    const fresh = await harness.queryAsUser<{ result: string }>(SEED_USERS.priya.id, INVITE_SQL, [
      ORG.id,
      freshInvitee.email,
      "external_lp",
    ]);

    // Expired row, then re-invite.
    const expiredInvitee = await addInvitee(21);
    const expiredId = await plantInvitation({
      email: expiredInvitee.email,
      role: "deal_lead",
      invitedBy: SEED_USERS.priya.id,
      createdDaysAgo: 30,
      expiresInDays: -16,
    });
    await expectPostgresErrorCode(accept(expiredInvitee.id), "P0002");

    const reinvite = await harness.queryAsUser<{ result: string }>(SEED_USERS.priya.id, INVITE_SQL, [
      ORG.id,
      expiredInvitee.email,
      "external_lp",
    ]);
    expect(reinvite.rows[0]?.result).toBe(fresh.rows[0]?.result);

    const replaced = await invitationFor(expiredInvitee.email);
    expect(replaced).toHaveLength(1);
    expect(replaced[0]!.id).not.toBe(expiredId);
    expect(replaced[0]!.role).toBe("external_lp"); // new role applies to the new invitation
    expect(replaced[0]!.expires_in_days).toBeGreaterThan(13.99);

    const accepted = await harness.queryAsUser<{ role: string }>(expiredInvitee.id, ACCEPT_SQL, [ORG.id]);
    expect(accepted.rows[0]?.role).toBe("external_lp");

    // Orphaned row (inviter lost authority), then re-invite by the owner.
    const exAdmin = await addMember(22, "deal_lead");
    const orphanInvitee = await addInvitee(23);
    await plantInvitation({
      email: orphanInvitee.email,
      role: "external_lp",
      invitedBy: exAdmin,
      expiresInDays: 10,
    });
    await expectPostgresErrorCode(accept(orphanInvitee.id), "P0002");
    const again = await harness.queryAsUser<{ result: string }>(SEED_USERS.priya.id, INVITE_SQL, [
      ORG.id,
      orphanInvitee.email,
      "deal_lead",
    ]);
    expect(again.rows[0]?.result).toBe(fresh.rows[0]?.result);
    expect((await invitationFor(orphanInvitee.email))[0]!.invited_by).toBe(SEED_USERS.priya.id);
    const orphanAccepted = await harness.queryAsUser<{ role: string }>(orphanInvitee.id, ACCEPT_SQL, [ORG.id]);
    expect(orphanAccepted.rows[0]?.role).toBe("deal_lead");

    // A still-honourable pending row is NOT replaced (original role + id kept, same response).
    const keepInvitee = await addInvitee(24);
    await harness.queryAsUser(SEED_USERS.priya.id, INVITE_SQL, [ORG.id, keepInvitee.email, "external_lp"]);
    const before = (await invitationFor(keepInvitee.email))[0]!;
    const repeat = await harness.queryAsUser<{ result: string }>(SEED_USERS.priya.id, INVITE_SQL, [
      ORG.id,
      keepInvitee.email,
      "admin",
    ]);
    expect(repeat.rows[0]?.result).toBe(fresh.rows[0]?.result);
    const after = (await invitationFor(keepInvitee.email))[0]!;
    expect(after.id).toBe(before.id);
    expect(after.role).toBe("external_lp");
  });

  it("(f2) the invite RPC output is identical for unknown addresses, for a stale re-invite", async () => {
    const unknown = await harness.queryAsUser<{ result: string }>(SEED_USERS.priya.id, INVITE_SQL, [
      ORG.id,
      "ghost.lp@tamarackridge.example",
      "external_lp",
    ]);
    const stale = await plantInvitation({
      email: "ghost.stale@tamarackridge.example",
      role: "external_lp",
      invitedBy: SEED_USERS.priya.id,
      createdDaysAgo: 40,
      expiresInDays: -26,
    });
    const staleRe = await harness.queryAsUser<{ result: string }>(SEED_USERS.priya.id, INVITE_SQL, [
      ORG.id,
      "ghost.stale@tamarackridge.example",
      "external_lp",
    ]);
    expect(staleRe.rows[0]?.result).toBe(unknown.rows[0]?.result);
    expect((await invitationFor("ghost.stale@tamarackridge.example"))[0]!.id).not.toBe(stale);
  });
});
