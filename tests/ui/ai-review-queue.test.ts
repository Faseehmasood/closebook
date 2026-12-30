import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceContextBySlug: vi.fn(),
  getCommunicationDetail: vi.fn(),
  listReviewSuggestions: vi.fn(),
  listSuggestionsForCommunication: vi.fn(),
  listAnalyzableDeals: vi.fn(),
  countPendingSuggestions: vi.fn(),
  getCurrentAuthUser: vi.fn(),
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
vi.mock("@/actions/ai-suggestions", () => ({
  analyzeCommunicationAction: vi.fn(),
  approveAiSuggestionAction: vi.fn(),
  dismissAiSuggestionAction: vi.fn(),
}));
vi.mock("@/lib/services/organizations", () => ({
  getWorkspaceContextBySlug: mocks.getWorkspaceContextBySlug,
}));
vi.mock("@/lib/services/communications", () => ({
  getCommunicationDetail: mocks.getCommunicationDetail,
}));
vi.mock("@/lib/services/ai-suggestions", () => ({
  listReviewSuggestions: mocks.listReviewSuggestions,
  listSuggestionsForCommunication: mocks.listSuggestionsForCommunication,
  listAnalyzableDeals: mocks.listAnalyzableDeals,
  countPendingSuggestions: mocks.countPendingSuggestions,
}));
vi.mock("@/lib/services/auth", () => ({ getCurrentAuthUser: mocks.getCurrentAuthUser }));
vi.mock("@/lib/services/funds", () => ({
  getCrmCapabilities: ({ role }: { role: string }) => ({ canViewCrm: role !== "external_lp" }),
}));
vi.mock("@/components/workspace/workspace-topbar", () => ({ WorkspaceTopbar: () => null }));

import CommunicationDetailPage from "@/app/app/[orgSlug]/communications/[communicationId]/page";
import WorkspaceOrgLayout from "@/app/app/[orgSlug]/layout";
import ReviewQueuePage from "@/app/app/[orgSlug]/review/page";
import { dismissAiSuggestionAction } from "@/actions/ai-suggestions";
import { analyzeOutcomeView } from "@/components/review/analyze-button";
import { DismissDialog } from "@/components/review/dismiss-dialog";
import { refreshWhenOutdated, requiresFreshReview } from "@/components/review/review-runners";
import { splitByQuotes } from "@/components/review/review-view";
import {
  WorkspaceMobileNav,
  WorkspaceSidebar,
} from "@/components/workspace/workspace-sidebar";
import type { AnalyzableDealDTO, ReviewSuggestionDTO } from "@/lib/schemas/ai-suggestions";
import type { CommunicationDetailDTO } from "@/lib/schemas/communications";
import type { OrgMemberRole } from "@/lib/schemas/organizations";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMM = "dddddddd-dddd-4ddd-8ddd-dddddddddd01";
const DEAL = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01";
const SLUG = "alderbrook";
const TS = "2026-03-15T14:30:00Z";
const QUOTE = "We will commit $25M to Fund IV.";

function suggestion(
  overrides: Partial<ReviewSuggestionDTO> = {},
  deal: Partial<ReviewSuggestionDTO["deal"]> = {},
): ReviewSuggestionDTO {
  return {
    id: "ffffffff-ffff-4fff-8fff-ffffffffff01",
    status: "pending",
    proposedAmountCents: 2_500_000_000,
    finalAmountCents: null,
    currency: "USD",
    evidenceQuote: QUOTE,
    model: "gemini-helium",
    createdAt: TS,
    decidedAt: null,
    decidedByName: null,
    communication: { id: COMM, kind: "email", subject: "Fund IV follow-up", occurredAt: TS },
    deal: {
      id: DEAL,
      stage: "soft_circle",
      openAmountCents: 1_500_000_000,
      rowVersion: 3,
      fundId: "11111111-1111-4111-8111-111111111111",
      fundName: "Redwood Crest Fund IV",
      institutionId: "22222222-2222-4222-8222-222222222222",
      institutionName: "Beacon Endowment",
      ...deal,
    },
    ...overrides,
  };
}

const analyzableDeal: AnalyzableDealDTO = {
  id: DEAL,
  fundName: "Redwood Crest Fund IV",
  institutionName: "Beacon Endowment",
  stage: "soft_circle",
  openAmountCents: 1_500_000_000,
  currency: "USD",
};

