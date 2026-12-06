import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreateServerSupabaseClient, mockGetUser, mockRpc, mockFrom } = vi.hoisted(
  () => ({
    mockCreateServerSupabaseClient: vi.fn(),
    mockGetUser: vi.fn(),
    mockRpc: vi.fn(),
    mockFrom: vi.fn(),
  }),
);

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: mockCreateServerSupabaseClient,
}));

import {
  addOrganizationMemberAction,
  revokeOrganizationInvitationAction,
} from "@/actions/organizations";
import { revokeOrganizationInvitationSchema } from "@/lib/schemas/organizations";
import { listPendingInvitationsForOrg } from "@/lib/services/organizations";

const PRIYA_ID = "11111111-1111-4111-8111-111111111103";
const ORG_ID = "22222222-2222-4222-8222-222222222204";
const INVITATION_ID = "55555555-5555-4555-8555-555555555599";

describe("Cycle 2 Retry 1: invitation actions & services (Zod before DB, uniform responses)", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_redwood_crest_public_key_001";
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    mockGetUser.mockResolvedValue({
      data: { user: { id: PRIYA_ID, email: "priya.nair@solsticemunicipal.example" } },
      error: null,
    });
    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: { getUser: mockGetUser },
      rpc: mockRpc,
      from: mockFrom,
    });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("rejects invalid revoke payloads via Zod before reaching Supabase", async () => {
    expect(revokeOrganizationInvitationSchema.safeParse({ organizationId: "x", invitationId: "y" }).success).toBe(false);

    const bad = await revokeOrganizationInvitationAction({
      organizationId: "not-a-uuid",
      invitationId: INVITATION_ID,
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.code).toBe("VALIDATION_ERROR");
      expect(bad.fieldErrors?.["organizationId"]).toBeDefined();
    }
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("revokes via the revoke RPC and maps P0002 / 42501 / sandbox failures without leaking SQL", async () => {
    mockRpc.mockResolvedValueOnce({ data: { revoked: true }, error: null });
    const ok = await revokeOrganizationInvitationAction({
      organizationId: ORG_ID,
      invitationId: INVITATION_ID,
    });
    expect(ok).toEqual({ success: true, data: { revokedInvitationId: INVITATION_ID } });
    expect(mockRpc).toHaveBeenCalledWith("revoke_organization_invitation", {
      p_organization_id: ORG_ID,
      p_invitation_id: INVITATION_ID,
    });

    mockRpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: "INVITE_NOT_FOUND" } });
    expect(
      await revokeOrganizationInvitationAction({ organizationId: ORG_ID, invitationId: INVITATION_ID }),
    ).toMatchObject({ success: false, code: "INVITE_NOT_FOUND" });

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "FORBIDDEN: Admins cannot revoke owner invitations" },
    });
    expect(
      await revokeOrganizationInvitationAction({ organizationId: ORG_ID, invitationId: INVITATION_ID }),
    ).toEqual({
      success: false,
      error: "You do not have permission to revoke this invitation.",
      code: "FORBIDDEN",
    });

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "SANDBOX_LOCKED: Sandbox organizations cannot modify invitations" },
    });
    expect(
      await revokeOrganizationInvitationAction({ organizationId: ORG_ID, invitationId: INVITATION_ID }),
    ).toMatchObject({ success: false, code: "SANDBOX_LOCKED" });
  });

  it("invite action message is byte-identical to the SQL RPC message and never depends on account existence", async () => {
    const migration = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/20261203000001_init_multitenant_auth_rbac.sql"),
      "utf8",
    );
    const sqlMessage = /'message', '([^']+)'/.exec(migration)?.[1];
    expect(sqlMessage).toBeDefined();

    mockRpc.mockResolvedValue({ data: { accepted: true, message: sqlMessage }, error: null });
    const [existing, unknown] = await Promise.all([
      addOrganizationMemberAction({ organizationId: ORG_ID, email: "Nadia.Okafor@MeridianPension.example", role: "deal_lead" }),
      addOrganizationMemberAction({ organizationId: ORG_ID, email: "ghost@nowhere.example", role: "deal_lead" }),
    ]);
    expect(existing).toEqual({ success: true, data: { message: sqlMessage } });
    expect(unknown).toEqual(existing);
    expect(mockRpc).toHaveBeenCalledWith("add_organization_member_by_email", {
      p_organization_id: ORG_ID,
      p_email: "nadia.okafor@meridianpension.example",
      p_role: "deal_lead",
    });
  });

  it("listPendingInvitationsForOrg validates the org id, reads only explicit columns and maps rows", async () => {
    expect(await listPendingInvitationsForOrg("not-a-uuid")).toEqual([]);
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();

    const base = {
      organization_id: ORG_ID,
      invited_by: PRIYA_ID,
      created_at: "2026-02-01T00:00:00Z",
      expires_at: "2026-02-15T00:00:00+00:00",
      role: "external_lp",
    };
    const ids = [1, 2, 3, 4, 5, 6].map((n) => `55555555-5555-4555-8555-55555555550${n}`);
    mockRpc.mockResolvedValueOnce({
      data: [
        { ...base, id: ids[0], email: "active@borealisendowment.example", is_expired: false, is_acceptable: true },
        { ...base, id: ids[1], email: "expired@borealisendowment.example", is_expired: true, is_acceptable: false },
        { ...base, id: ids[2], email: "inactive@borealisendowment.example", is_expired: false, is_acceptable: false },
        // expired AND inviter lost authority -> expired wins
        { ...base, id: ids[3], email: "both@borealisendowment.example", is_expired: true, is_acceptable: false },
        { ...base, id: ids[4], email: "bad.role@borealisendowment.example", role: "superuser", is_expired: false, is_acceptable: true },
        { ...base, id: ids[5], email: "no.timezone@borealisendowment.example", expires_at: "2026-02-15T00:00:00", is_expired: false, is_acceptable: true },
      ],
      error: null,
    });

    const rows = await listPendingInvitationsForOrg(ORG_ID);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith("list_org_invitations", { p_organization_id: ORG_ID });
    // Rows failing Zod (unknown role, no timezone) are dropped.
    expect(rows.map((r) => [r.email.split("@")[0], r.status, r.isExpired])).toEqual([
      ["active", "active", false],
      ["expired", "expired", true],
      ["inactive", "inactive", false],
      ["both", "expired", true],
    ]);
    expect(rows[0]).toEqual({
      id: ids[0],
      organizationId: ORG_ID,
      email: "active@borealisendowment.example",
      role: "external_lp",
      invitedBy: PRIYA_ID,
      createdAt: "2026-02-01T00:00:00Z",
      expiresAt: "2026-02-15T00:00:00.000Z",
      status: "active",
      isExpired: false,
    });
  });

  it("listPendingInvitationsForOrg returns [] on RPC error or non-array data", async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "denied" } });
    expect(await listPendingInvitationsForOrg(ORG_ID)).toEqual([]);
    mockRpc.mockResolvedValueOnce({ data: { not: "an array" }, error: null });
    expect(await listPendingInvitationsForOrg(ORG_ID)).toEqual([]);
  });
});
