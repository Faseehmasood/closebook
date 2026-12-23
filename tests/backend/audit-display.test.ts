import { describe, expect, it } from "vitest";
import {
  AUDIT_ACTION_LABELS,
  CHANGED_FIELD_LABELS,
  formatAuditActionLabel,
  summarizeAuditEntry,
} from "@/lib/schemas/audit-display";
import type { AuditLogDTO } from "@/lib/schemas/organizations";

const ID = "aaaaaaaa-1111-4222-8333-444444444444";

function log(action: string, metadata: Record<string, unknown>, entityId: string | null = null): AuditLogDTO {
  return {
    id: "bbbbbbbb-1111-4222-8333-444444444444",
    organizationId: "cccccccc-1111-4222-8333-444444444444",
    actorUserId: null,
    action,
    entityType: "x",
    entityId,
    metadata,
    createdAt: "2026-12-09T14:41:29.083+00:00",
  };
}

describe("audit action labels", () => {
  it("keeps every pre-existing label verbatim", () => {
    expect(AUDIT_ACTION_LABELS["organization.created"]).toBe("Workspace Provisioned");
    expect(AUDIT_ACTION_LABELS["member.accepted"]).toBe("Invitation Consent Accepted");
    expect(AUDIT_ACTION_LABELS["lp_contact.deleted"]).toBe("LP Contact Deleted");
    expect(AUDIT_ACTION_LABELS["sandbox.seeded"]).toBe("Synthetic Sandbox Seeded");
    expect(Object.keys(AUDIT_ACTION_LABELS)).toHaveLength(36);
  });

  it("labels all six Cycle 4 deal actions and falls back to the raw action", () => {
    for (const action of [
      "deal.created",
      "deal.stage_changed",
      "deal.amount_changed",
      "deal.close_recorded",
      "deal.commitment_voided",
      "deal.released",
    ]) {
      expect(formatAuditActionLabel(action)).not.toBe(action);
    }
    expect(formatAuditActionLabel("deal.close_recorded")).toBe("Close Recorded");
    expect(formatAuditActionLabel("future.thing")).toBe("future.thing");
    expect(formatAuditActionLabel("toString")).toBe("toString");
  });
});