function detail(bodyText: string | null): CommunicationDetailDTO {
  return {
    id: COMM,
    kind: "email",
    subject: "Fund IV follow-up",
    snippet: null,
    bodyText,
    occurredAt: TS,
    endsAt: null,
    participantCount: 0,
    matchedInstitutionCount: 1,
    unknownParticipantCount: 0,
    droppedParticipantCount: 0,
    participants: [],
  };
}

function context(role: OrgMemberRole, isSandbox = false): unknown {
  return {
    organization: {
      id: ORG,
      slug: SLUG,
      name: "Alderbrook Capital Partners",
      isSandbox,
      baseCurrency: "USD",
    },
    currentMembership: { role },
    memberships: [],
    pendingInvitations: [],
  };
}

const page = (items: ReviewSuggestionDTO[], extra: Record<string, unknown> = {}): unknown => ({
  items,
  nextCursor: null,
  droppedRowCount: 0,
  ...extra,
});

const renderQueue = async (search: Record<string, string> = {}): Promise<string> =>
  renderToStaticMarkup(
    await ReviewQueuePage({
      params: Promise.resolve({ orgSlug: SLUG }),
      searchParams: Promise.resolve(search),
    }),
  );
const communicationPage = (): Promise<React.JSX.Element> =>
  CommunicationDetailPage({ params: Promise.resolve({ orgSlug: SLUG, communicationId: COMM }) });
const renderCommunication = async (): Promise<string> =>
  renderToStaticMarkup(await communicationPage());

/** The opening tag of the button with this visible label. */
function button(html: string, label: string): string {
  const match = html.match(new RegExp(`<button[^>]*>(?:<span>)?${label}(?:</span>)?</button>`));
  expect(match, label).not.toBeNull();
  return (match as RegExpMatchArray)[0];
}

beforeEach(() => {
  mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner"));
  mocks.listReviewSuggestions.mockResolvedValue(page([suggestion()]));
  mocks.getCommunicationDetail.mockResolvedValue(detail(`Hello.\n${QUOTE}\nRegards`));
  mocks.listSuggestionsForCommunication.mockResolvedValue({
    items: [],
    droppedRowCount: 0,
    truncated: false,
  });
  mocks.listAnalyzableDeals.mockResolvedValue({
    deals: [analyzableDeal],
    droppedRowCount: 0,
    truncated: false,
  });
  mocks.countPendingSuggestions.mockResolvedValue(2);
  mocks.getCurrentAuthUser.mockResolvedValue({ isSandboxDemo: false });
});

