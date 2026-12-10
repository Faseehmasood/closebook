import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreateServerSupabaseClient, mockGetUser, mockRevalidatePath, mockInvoke } = vi.hoisted(() => ({
  mockCreateServerSupabaseClient: vi.fn(),
  mockGetUser: vi.fn(),
  mockRevalidatePath: vi.fn(),
  mockInvoke: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mockCreateServerSupabaseClient }));

import {
  archiveVdrDocumentAction,
  beginVdrUploadAction,
  discardVdrVersionAction,
  finalizeVdrUploadAction,
  grantLpPortalAccessAction,
  requestVdrDocumentUrlAction,
  setVdrDocumentInternalOnlyAction,
  shareVdrDocumentAction,
} from "@/actions/vdr";
import { mapVdrDatabaseError, VDR_ERROR_MESSAGES } from "@/lib/services/vdr-mutations";
import { getVdrDocumentDetail, listLpSharedVdrDocuments, listVdrDocuments } from "@/lib/services/vdr";

const USER_ID = "11111111-1111-4111-8111-111111111103";
const ORG = "22222222-2222-4222-8222-222222222204";
const FUND = "66666666-6666-4666-8666-000000000001";
const DOC = "44444444-4444-4444-8444-000000000001";
const VER = "45454545-4545-4545-8545-000000000001";
const LP = "77777777-7777-4777-8777-000000000001";
const MEMBER = "33333333-3333-4333-8333-000000000001";
const TS = "2026-12-10T10:00:00.000+00:00";
const SIGNED_URL = "https://fictitious-project.supabase.co/storage/v1/object/sign/vdr-documents/x.pdf?token=SECRET-TOKEN-123";

interface FakeResponse {
  data?: unknown;
  error?: { code?: string; message?: string } | null;
}
interface Call {
  kind: "from" | "rpc";
  name: string;
  method: string;
  args: unknown[];
}

let calls: Call[] = [];
let responses: FakeResponse[] = [];

function nextResponse(): Required<FakeResponse> {
  const response = responses.shift();
  if (!response) throw new Error("Unexpected database call");
  return { data: null, error: null, ...response };
}

function fakeFrom(table: string): unknown {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "is", "order", "limit"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ kind: "from", name: table, method, args });
      return builder;
    };
  }
  builder["maybeSingle"] = () => Promise.resolve(nextResponse());
  builder["then"] = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve().then(nextResponse).then(resolve, reject);
  return builder;
}

function fakeRpc(name: string, args: unknown): Promise<Required<FakeResponse>> {
  calls.push({ kind: "rpc", name, method: "rpc", args: [args] });
  return Promise.resolve(nextResponse());
}

const documentRow = {
  id: DOC,
  organization_id: ORG,
  fund_id: FUND,
  folder_id: null,
  title: "Pitch Deck",
  internal_only: true,
  current_version_id: null,
  archived_at: null,
  discarded_at: null,
  row_version: 1,
  created_by: USER_ID,
  created_at: TS,
  updated_at: TS,
};
const versionRow = {
  id: VER,
  organization_id: ORG,
  document_id: DOC,
  version_number: 1,
  original_filename: "pitch-deck.pdf",
  declared_size_bytes: 2048,
  status: "pending",
  uploaded_by: USER_ID,
  upload_expires_at: "2026-12-10T11:00:00.000+00:00",
  finalized_at: null,
  size_bytes: null,
  failure_reason: null,
  created_at: TS,
};

function httpError(status: number, body: unknown): { name: string; message: string; context: Response } {
  return {
    name: "FunctionsHttpError",
    message: "Edge Function returned a non-2xx status code",
    context: new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  };
}

