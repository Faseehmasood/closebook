import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceContextBySlug: vi.fn(),
  listSyncConnections: vi.fn(),
  listRecentWebhookEvents: vi.fn(),
  listUnmatchedCommunications: vi.fn(),
  getCommunicationDetail: vi.fn(),
  listLpCommunications: vi.fn(),
  listSuggestionsForCommunication: vi.fn(),
  listAnalyzableDeals: vi.fn(),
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
vi.mock("@/actions/sync-connections", () => ({
  createSyncConnectionAction: vi.fn(),
  rotateSyncConnectionKeyAction: vi.fn(),
  disableSyncConnectionAction: vi.fn(),
}));
vi.mock("@/actions/ai-suggestions", () => ({
  analyzeCommunicationAction: vi.fn(),
  approveAiSuggestionAction: vi.fn(),
  dismissAiSuggestionAction: vi.fn(),
}));
vi.mock("@/lib/services/ai-suggestions", () => ({
  listSuggestionsForCommunication: mocks.listSuggestionsForCommunication,
  listAnalyzableDeals: mocks.listAnalyzableDeals,
}));
vi.mock("@/lib/services/organizations", () => ({
  getWorkspaceContextBySlug: mocks.getWorkspaceContextBySlug,
}));
vi.mock("@/lib/services/sync-connections", () => ({
  WEBHOOK_EVENTS_DEFAULT_LIMIT: 20,
  listSyncConnections: mocks.listSyncConnections,
  listRecentWebhookEvents: mocks.listRecentWebhookEvents,
}));
vi.mock("@/lib/services/communications", () => ({
  listUnmatchedCommunications: mocks.listUnmatchedCommunications,
  getCommunicationDetail: mocks.getCommunicationDetail,
  listLpCommunications: mocks.listLpCommunications,
}));

import CommunicationDetailPage from "@/app/app/[orgSlug]/communications/[communicationId]/page";
import UnmatchedPage from "@/app/app/[orgSlug]/communications/unmatched/page";
import SyncSettingsPage from "@/app/app/[orgSlug]/settings/sync/page";
import type {
  CommunicationDetailDTO,
  SyncConnectionDTO,
} from "@/lib/schemas/communications";
import type { OrgMemberRole } from "@/lib/schemas/organizations";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONNECTION = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
const COMM = "dddddddd-dddd-4ddd-8ddd-dddddddddd01";
const LP = "22222222-2222-4222-8222-222222222222";
const TS = "2026-03-15T14:30:00Z";
const SLUG = "alderbrook";

const connection: SyncConnectionDTO = {
  id: CONNECTION,
  label: "Kestrel mailbox",
  provider: "synthetic",
  status: "active",
  currentKeyVersion: 2,
  previousKeyExpiresAt: "2026-03-16T14:30:00Z",
  createdAt: TS,
  disabledAt: null,
  lastEventReceivedAt: TS,
};

const detail: CommunicationDetailDTO = {
  id: COMM,
  kind: "email",
  subject: "Fund IV follow-up",
  snippet: null,
  bodyText: '<script>alert("x")</script>\n<img src=x onerror=alert(1)>',
  occurredAt: TS,
  endsAt: null,
  participantCount: 2,
  matchedInstitutionCount: 1,
  unknownParticipantCount: 0,
  droppedParticipantCount: 0,
  participants: [
    {
      id: "p1",
      position: 0,
      role: "from",
      email: "avery@beacon.example",
      displayName: "Avery Quinn",
      kind: "lp_contact",
      lpContactId: "33333333-3333-4333-8333-333333333333",
      lpInstitutionId: LP,
      lpInstitutionName: "Beacon Endowment",
    },
    {
      id: "p2",
      position: 1,
      role: "to",
      email: "team@alderbrook.example",
      displayName: null,
      kind: "internal",
      lpContactId: null,
      lpInstitutionId: null,
      lpInstitutionName: null,
    },
  ],
};

function context(role: OrgMemberRole, isSandbox = false): unknown {
  return {
    organization: { id: ORG, slug: SLUG, name: "Alderbrook Capital Partners", isSandbox },
    currentMembership: { role },
  };
}

const params = Promise.resolve({ orgSlug: SLUG });
const renderSync = async (search: Record<string, string | string[]> = {}): Promise<string> =>
  renderToStaticMarkup(
    await SyncSettingsPage({ params, searchParams: Promise.resolve(search) }),
  );