describe("review queue", () => {
  it.each(["owner", "admin", "deal_lead"] as const)("%s sees the card and controls", async (role) => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context(role));
    const html = await renderQueue();
    expect(html).toMatch(/<blockquote[^>]*>We will commit \$25M to Fund IV\.<\/blockquote>/);
    expect(html).toContain("Soft circle, $15,000,000");
    expect(html).toContain("Proposed soft circle");
    expect(html).toContain("$25,000,000");
    expect(html).toContain("Beacon Endowment");
    expect(html).toContain("Redwood Crest Fund IV");
    expect(html).toContain("gemini-helium");
    expect(html).toContain("Pending review");
    expect(html).toContain(`href="/app/${SLUG}/communications/${COMM}"`);
    for (const label of ["Approve", "Edit &amp; approve", "Dismiss"]) {
      expect(button(html, label)).not.toContain('disabled=""');
    }
    expect(mocks.listReviewSuggestions).toHaveBeenCalledWith({
      organizationId: ORG,
      status: "pending",
      cursor: null,
    });
  });

  it("redirects an external LP before any reader", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("external_lp"));
    await expect(renderQueue()).rejects.toThrow(`NEXT_REDIRECT:/app/${SLUG}/vdr`);
    await expect(communicationPage()).rejects.toThrow("NEXT_REDIRECT");
    for (const reader of [
      mocks.listReviewSuggestions,
      mocks.listSuggestionsForCommunication,
      mocks.listAnalyzableDeals,
    ]) {
      expect(reader).not.toHaveBeenCalled();
    }
  });

  it("shows a restricted state for a role without access", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("analyst" as OrgMemberRole));
    const html = await renderQueue();
    expect(html).toContain("Access Restricted");
    expect(html).not.toContain("<button");
    expect(mocks.listReviewSuggestions).not.toHaveBeenCalled();
  });

  it("sandbox: every decision is disabled with a linked, visible reason", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner", true));
    const html = await renderQueue();
    expect(html).toContain("Read-only sandbox");
    const reason = html.match(/<p id="([^"]+)"[^>]*>This is a read-only sandbox/);
    expect(reason).not.toBeNull();
    for (const label of ["Approve", "Edit &amp; approve", "Dismiss"]) {
      const tag = button(html, label);
      expect(tag).toContain('disabled=""');
      expect(tag).toContain(`aria-describedby="${reason?.[1]}"`);
    }
  });

  it.each(["hard_circle", "closed"] as const)("%s deal: only Dismiss is enabled", async (stage) => {
    mocks.listReviewSuggestions.mockResolvedValue(page([suggestion({}, { stage })]));
    const html = await renderQueue();
    expect(html).toContain("can no longer be applied");
    expect(button(html, "Approve")).toContain('disabled=""');
    expect(button(html, "Edit &amp; approve")).toContain('disabled=""');
    expect(button(html, "Dismiss")).not.toContain('disabled=""');
  });

  it("equal amount: Approve disabled, Edit and Dismiss stay", async () => {
    mocks.listReviewSuggestions.mockResolvedValue(
      page([suggestion({}, { openAmountCents: 2_500_000_000 })]),
    );
    const html = await renderQueue();
    expect(html).toContain("already soft circled at this amount");
    expect(button(html, "Approve")).toContain('disabled=""');
    expect(button(html, "Edit &amp; approve")).not.toContain('disabled=""');
    expect(button(html, "Dismiss")).not.toContain('disabled=""');
  });

  it("superseded: says the source changed, with no quote and no controls", async () => {
    mocks.listReviewSuggestions.mockResolvedValue(
      page([suggestion({ status: "superseded", evidenceQuote: null })]),
    );
    const html = await renderQueue({ status: "resolved" });
    expect(html).toContain("The source changed, so the quote was removed.");
    expect(html).toContain("Superseded");
    expect(html).not.toContain("<blockquote");
    expect(html).not.toContain("<button");
  });

  it("shows an empty state, and not when rows were dropped", async () => {
    mocks.listReviewSuggestions.mockResolvedValue(page([]));
    expect(await renderQueue()).toContain("Nothing to review");
    mocks.listReviewSuggestions.mockResolvedValue(page([], { droppedRowCount: 1 }));
    const partial = await renderQueue();
    expect(partial).toContain("failed validation");
    expect(partial).not.toContain("Nothing to review");
  });

  it("passes the cursor through and links older and newest", async () => {
    const id = "ffffffff-ffff-4fff-8fff-ffffffffff02";
    mocks.listReviewSuggestions.mockResolvedValue(
      page([suggestion()], { nextCursor: { createdAt: TS, id } }),
    );
    const html = await renderQueue({ status: "resolved", cursor: `${TS}_${id}` });
    expect(mocks.listReviewSuggestions).toHaveBeenCalledWith({
      organizationId: ORG,
      status: "resolved",
      cursor: { createdAt: TS, id },
    });
    expect(html).toContain("status=resolved&amp;cursor=2026-03-15T14%3A30%3A00Z_");
    expect(html).toContain(">Newest</a>");
  });

  it("renders HTML in a quote as text", async () => {
    mocks.listReviewSuggestions.mockResolvedValue(
      page([suggestion({ evidenceQuote: "<img src=x onerror=alert(1)>" })]),
    );
    const html = await renderQueue();
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
  });
});

