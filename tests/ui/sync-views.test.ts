import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ listLpCommunications: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("@/lib/services/communications", () => ({
  listLpCommunications: mocks.listLpCommunications,
}));

import { LpCommunicationsSection } from "@/components/communications/lp-communications-section";
import {
  WorkspaceMobileNav,
  WorkspaceSidebar,
} from "@/components/workspace/workspace-sidebar";
import type { OrgMemberRole } from "@/lib/schemas/organizations";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LP = "22222222-2222-4222-8222-222222222222";
const COMM = "dddddddd-dddd-4ddd-8ddd-dddddddddd01";
const TS = "2026-03-15T14:30:00Z";
const SLUG = "alderbrook";
const EMPTY = "No synced communications matched when received.";

async function renderSection(search: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(
    await LpCommunicationsSection({
      orgSlug: SLUG,
      organizationId: ORG,
      institutionId: LP,
      searchParams: search,
    }),
  );
}

const item = {
  id: COMM,
  kind: "email",
  subject: null,
  snippet: "Synthetic snippet",
  occurredAt: TS,
  endsAt: null,
  participantCount: 2,
  matchedInstitutionCount: 1,
  unknownParticipantCount: 0,
};

describe("LP communications timeline", () => {
  beforeEach(() => {
    mocks.listLpCommunications.mockResolvedValue({ items: [], nextCursor: null, droppedRowCount: 0 });
  });

  it("shows the exact empty state and honest matching copy", async () => {
    const html = await renderSection();
    expect(html).toContain(EMPTY);
    expect(html).toContain("Matched when received");
    expect(html).toContain("appear when you reload");
    expect(mocks.listLpCommunications).toHaveBeenCalledWith(ORG, LP, null);
  });

  it("partial: warns about dropped rows and keeps the valid ones", async () => {
    mocks.listLpCommunications.mockResolvedValue({ items: [item], nextCursor: null, droppedRowCount: 2 });
    const html = await renderSection();
    expect(html).toContain("2 communication record(s) failed validation");
    expect(html).toContain("(No subject)");
    expect(html).toContain(`/app/${SLUG}/communications/${COMM}`);
    expect(html).not.toContain(EMPTY);
  });

  it("does not claim emptiness when every row was dropped", async () => {
    mocks.listLpCommunications.mockResolvedValue({ items: [], nextCursor: null, droppedRowCount: 1 });
    const html = await renderSection();
    expect(html).toContain("failed validation");
    expect(html).not.toContain(EMPTY);
  });

  it("a failed read is a section warning, not an empty state", async () => {
    mocks.listLpCommunications.mockRejectedValue(new Error("raw canary"));
    const html = await renderSection();
    expect(html).toContain("Communications could not be loaded");
    expect(html).not.toContain(EMPTY);
    expect(html).not.toContain("canary");
  });

  it("paginates with ?commBefore= and preserves other params", async () => {
    mocks.listLpCommunications.mockResolvedValue({
      items: [item],
      nextCursor: { occurredAt: TS, id: COMM },
      droppedRowCount: 0,
    });
    const html = await renderSection({ tab: "x", commBefore: `${TS}_${COMM}` });
    expect(mocks.listLpCommunications).toHaveBeenCalledWith(ORG, LP, { occurredAt: TS, id: COMM });
    expect(html).toContain(`href="/app/${SLUG}/lps/${LP}?tab=x&amp;commBefore=2026-03-15T14%3A30%3A00Z_`);
    expect(html).toContain(`href="/app/${SLUG}/lps/${LP}?tab=x"`);
  });
});

describe("sidebar visibility", () => {
  const render = (role: OrgMemberRole): string[] => {
    const common = { orgSlug: SLUG, role, pendingInvitationsCount: 0, canViewCrm: role !== "external_lp" };
    return [
      renderToStaticMarkup(
        React.createElement(WorkspaceSidebar, {
          ...common,
          orgName: "Alderbrook Capital Partners",
          baseCurrency: "USD",
          isSandbox: false,
        }),
      ),
      renderToStaticMarkup(React.createElement(WorkspaceMobileNav, common)),
    ];
  };

  it.each(["owner", "admin"] as const)("%s sees both links on desktop and mobile", (role) => {
    for (const html of render(role)) {
      expect(html).toContain(`href="/app/${SLUG}/communications/unmatched"`);
      expect(html).toContain(`href="/app/${SLUG}/settings/sync"`);
    }
  });

  it.each(["deal_lead", "external_lp"] as const)("%s sees neither link", (role) => {
    for (const html of render(role)) {
      expect(html).not.toContain("/communications");
      expect(html).not.toContain("/settings/sync");
    }
  });
});
