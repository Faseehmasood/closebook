import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceContextBySlug: vi.fn(),
  listOrganizationAuditLogs: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
}));
vi.mock("@/actions/organizations", () => ({ acceptOrganizationInviteAction: vi.fn() }));
vi.mock("@/lib/services/organizations", () => ({
  getWorkspaceContextBySlug: mocks.getWorkspaceContextBySlug,
  listOrganizationAuditLogs: mocks.listOrganizationAuditLogs,
}));
vi.mock("@/lib/services/funds", async () => {
  const crm = await import("@/lib/schemas/crm");
  return { getCrmCapabilities: crm.deriveCrmCapabilities };
});

import WorkspaceHomePage from "@/app/app/[orgSlug]/page";
import ActivityPage from "@/app/app/[orgSlug]/settings/activity/page";
import {
  WorkspaceMobileNav,
  WorkspaceSidebar,
} from "@/components/workspace/workspace-sidebar";
import type { AuditLogDTO, OrgMemberRole } from "@/lib/schemas/organizations";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SLUG = "redwood-crest";
const DEAL_LEAD_NOTE = "Invitation events are visible to owners and admins.";
const DEVELOPER_WORDS = /RLS|Row-Level|auth\.uid|trigger|RBAC|Postgres|tenant|audit_logs|Cycle \d|coming soon/i;
const params = { params: Promise.resolve({ orgSlug: SLUG }) };

function context(role: OrgMemberRole, isSandbox = false): unknown {
  return {
    organization: { id: ORG, slug: SLUG, name: "Redwood Crest Capital", isSandbox },
    currentMembership: { role, canViewAuditLogs: role !== "external_lp" },
    pendingInvitations: [],
  };
}

const entry = (index: number): AuditLogDTO => ({
  id: `cccccccc-cccc-4ccc-8ccc-${String(index).padStart(12, "0")}`,
  organizationId: ORG,
  actorUserId: null,
  action: "fund.updated",
  entityType: "fund",
  entityId: null,
  metadata: {},
  createdAt: "2026-03-15T14:30:00Z",
});

beforeEach(() => {
  mocks.listOrganizationAuditLogs.mockResolvedValue([entry(1)]);
});

const activity = async (): Promise<string> => renderToStaticMarkup(await ActivityPage(params));
const home = async (): Promise<string> => renderToStaticMarkup(await WorkspaceHomePage(params));

describe("Activity log page", () => {
  it("redirects an external LP before the log is read", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("external_lp"));
    await expect(activity()).rejects.toThrow(`NEXT_REDIRECT:/app/${SLUG}/vdr`);
    expect(mocks.listOrganizationAuditLogs).not.toHaveBeenCalled();
  });

  it("is not found without a membership, with no read", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(null);
    await expect(activity()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.listOrganizationAuditLogs).not.toHaveBeenCalled();
  });

  it.each(["owner", "admin", "deal_lead"] as const)("%s reads up to 100 entries", async (role) => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context(role));
    const html = await activity();
    expect(mocks.listOrganizationAuditLogs).toHaveBeenCalledWith(ORG, 100);
    expect(html).toContain("Activity log");
    expect(html.includes(DEAL_LEAD_NOTE)).toBe(role === "deal_lead");
    expect(html).not.toContain("latest 100");
    expect(html).not.toMatch(DEVELOPER_WORDS);
  });

  it("says it shows the latest 100 when the limit is reached", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.listOrganizationAuditLogs.mockResolvedValue(
      Array.from({ length: 100 }, (_value, index) => entry(index)),
    );
    expect(await activity()).toContain("Showing the latest 100 entries.");
  });
});

describe("Home", () => {
  it.each(["owner", "admin", "deal_lead"] as const)(
    "%s gets plain section links and no audit query",
    async (role) => {
      mocks.getWorkspaceContextBySlug.mockResolvedValue(context(role, true));
      const html = await home();
      expect(html).toContain("Redwood Crest Capital");
      expect(html).toContain("sample workspace");
      for (const path of ["review", "pipeline", "lps", "funds", "vdr", "settings/members", "settings/activity"]) {
        expect(html).toContain(`href="/app/${SLUG}/${path}"`);
      }
      expect(html.includes("/settings/sync")).toBe(role !== "deal_lead");
      expect(html.includes("/communications/unmatched")).toBe(role !== "deal_lead");
      expect(html).not.toMatch(DEVELOPER_WORDS);
      expect(mocks.listOrganizationAuditLogs).not.toHaveBeenCalled();
    },
  );

  it("redirects an external LP first", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("external_lp"));
    await expect(home()).rejects.toThrow(`NEXT_REDIRECT:/app/${SLUG}/vdr`);
  });
});

describe("navigation: desktop and mobile match for every role", () => {
  const links = (html: string): string[] =>
    [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1] ?? "").filter((href) => href !== "/");

  const paths: Record<OrgMemberRole, string[]> = {
    owner: ["", "/review", "/pipeline", "/lps", "/funds", "/vdr", "/communications/unmatched", "/settings/members", "/settings/sync", "/settings/activity"],
    admin: ["", "/review", "/pipeline", "/lps", "/funds", "/vdr", "/communications/unmatched", "/settings/members", "/settings/sync", "/settings/activity"],
    deal_lead: ["", "/review", "/pipeline", "/lps", "/funds", "/vdr", "/settings/members", "/settings/activity"],
    external_lp: ["/vdr"],
  };

  it.each(["owner", "admin", "deal_lead", "external_lp"] as const)("%s", (role) => {
    const common = {
      orgSlug: SLUG,
      role,
      pendingInvitationsCount: 2,
      canViewCrm: role !== "external_lp",
      pendingReviewCount: 3,
    };
    const desktop = renderToStaticMarkup(
      React.createElement(WorkspaceSidebar, {
        ...common,
        orgName: "Redwood Crest Capital",
        baseCurrency: "USD",
        isSandbox: false,
      }),
    );
    const mobile = renderToStaticMarkup(React.createElement(WorkspaceMobileNav, common));
    const expected = paths[role].map((path) => `/app/${SLUG}${path}`);
    expect(links(desktop)).toEqual(expected);
    expect(links(mobile)).toEqual(expected);
    expect(desktop).not.toContain("PostgreSQL");
    expect(desktop.includes("pending invitations")).toBe(role !== "external_lp");
  });
});