describe("dismiss confirmation", () => {
  it("is not open until asked for", async () => {
    const html = await renderQueue();
    expect(html).not.toContain('role="dialog"');
    expect(dismissAiSuggestionAction).not.toHaveBeenCalled();
  });

  it("names the deal, says it is final, and puts Cancel before the destructive button", () => {
    const html = renderToStaticMarkup(
      React.createElement(DismissDialog, {
        organizationId: ORG,
        snapshot: {
          id: suggestion().id,
          institutionName: "Beacon Endowment",
          fundName: "Redwood Crest Fund IV",
          stage: "soft_circle",
          openAmountCents: 1_500_000_000,
          rowVersion: 3,
          proposedAmountCents: 2_500_000_000,
          currency: "USD",
        },
        onCancel: vi.fn(),
        onComplete: vi.fn(),
      }),
    );
    expect(html).toContain("Beacon Endowment, Redwood Crest Fund IV");
    expect(html).toContain("The deal will not change.");
    expect(html).toContain("This can&#x27;t be undone");
    expect(button(html, "Dismiss suggestion")).toContain('type="submit"');
    expect(html.indexOf(">Cancel</button>")).toBeGreaterThan(-1);
    expect(html.indexOf(">Cancel</button>")).toBeLessThan(html.indexOf("Dismiss suggestion"));
    expect(dismissAiSuggestionAction).not.toHaveBeenCalled();
  });
});

describe("multi-line quotes", () => {
  it.each([["LF", "\n"], ["CRLF", "\r\n"]])("%s: card keeps breaks and body is highlighted", async (_n, eol) => {
    const quote = `After our committee met,${eol}we will commit $25M to Fund IV.`;
    const item = suggestion({ evidenceQuote: quote });
    mocks.listReviewSuggestions.mockResolvedValue(page([item]));
    const card = await renderQueue();
    expect(card).toContain(`>${quote}</blockquote>`);
    expect(card).toMatch(/<blockquote class="whitespace-pre-wrap break-words/);

    mocks.getCommunicationDetail.mockResolvedValue(detail(`${eol}Hello.${eol}${quote}${eol}Regards`));
    mocks.listSuggestionsForCommunication.mockResolvedValue({
      items: [item],
      droppedRowCount: 0,
      truncated: false,
    });
    const html = await renderCommunication();
    expect(html).toContain(`text-foreground">${quote}</mark>`);
    expect(html).toMatch(/<pre [^>]*>Hello\./);
  });

  it("tells the reviewer to check the full message on pending cards only", async () => {
    const hint = "Check the full message before approving.";
    const pending = await renderQueue();
    expect(pending).toContain(hint);
    expect(pending).toContain("View source");
    mocks.listReviewSuggestions.mockResolvedValue(page([suggestion({ status: "approved" })]));
    expect(await renderQueue({ status: "resolved" })).not.toContain(hint);
  });
});

describe("outdated decisions", () => {
  it.each([
    ["ALREADY_DECIDED", 1],
    ["SOURCE_CHANGED", 1],
    ["STALE_WRITE", 0],
    ["FORBIDDEN", 0],
  ])("%s calls the action once and refreshes %i time(s) here", async (code, refreshes) => {
    const action = vi.fn().mockResolvedValue({ success: false, error: "x", code });
    const refresh = vi.fn();
    await refreshWhenOutdated(action, refresh)({});
    expect(action).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(refreshes);
    expect(requiresFreshReview(code)).toBe(code !== "FORBIDDEN");
  });
});

describe("communication page", () => {
  it("offers Analyze with the only deal preselected and the Gemini notice", async () => {
    const html = await renderCommunication();
    expect(button(html, "Analyze")).not.toContain('disabled=""');
    expect(html).toContain(`<option value="${DEAL}" selected="">`);
    expect(html).toContain("Analyzing sends this text to Google Gemini.");
    expect(html).not.toContain("<mark");
  });

  it("highlights the evidence quote and shows the suggestion", async () => {
    mocks.listSuggestionsForCommunication.mockResolvedValue({
      items: [suggestion()],
      droppedRowCount: 0,
      truncated: false,
    });
    const html = await renderCommunication();
    expect(html).toMatch(/<mark[^>]*>We will commit \$25M to Fund IV\.<\/mark>/);
    expect(html).toContain("<blockquote");
    expect(html).not.toContain("View source");
  });

  it("renders HTML in the body and in the highlight as text", async () => {
    const nasty = "<script>alert(1)</script>";
    mocks.getCommunicationDetail.mockResolvedValue(detail(`<b>hi</b> ${nasty}`));
    mocks.listSuggestionsForCommunication.mockResolvedValue({
      items: [suggestion({ evidenceQuote: nasty })],
      droppedRowCount: 0,
      truncated: false,
    });
    const html = await renderCommunication();
    expect(html).toContain("&lt;b&gt;hi&lt;/b&gt;");
    expect(html).toMatch(/<mark[^>]*>&lt;script&gt;/);
    expect(html).not.toContain("<script");
  });

  it("says why when there is no deal, with no button", async () => {
    mocks.listAnalyzableDeals.mockResolvedValue({ deals: [], droppedRowCount: 0, truncated: false });
    const html = await renderCommunication();
    expect(html).toContain("No deal to analyze against");
    expect(html).not.toContain("<button");
  });

  it("sandbox: Analyze is disabled with a reason", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("owner", true));
    const html = await renderCommunication();
    expect(button(html, "Analyze")).toContain("aria-describedby=");
    expect(button(html, "Analyze")).toContain('disabled=""');
    expect(html).toContain("This is a read-only sandbox");
  });

  it("failed reads are warnings and the message stays", async () => {
    mocks.listSuggestionsForCommunication.mockRejectedValue(new Error("canary"));
    mocks.listAnalyzableDeals.mockRejectedValue(new Error("canary"));
    const html = await renderCommunication();
    expect(html).toContain("Suggestions could not be loaded");
    expect(html).toContain("Deals could not be loaded");
    expect(html).toContain("Regards");
    expect(html).not.toContain("canary");
  });

  it("describes each analysis outcome honestly", () => {
    const list = [{ id: "s1", status: "dismissed" as const }];
    expect(analyzeOutcomeView({ outcome: "created", suggestionId: "s2" }, list).link).toBe("pending");
    expect(analyzeOutcomeView({ outcome: "existing", suggestionId: "s1" }, list)).toEqual({
      message: "Already analyzed for this deal. That suggestion was dismissed.",
      link: "resolved",
    });
    expect(analyzeOutcomeView({ outcome: "no_commitment_found", suggestionId: null }, list).link).toBeNull();
  });
});

