import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { checkVdrFile, uploadVdrFile, type VdrStorageClient } from "@/lib/supabase/vdr-upload";

const ORG = "22222222-2222-4222-8222-222222222204";
const DOC = "44444444-4444-4444-8444-000000000001";
const VER = "45454545-4545-4545-8545-000000000001";
const PATH = `org/${ORG}/doc/${DOC}/v/${VER}.pdf`;
const NOW = Date.parse("2026-12-10T10:30:00Z");
const begin = { bucket: "vdr-documents" as const, storagePath: PATH, uploadExpiresAt: "2026-12-10T11:00:00.000Z" };

function fakeClient(result: { error: { message: string } | null } | Error) {
  const upload = vi.fn(() => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)));
  const from = vi.fn(() => ({ upload }));
  const client: VdrStorageClient = { storage: { from } };
  return { client, from, upload };
}

const pdf = (size: number, type = "application/pdf"): Blob => new Blob([new Uint8Array(size)], { type });

describe("Cycle 5 VDR browser upload helper", () => {
  it("the real Supabase client satisfies the injected-client interface", () => {
    expectTypeOf<SupabaseClient>().toMatchTypeOf<VdrStorageClient>();
  });

  it("uploads to the server path with upsert false, PDF content type and no cache", async () => {
    const { client, from, upload } = fakeClient({ error: null });
    const file = pdf(1024);
    expect(await uploadVdrFile(client, begin, file, NOW)).toEqual({ ok: true });
    expect(from).toHaveBeenCalledWith("vdr-documents");
    expect(upload).toHaveBeenCalledWith(PATH, file, { upsert: false, contentType: "application/pdf", cacheControl: "0" });
  });

  it("client-side checks run before any network call", async () => {
    const cases: [Blob, string][] = [
      [pdf(10, "text/html"), "WRONG_TYPE"],
      [pdf(0), "EMPTY"],
      [pdf(26_214_401), "TOO_LARGE"],
    ];
    for (const [file, code] of cases) {
      const { client, upload } = fakeClient({ error: null });
      expect(await uploadVdrFile(client, begin, file, NOW)).toMatchObject({ ok: false, code });
      expect(upload).not.toHaveBeenCalled();
    }
    expect(checkVdrFile({ type: "application/pdf", size: 26_214_400 })).toEqual({ ok: true });
  });

  it("refuses a wrong bucket, a non-server path, or an expired window", async () => {
    const { client, upload } = fakeClient({ error: null });
    expect(await uploadVdrFile(client, { ...begin, storagePath: "public/evil.pdf" }, pdf(5), NOW)).toMatchObject({
      code: "INVALID_TARGET",
    });
    expect(
      await uploadVdrFile(client, { ...begin, bucket: "other" as unknown as "vdr-documents" }, pdf(5), NOW),
    ).toMatchObject({ code: "INVALID_TARGET" });
    expect(await uploadVdrFile(client, begin, pdf(5), Date.parse("2026-12-10T11:00:01Z"))).toMatchObject({ code: "EXPIRED" });
    expect(upload).not.toHaveBeenCalled();
  });

  it("maps storage errors and thrown errors to a generic failure without echoing them", async () => {
    const returned = fakeClient({ error: { message: "new row violates row-level security policy token=secret" } });
    const r1 = await uploadVdrFile(returned.client, begin, pdf(5), NOW);
    expect(r1).toMatchObject({ ok: false, code: "UPLOAD_FAILED" });
    expect(JSON.stringify(r1)).not.toContain("secret");

    const thrown = fakeClient(new Error("network down"));
    expect(await uploadVdrFile(thrown.client, begin, pdf(5), NOW)).toMatchObject({ ok: false, code: "UPLOAD_FAILED" });
  });
});