describe("summarizeAuditEntry", () => {
  it("humanizes, dedupes and keeps stable order of changed fields", () => {
    const s = summarizeAuditEntry(
      log("lp_contact.updated", {
        changed_fields: ["full_name", "name", "check_size_min_cents", "weird_new_col", "email"],
      }),
    );
    expect(s.changedFields).toEqual(["Name", "Ticket minimum", "Weird new col", "Email"]);
    expect(CHANGED_FIELD_LABELS["check_size_min_cents"]).toBe("Ticket minimum");
  });

  it("limits to 8 then +N more", () => {
    const cols = Array.from({ length: 12 }, (_, i) => `col_${String.fromCharCode(97 + i)}`);
    const s = summarizeAuditEntry(log("fund.updated", { changed_fields: cols }));
    expect(s.changedFields).toHaveLength(9);
    expect(s.changedFields[8]).toBe("+4 more");
  });

  it("ignores invalid changed_fields without throwing", () => {
    const bad: unknown[] = [
      "email",
      [1, 2],
      ["Bad Name"],
      ["ok", "x@y.example"],
      Array.from({ length: 41 }, (_, i) => `c${i}`),
      null,
      { a: 1 },
    ];
    for (const value of bad) {
      expect(summarizeAuditEntry(log("fund.updated", { changed_fields: value })).changedFields).toEqual([]);
    }
    expect(summarizeAuditEntry(log("fund.updated", {})).changedFields).toEqual([]);
  });

  it("never renders PII or amounts from hostile metadata", () => {
    const s = summarizeAuditEntry(
      log("lp_contact.updated", {
        changed_fields: ["email"],
        email: "x@y.example",
        phone: "+1 555 0100",
        full_name: "Avery Stone",
        name: "Secret Fund",
        previous_name: "Secret",
        target_size_cents: 5000000,
        void_reason: "private reason",
        title: "CIO",
        contact: "avery@stone.example",
        "Odd Key": "visible?",
        nested: { a: 1 },
        list: [1],
        status: "raising",
        currency: "USD",
        flag: true,
      }),
    );
    const out = JSON.stringify(s);
    for (const secret of ["x@y.example", "555", "Avery", "Secret", "5000000", "private", "CIO", "stone.example", "Odd", "visible"]) {
      expect(out).not.toContain(secret);
    }
    expect(s.changedFields).toEqual(["Email"]);
    expect(s.contextChips.map((c) => c.key)).toEqual(["Status", "Currency", "Flag"]);
  });

  it("shortens ids, caps chips at 3 and hides the entity id", () => {
    const s = summarizeAuditEntry(
      log(
        "deal.stage_changed",
        { deal_id: ID, fund_id: "11111111-1111-4222-8333-444444444444", event_id: ID, from_stage: "soft_circle", to_stage: "hard_circle", commitment_id: "22222222-1111-4222-8333-444444444444" },
        ID,
      ),
    );
    expect(s.label).toBe("Deal Stage Changed");
    expect(s.contextChips).toHaveLength(3);
    expect(s.contextChips[0]).toEqual({ key: "Fund id", value: "11111111…" });
    expect(JSON.stringify(s)).not.toContain(ID);
    expect(JSON.stringify(s)).not.toContain("1111-4222");
  });

  it("labels the sync connection actions and shows only key version and grace", () => {
    const summary = (action: string, metadata: Record<string, unknown>) =>
      summarizeAuditEntry(log(action, { connection_id: ID, ...metadata }, ID));

    expect(summary("sync_connection.created", { key_version: 1 })).toEqual({
      label: "Sync Connection Created",
      changedFields: [],
      contextChips: [{ key: "Key version", value: "1" }],
    });
    expect(summary("sync_connection.key_rotated", { key_version: 2, grace_seconds: 86400 })).toEqual({
      label: "Sync Signing Key Rotated",
      changedFields: [],
      contextChips: [
        { key: "Key version", value: "2" },
        { key: "Old key grace", value: "24 hours" },
      ],
    });
    expect(summary("sync_connection.key_rotated", { grace_seconds: 0 }).contextChips).toEqual([
      { key: "Old key grace", value: "None" },
    ]);
    expect(summary("sync_connection.disabled", {})).toEqual({
      label: "Sync Connection Disabled",
      changedFields: [],
      contextChips: [],
    });
  });

  it("never renders label, key material or ids on sync connection entries", () => {
    const s = summarizeAuditEntry(
      log("sync_connection.key_rotated", {
        connection_id: ID,
        label: "Canary mailbox",
        current_key_ciphertext: "QUJD",
        current_key_iv: "REVG",
        kek_check: "0123456789abcdef",
        key_version: "canary-version",
        grace_seconds: -1,
      }),
    );
    expect(s.contextChips).toEqual([]);
  });

  it("labels the five AI suggestion actions and shows only the model and a shortened deal id", () => {
    for (const action of ["requested", "approved", "edited_and_approved", "dismissed", "superseded"]) {
      expect(formatAuditActionLabel(`ai_suggestion.${action}`)).not.toBe(`ai_suggestion.${action}`);
    }
    const s = summarizeAuditEntry(
      log("ai_suggestion.approved", {
        deal_id: ID,
        model: "gemini-helium",
        changed_fields: ["stage"],
        evidence_quote: "Canary commit of twenty five million",
        quote: "Canary quote",
        evidence: "Canary evidence",
        amount: 25_000_000,
        final_amount_cents: 2_500_000_000,
        status: "approved",
      }),
    );
    expect(s).toEqual({
      label: "AI Suggestion Approved",
      changedFields: [],
      contextChips: [
        { key: "Model", value: "gemini-helium" },
        { key: "Deal", value: "aaaaaaaa…" },
      ],
    });
    expect(
      summarizeAuditEntry(log("ai_suggestion.requested", { deal_id: "not an id", model: "a sentence, not a model" }))
        .contextChips,
    ).toEqual([]);
  });

  it("humanizes enum-like values", () => {
    const s = summarizeAuditEntry(log("deal.stage_changed", { from_stage: "soft_circle" }));
    expect(s.contextChips).toEqual([{ key: "From stage", value: "Soft circle" }]);
  });
});