describe("splitByQuotes", () => {
  it.each([
    ["at the start", "abc def", ["abc"], [["abc", true], [" def", false]]],
    ["at the end", "abc def", ["def"], [["abc ", false], ["def", true]]],
    ["missing", "abc def", ["xyz", null], [["abc def", false]]],
    ["overlapping", "abcdef", ["bcd", "cde"], [["a", false], ["bcde", true], ["f", false]]],
  ])("quote %s", (_name, body, quotes, expected) => {
    expect(splitByQuotes(body, quotes).map((s) => [s.text, s.marked])).toEqual(expected);
  });
});

describe("navigation", () => {
  const render = (role: OrgMemberRole, pendingReviewCount: number | null): string[] => {
    const common = {
      orgSlug: SLUG,
      role,
      pendingInvitationsCount: 0,
      canViewCrm: role !== "external_lp",
      pendingReviewCount,
    };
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

  it.each(["owner", "admin", "deal_lead"] as const)("%s sees the queue with its count", (role) => {
    for (const html of render(role, 3)) {
      expect(html).toContain(`href="/app/${SLUG}/review"`);
      expect(html).toContain(">Review</span>");
      expect(html).toContain("pending suggestions");
      expect(html).not.toMatch(/Roadmap|Cycle \d|Roadshows|AI Intelligence/);
    }
  });

  it.each([null, 0])("count %s shows no number", (count) => {
    for (const html of render("owner", count)) {
      expect(html).toContain(">Review</span>");
      expect(html).not.toContain("pending suggestion");
    }
  });

  it("external LP sees no queue", () => {
    for (const html of render("external_lp", 3)) expect(html).not.toContain("/review");
  });

  const renderLayout = async (): Promise<string> =>
    renderToStaticMarkup(
      await WorkspaceOrgLayout({ children: "child", params: Promise.resolve({ orgSlug: SLUG }) }),
    );

  it("layout: never counts for an external LP", async () => {
    mocks.getWorkspaceContextBySlug.mockResolvedValue(context("external_lp"));
    await renderLayout();
    expect(mocks.countPendingSuggestions).not.toHaveBeenCalled();
  });

  it("layout: a failed count does not break the workspace", async () => {
    mocks.countPendingSuggestions.mockRejectedValue(new Error("canary"));
    const html = await renderLayout();
    expect(html).toContain(">Review</span>");
    expect(html).toContain("child");
    expect(html).not.toContain("pending suggestion");
  });
});
