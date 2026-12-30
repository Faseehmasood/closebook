import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AuditLogTable } from "@/components/workspace/audit-log-table";
import type { AuditLogDTO } from "@/lib/schemas/organizations";

const ORG_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACTOR_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function log(overrides: Partial<AuditLogDTO>): AuditLogDTO {
  return {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    organizationId: ORG_ID,
    actorUserId: ACTOR_ID,
    action: "fund.updated",
    entityType: "fund",
    entityId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    metadata: {},
    createdAt: "2026-03-15T14:30:45Z",
    ...overrides,
  };
}

function render(
  logs: AuditLogDTO[],
  options: { canViewAuditLogs?: boolean } = {},
): string {
  return renderToStaticMarkup(
    React.createElement(AuditLogTable, {
      orgSlug: "redwood-crest",
      logs,
      canViewAuditLogs: options.canViewAuditLogs ?? true,
      currentRole: "owner",
    }),
  );
}

describe("AuditLogTable", () => {
  it("shows changed field labels as a visible 'Changed:' line", () => {
    const html = render([
      log({ metadata: { changed_fields: ["name", "phone"] } }),
    ]);
    expect(html).toContain("Changed:");
    expect(html).toContain("Name, Phone");
  });

  it("renders a UTC date and time, not a date alone", () => {
    const html = render([log({ createdAt: "2026-03-15T14:30:45Z" })]);
    expect(html).toContain("Mar 15, 2026, 14:30 UTC");
    expect(html).toContain("Recorded (UTC)");
  });

  it("shows all six deal event labels", () => {
    const actions = [
      "deal.created",
      "deal.stage_changed",
      "deal.amount_changed",
      "deal.close_recorded",
      "deal.commitment_voided",
      "deal.released",
    ];
    const html = render(
      actions.map((action, index) =>
        log({
          id: `cccccccc-cccc-4ccc-8ccc-${String(index).padStart(12, "0")}`,
          action,
          entityType: "deal",
        }),
      ),
    );
    for (const label of [
      "Pipeline Deal Created",
      "Deal Stage Changed",
      "Deal Amount Changed",
      "Close Recorded",
      "Commitment Voided",
      "Open Amount Released",
    ]) {
      expect(html).toContain(label);
    }
  });

  it("never renders email, phone, name or previous_name values from hostile metadata", () => {
    const html = render([
      log({
        action: "lp_contact.updated",
        entityType: "lp_contact",
        metadata: {
          changed_fields: ["email", "phone", "full_name"],
          email: "hostile.person@example.test",
          phone: "+1 555 0142",
          full_name: "Hostile Person",
          name: "Hostile Institution Name",
          previous_name: "Previous Hostile Name",
          target_size_cents: 123456789,
          status: "raising",
        },
      }),
    ]);
    expect(html).not.toContain("hostile.person@example.test");
    expect(html).not.toContain("555 0142");
    expect(html).not.toContain("Hostile Person");
    expect(html).not.toContain("Hostile Institution Name");
    expect(html).not.toContain("Previous Hostile Name");
    expect(html).not.toContain("123456789");
    // Labels of the changed columns and a safe scalar chip are still shown.
    expect(html).toContain("Changed:");
    expect(html).toContain("Email, Phone, Name");
    expect(html).toContain("Status: Raising");
  });

  it("keeps the restricted and empty states and the screen-reader caption", () => {
    const restricted = render([], { canViewAuditLogs: false });
    expect(restricted).toContain("Restricted");
    expect(restricted).not.toContain("audit_logs");
    expect(restricted).not.toContain("<table");

    const empty = render([]);
    expect(empty).toContain("No activity recorded yet");

    const populated = render([log({})]);
    expect(populated).toContain('<caption class="sr-only">');
  });
});