const renderUnmatched = async (search: Record<string, string> = {}): Promise<string> =>
  renderToStaticMarkup(await UnmatchedPage({ params, searchParams: Promise.resolve(search) }));
const detailPage = (): Promise<React.JSX.Element> =>
  CommunicationDetailPage({ params: Promise.resolve({ orgSlug: SLUG, communicationId: COMM }) });

const READERS = [
  "listSyncConnections",
  "listRecentWebhookEvents",
  "listUnmatchedCommunications",
  "getCommunicationDetail",
  "listLpCommunications",
  "listSuggestionsForCommunication",
  "listAnalyzableDeals",
] as const;

function expectNoReaders(): void {
  for (const reader of READERS) expect(mocks[reader], reader).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "synthetic-anon-key-for-tests-only");
  mocks.listSyncConnections.mockResolvedValue({ connections: [connection], droppedRowCount: 0 });
  mocks.listRecentWebhookEvents.mockResolvedValue({
    events: [
      { receivedAt: TS, eventType: "communication.upsert", communicationKind: "email", outcome: "applied" },
    ],
    droppedRowCount: 0,
  });
  mocks.listUnmatchedCommunications.mockResolvedValue({ items: [], nextCursor: null, droppedRowCount: 0 });
  mocks.getCommunicationDetail.mockResolvedValue(detail);
  mocks.listSuggestionsForCommunication.mockResolvedValue({
    items: [],
    droppedRowCount: 0,
    truncated: false,
  });
  mocks.listAnalyzableDeals.mockResolvedValue({ deals: [], droppedRowCount: 0, truncated: false });
});

describe("external LP routing", () => {
  it.each([
    ["settings/sync", () => SyncSettingsPage({ params })],
    ["communications/unmatched", () => UnmatchedPage({ params })],
    ["communication detail", detailPage],
  ])("redirects away from %s before any reader", async (_name, render) => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("external_lp"));
    await expect(render()).rejects.toThrow(`NEXT_REDIRECT:/app/${SLUG}/vdr`);
    expectNoReaders();
  });
});

describe("deal lead", () => {
  it.each([
    ["settings/sync", () => renderSync()],
    ["communications/unmatched", () => renderUnmatched()],
  ])("sees a restricted state on %s and no reader runs", async (_name, render) => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("deal_lead"));
    const html = await render();
    expect(html).toContain("Access Restricted");
    expect(html).not.toContain("<button");
    expectNoReaders();
  });

  it("may view a communication that RLS returns", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("deal_lead"));
    const html = renderToStaticMarkup(await detailPage());
    expect(html).toContain("Fund IV follow-up");
    expect(html).toContain("<span>LPs</span>");
    expect(html).not.toContain("/communications/unmatched");
    expect(html.toLowerCase()).not.toMatch(/(?<!aria-)hidden/);
  });

  it("gets not-found for a withheld communication", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("deal_lead"));
    mocks.getCommunicationDetail.mockResolvedValue(null);
    await expect(detailPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("communication detail", () => {
  it("renders the body as escaped plain text inside a pre-wrap block", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    const html = renderToStaticMarkup(await detailPage());
    expect(html).toMatch(/<pre class="whitespace-pre-wrap[^"]*">&lt;script&gt;/);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("LP contact");
    expect(html).toContain("Internal");
    expect(html).toContain(`href="/app/${SLUG}/lps/${LP}"`);
    expect(html).toContain("Beacon Endowment");
    expect(html).toContain("Matched when received");
    expect(html).toContain("14:30 UTC");
  });
});