describe("Cycle 5 VDR actions and services (mocked cookie-bound client)", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    calls = [];
    responses = [];
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_redwood_crest_public_key_001";
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: { getUser: mockGetUser },
      from: fakeFrom,
      rpc: fakeRpc,
      functions: { invoke: mockInvoke },
    });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("invalid input fails Zod before any client is created", async () => {
    const r = await beginVdrUploadAction({
      organizationId: ORG,
      fundId: "nope",
      title: "Pitch Deck",
      originalFilename: "deck.pdf",
      declaredSizeBytes: 30_000_000,
    });
    expect(r).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    expect(r.success ? [] : Object.keys(r.fieldErrors ?? {}).sort()).toEqual(["declaredSizeBytes", "fundId"]);
    expect(await requestVdrDocumentUrlAction(ORG, "not-a-uuid")).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("unauthenticated callers are rejected before any RPC", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    const r = await shareVdrDocumentAction({ organizationId: ORG, documentId: DOC, lpInstitutionId: LP });
    expect(r).toMatchObject({ success: false, code: "UNAUTHENTICATED" });
    expect(calls).toEqual([]);
  });

  it("beginVdrUploadAction sends exactly the RPC args and maps the result; deal-lead visibility is server-decided", async () => {
    responses.push({
      data: {
        document: documentRow,
        version: versionRow,
        upload: { bucket: "vdr-documents", storage_path: `org/${ORG}/doc/${DOC}/v/${VER}.pdf`, upload_expires_at: versionRow.upload_expires_at },
      },
    });
    const r = await beginVdrUploadAction({
      organizationId: ORG,
      fundId: FUND,
      title: "Pitch Deck",
      internalOnly: false,
      originalFilename: "C:\\tmp\\pitch-deck.pdf",
      declaredSizeBytes: 2048,
    });
    expect(calls).toEqual([
      {
        kind: "rpc",
        name: "begin_vdr_upload",
        method: "rpc",
        args: [
          {
            p_org: ORG,
            p_fund: FUND,
            p_folder: null,
            p_title: "Pitch Deck",
            p_internal_only: false,
            p_original_filename: "pitch-deck.pdf",
            p_declared_size_bytes: 2048,
          },
        ],
      },
    ]);
    expect(r).toMatchObject({
      success: true,
      data: { bucket: "vdr-documents", storagePath: `org/${ORG}/doc/${DOC}/v/${VER}.pdf`, document: { internalOnly: true } },
    });
    expect(mockRevalidatePath).toHaveBeenCalled();
  });

  it("finalize returns outcome 'failed' as a successful call; malformed RPC JSON becomes OPERATION_FAILED", async () => {
    responses.push({
      data: {
        outcome: "failed",
        failure_reason: "too_large",
        document: documentRow,
        version: { ...versionRow, status: "failed", failure_reason: "too_large" },
      },
    });
    expect(await finalizeVdrUploadAction({ organizationId: ORG, versionId: VER })).toMatchObject({
      success: true,
      data: { outcome: "failed", failureReason: "too_large", version: { status: "failed" } },
    });
    responses.push({ data: { outcome: "available" } });
    expect(await finalizeVdrUploadAction({ organizationId: ORG, versionId: VER })).toMatchObject({
      success: false,
      code: "OPERATION_FAILED",
    });
  });

  it("database errors map by prefix + SQLSTATE and never leak raw text", async () => {
    responses.push({ error: { code: "P0001", message: "INTERNAL_ONLY: Internal-only documents cannot be shared" } });
    const r = await shareVdrDocumentAction({ organizationId: ORG, documentId: DOC, lpInstitutionId: LP });
    expect(r).toEqual({ success: false, code: "INTERNAL_ONLY", error: VDR_ERROR_MESSAGES.INTERNAL_ONLY });

    expect(mapVdrDatabaseError({ code: "42501", message: "SANDBOX_LOCKED: x" })).toBe("SANDBOX_LOCKED");
    expect(mapVdrDatabaseError({ code: "P0002", message: "NOT_FOUND: x" })).toBe("NOT_FOUND");
    expect(mapVdrDatabaseError({ code: "P0001", message: "NOT_FOUND: spoofed sqlstate" })).toBe("OPERATION_FAILED");
    expect(
      mapVdrDatabaseError({ code: "23505", message: 'duplicate key value violates unique constraint "uq_vdr_folders_org_fund_name_active"' }),
    ).toBe("DUPLICATE_NAME");
    expect(mapVdrDatabaseError({ code: "42501", message: "IMMUTABLE_ROW: x" })).toBe("FORBIDDEN");
    expect(mapVdrDatabaseError({ code: "XX000", message: "boom" })).toBe("OPERATION_FAILED");

    responses.push({ error: { code: "P0001", message: "ALREADY_LINKED: secret detail" } });
    const link = await grantLpPortalAccessAction({ organizationId: ORG, membershipId: MEMBER, lpInstitutionId: LP });
    expect(link).toMatchObject({ success: false, code: "ALREADY_LINKED" });
    expect(JSON.stringify(link)).not.toContain("secret detail");
  });

  it("visibility and archive actions pass row versions and map the revoked count", async () => {
    responses.push({ data: { document: { ...documentRow, internal_only: true, row_version: 3 }, revoked_permission_count: 2 } });
    const r = await setVdrDocumentInternalOnlyAction({ organizationId: ORG, documentId: DOC, internalOnly: true, expectedRowVersion: 2 });
    expect(calls[0]!.args[0]).toEqual({ p_org: ORG, p_document: DOC, p_internal_only: true, p_expected_row_version: 2 });
    expect(r).toMatchObject({ success: true, data: { revokedPermissionCount: 2, document: { rowVersion: 3 } } });

    responses.push({ data: { document: { ...documentRow, archived_at: TS }, revoked_permission_count: 0 } });
    expect(await archiveVdrDocumentAction({ organizationId: ORG, documentId: DOC })).toMatchObject({
      success: true,
      data: { document: { archivedAt: "2026-12-10T10:00:00.000Z" } },
    });
  });

  it("requestVdrDocumentUrlAction: invokes vdr-access with the user's client and returns the URL only on success", async () => {
    mockInvoke.mockResolvedValueOnce({
      data: { signedUrl: SIGNED_URL, expiresAt: "2026-12-10T10:01:00.000Z", attemptId: VER },
      error: null,
    });
    const ok = await requestVdrDocumentUrlAction(ORG, DOC);
    expect(mockInvoke).toHaveBeenCalledWith("vdr-access", { body: { action: "sign", organizationId: ORG, documentId: DOC } });
    expect(ok).toEqual({ success: true, data: { signedUrl: SIGNED_URL, expiresAt: "2026-12-10T10:01:00.000Z" } });
    expect(calls).toEqual([]); // no direct table or RPC access from the action
  });

  it("requestVdrDocumentUrlAction: failures never contain the URL or token", async () => {
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));

    // 1) Function error body with a code.
    mockInvoke.mockResolvedValueOnce({ data: null, error: httpError(404, { error: { code: "NOT_FOUND" } }) });
    const notFound = await requestVdrDocumentUrlAction(ORG, DOC);
    expect(notFound).toMatchObject({ success: false, code: "NOT_FOUND" });

    // 2) A function that (wrongly) echoes a URL in its error body: mapped generically.
    mockInvoke.mockResolvedValueOnce({ data: null, error: httpError(500, { error: { code: "x", url: SIGNED_URL } }) });
    const leaky = await requestVdrDocumentUrlAction(ORG, DOC);
    expect(leaky).toMatchObject({ success: false, code: "OPERATION_FAILED" });

    // 3) A success body that fails validation (http URL) is never returned.
    mockInvoke.mockResolvedValueOnce({
      data: { signedUrl: SIGNED_URL.replace("https", "http"), expiresAt: "2026-12-10T10:01:00Z", attemptId: VER },
      error: null,
    });
    const invalid = await requestVdrDocumentUrlAction(ORG, DOC);
    expect(invalid).toMatchObject({ success: false, code: "OPERATION_FAILED" });

    // 4) invoke itself throws with the URL in the message.
    mockInvoke.mockRejectedValueOnce(new Error(`fetch failed for ${SIGNED_URL}`));
    const thrown = await requestVdrDocumentUrlAction(ORG, DOC);
    expect(thrown).toMatchObject({ success: false, code: "OPERATION_FAILED" });

    for (const result of [notFound, leaky, invalid, thrown]) {
      expect(JSON.stringify(result)).not.toContain("SECRET-TOKEN");
      expect(JSON.stringify(result)).not.toContain("supabase.co");
    }
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it("discardVdrVersionAction: invokes the function with action 'discard' and validates the response", async () => {
    mockInvoke.mockResolvedValueOnce({ data: { versionId: VER, status: "discarded", documentDiscarded: true }, error: null });
    const ok = await discardVdrVersionAction(ORG, VER);
    expect(mockInvoke).toHaveBeenCalledWith("vdr-access", { body: { action: "discard", organizationId: ORG, versionId: VER } });
    expect(ok).toEqual({ success: true, data: { versionId: VER, status: "discarded", documentDiscarded: true } });

    mockInvoke.mockResolvedValueOnce({ data: null, error: httpError(409, { error: { code: "INVALID_STATE" } }) });
    expect(await discardVdrVersionAction(ORG, VER)).toMatchObject({ success: false, code: "INVALID_STATE" });
    mockInvoke.mockResolvedValueOnce({ data: { versionId: VER, status: "gone" }, error: null });
    expect(await discardVdrVersionAction(ORG, VER)).toMatchObject({ success: false, code: "OPERATION_FAILED" });
  });

  it("readers: explicit columns, bounded queries, embedded current version, LP list via RPC", async () => {
    responses.push({
      data: [
        {
          ...documentRow,
          current_version_id: VER,
          current_version: { ...versionRow, status: "available", finalized_at: TS, size_bytes: 2048 },
        },
      ],
    });
    responses.push({ data: [{ document_id: DOC, vdr_documents: { fund_id: FUND } }] });
    const list = await listVdrDocuments(ORG, FUND);
    expect(list.items[0]).toMatchObject({ id: DOC, currentVersion: { id: VER, status: "available" }, activePermissionCount: 1 });
    const selects = calls.filter((c) => c.method === "select").map((c) => String(c.args[0]));
    expect(selects.every((s) => !s.includes("*") && !s.includes("storage_path"))).toBe(true);
    expect(calls.filter((c) => c.method === "in")).toEqual([]);
    expect(calls.filter((c) => c.method === "limit").map((c) => c.args[0])).toEqual([501, 1000]);

    calls = [];
    responses.push({
      data: [
        { document_id: DOC, title: "Pitch Deck", fund_id: FUND, fund_name: "QA Test Fund I", version_number: 1, size_bytes: 2048, finalized_at: TS },
      ],
    });
    expect(await listLpSharedVdrDocuments(ORG)).toEqual([
      expect.objectContaining({ title: "Pitch Deck", fundName: "QA Test Fund I" }),
    ]);
    expect(calls).toEqual([{ kind: "rpc", name: "list_lp_shared_vdr_documents", method: "rpc", args: [{ p_org: ORG }] }]);

    calls = [];
    responses.push({ data: null });
    expect(await getVdrDocumentDetail(ORG, DOC)).toBeNull();
    expect(await listVdrDocuments(ORG, "bad")).toEqual({
      items: [],
      truncated: false,
      droppedRowCount: 0,
      permissionCountsTruncated: false,
    });

    responses.push({ error: { code: "XX000", message: "boom" } });
    await expect(listVdrDocuments(ORG, FUND)).rejects.toThrow("Unable to load documents.");
  });

  it("zero key leakage: VDR server code never references the service role and uses only the cookie-bound client", () => {
    const files = [
      "src/actions/vdr.ts",
      "src/lib/services/vdr.ts",
      "src/lib/services/vdr-mutations.ts",
      "src/lib/schemas/vdr.ts",
      "src/lib/supabase/vdr-upload.ts",
    ];
    for (const file of files) {
      const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      expect(source, file).not.toMatch(/SERVICE_ROLE_KEY|createClient\(|supabase\/admin/);
      expect(source, file).not.toMatch(/console\./);
    }
    expect(fs.readFileSync(path.join(process.cwd(), "src/lib/supabase/vdr-upload.ts"), "utf8")).not.toMatch(/import\s+["']server-only["']/);
  });
});
