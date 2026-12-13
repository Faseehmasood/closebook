import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createSyncConnectionResponseSchema,
  formatCommunicationCursor,
  parseCommunicationCursor,
  ROTATION_GRACE_SECONDS,
  syncConnectionsRequestSchema,
} from "@/lib/schemas/communications";

const ORG = "22222222-2222-4222-8222-222222222204";
const ID = "3c0f9a12-7b4e-4c1d-9e2a-5f6b7c8d9e01";

describe("communications contracts", () => {
  it("stays importable from Deno: the only import is zod", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/lib/schemas/communications.ts"), "utf8");
    const specifiers = [...source.matchAll(/^(?:import|export)\b[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]);
    expect(specifiers).toEqual(["zod"]);
  });

  it("the Edge request is strict and has no disable action", () => {
    const create = { action: "create", organizationId: ORG, label: "Feed" };
    expect(syncConnectionsRequestSchema.safeParse(create).success).toBe(true);
    expect(syncConnectionsRequestSchema.safeParse({ ...create, signingSecret: "x" }).success).toBe(false);
    expect(syncConnectionsRequestSchema.safeParse({ action: "disable", organizationId: ORG, connectionId: ID }).success).toBe(false);
    expect(ROTATION_GRACE_SECONDS).toEqual({ none: 0, "24h": 86400 });
  });

  it("requires a well-formed signing secret in the create response", () => {
    const body = { connectionId: ID, keyVersion: 1, ingestPath: "/functions/v1/sync-ingest" };
    expect(createSyncConnectionResponseSchema.safeParse({ ...body, signingSecret: `cbsk_${"a".repeat(43)}` }).success).toBe(true);
    expect(createSyncConnectionResponseSchema.safeParse({ ...body, signingSecret: "cbsk_short" }).success).toBe(false);
  });

  it("round-trips the cursor, including an offset turned into a space, and rejects junk", () => {
    const cursor = { occurredAt: "2026-12-11T09:00:00.123456+00:00", id: ID };
    const text = formatCommunicationCursor(cursor);
    expect(parseCommunicationCursor(text)).toEqual(cursor);
    expect(parseCommunicationCursor(text.replace("+", " "))).toEqual(cursor);
    for (const bad of [undefined, "", "abc", `2026-12-11_${ID}`, "2026-12-11T09:00:00Z_nope", ["a"], `${text}${"x".repeat(100)}`]) {
      expect(parseCommunicationCursor(bad)).toBeNull();
    }
  });
});