describe("sync settings", () => {
  it("owner: connection row, ingest URL, deliveries and enabled controls", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    const html = await renderSync();
    expect(html).toContain("https://project.supabase.test/functions/v1/sync-ingest");
    expect(html).toContain("Kestrel mailbox");
    expect(html).toContain("Mar 16, 2026, 14:30 UTC");
    expect(html).toContain("Applied");
    expect(html).toContain("Rotate key");
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
    expect(html).not.toContain("cbsk_");
    expect(mocks.listRecentWebhookEvents).toHaveBeenCalledWith(ORG, CONNECTION);
  });

  it("sandbox: read-only notice and every write control disabled", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner", true));
    const html = await renderSync();
    expect(html).toContain("Read-only sandbox");
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(3);
    for (const button of buttons) expect(button).toContain('disabled=""');
  });

  it("empty state has a create CTA", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("admin"));
    mocks.listSyncConnections.mockResolvedValue({ connections: [], droppedRowCount: 0 });
    const html = await renderSync();
    expect(html).toContain("No sync connections yet");
    expect(html).toContain("Create your first connection");
    expect(mocks.listRecentWebhookEvents).not.toHaveBeenCalled();
  });

  it("dropped connections: warns, marks the count partial and never claims emptiness", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.listSyncConnections.mockResolvedValue({ connections: [connection], droppedRowCount: 2 });
    const partial = await renderSync();
    expect(partial).toContain("some connections are not shown and the active count is partial");
    expect(partial).toMatch(/At least (<!-- -->)?1(<!-- -->)? of/);

    mocks.listSyncConnections.mockResolvedValue({ connections: [], droppedRowCount: 1 });
    const none = await renderSync();
    expect(none).toContain("some connections are not shown");
    expect(none).not.toContain("No sync connections yet");
    expect(none).toContain("New connection");
  });

  it("dropped deliveries: warns and never claims emptiness", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.listRecentWebhookEvents.mockResolvedValue({ events: [], droppedRowCount: 3 });
    const html = await renderSync();
    expect(html).toMatch(/3(<!-- -->)? delivery record\(s\) failed validation/);
    expect(html).not.toContain("No deliveries yet");
  });

  it("a failed delivery read is a warning, not an empty state", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.listRecentWebhookEvents.mockRejectedValue(new Error("raw database canary"));
    const html = await renderSync();
    expect(html).toContain("Recent deliveries could not be loaded");
    expect(html).not.toContain("No deliveries yet");
    expect(html).not.toContain("canary");
  });

  it.each([
    ["a matching id", "cccccccc-cccc-4ccc-8ccc-cccccccccc03", "cccccccc-cccc-4ccc-8ccc-cccccccccc03"],
    ["an unknown id (first active)", "cccccccc-cccc-4ccc-8ccc-cccccccccc99", CONNECTION],
    [
      "an array value (its first entry)",
      ["cccccccc-cccc-4ccc-8ccc-cccccccccc03", CONNECTION],
      "cccccccc-cccc-4ccc-8ccc-cccccccccc03",
    ],
  ])("?connection= with %s", async (_name, requested, expected) => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.listSyncConnections.mockResolvedValue({
      connections: [
        {
          ...connection,
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccc02",
          status: "disabled",
          disabledAt: TS,
        },
        connection,
        { ...connection, id: "cccccccc-cccc-4ccc-8ccc-cccccccccc03", label: "Solstice calendar" },
      ],
      droppedRowCount: 0,
    });
    await renderSync({ connection: requested });
    expect(mocks.listRecentWebhookEvents).toHaveBeenCalledTimes(1);
    expect(mocks.listRecentWebhookEvents).toHaveBeenCalledWith(ORG, expected);
  });

  it("a failed read is a warning, so the page and any open dialog stay mounted", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.listSyncConnections.mockRejectedValue(new Error("raw database canary"));
    const html = await renderSync();
    expect(html).toContain("could not be loaded");
    expect(html).not.toContain("No sync connections yet");
    expect(html).not.toContain("canary");
  });
});

describe("unmatched communications", () => {
  const item = {
    id: COMM,
    kind: "meeting",
    subject: "Intro call",
    snippet: "Synthetic notes",
    occurredAt: TS,
    endsAt: null,
    participantCount: 2,
    matchedInstitutionCount: 0,
    unknownParticipantCount: 2,
  };

  it("passes the parsed ?before= cursor to the reader and links older and newest", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
    mocks.listUnmatchedCommunications.mockResolvedValue({
      items: [item],
      nextCursor: { occurredAt: "2026-03-01T00:00:00+00:00", id: COMM },
      droppedRowCount: 1,
    });
    const html = await renderUnmatched({ before: `${TS}_${COMM}` });
    expect(mocks.listUnmatchedCommunications).toHaveBeenCalledWith(ORG, { occurredAt: TS, id: COMM });
    expect(html).toContain("Intro call");
    expect(html).toContain("failed validation");
    expect(html).toContain("before=2026-03-01T00%3A00%3A00%2B00%3A00_");
    expect(html).toContain(">Newest</a>");
  });

  it("shows an empty state", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("admin"));
    const html = await renderUnmatched();
    expect(html).toContain("No unmatched communications");
    expect(html).toContain("Email &amp; meeting sync");
  });
});
