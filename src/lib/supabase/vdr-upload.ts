import { type BeginVdrUploadDTO, VDR_BUCKET, VDR_MAX_BYTES, VDR_MIME } from "@/lib/schemas/vdr";

/**
 * Browser-safe VDR upload helper (no server-only imports). Uploads the file to the
 * server-generated path returned by `beginVdrUploadAction` / `beginVdrReplacementAction`.
 * The ONLY storage policy for users is INSERT on their own pending, unexpired path, so this
 * uses `upsert: false` (a plain INSERT). The UI must then call `finalizeVdrUploadAction`,
 * which is the real check (Storage metadata: declared Content-Type and size).
 */

/** Minimal structural view of `SupabaseClient['storage']` (inject a fake in tests). */
export interface VdrStorageClient {
  storage: {
    from(bucket: string): {
      upload(
        path: string,
        body: Blob,
        options: { upsert: boolean; contentType: string; cacheControl: string },
      ): Promise<{ error: { message: string } | null }>;
    };
  };
}

export type VdrUploadErrorCode =
  | "WRONG_TYPE"
  | "TOO_LARGE"
  | "EMPTY"
  | "EXPIRED"
  | "INVALID_TARGET"
  | "UPLOAD_FAILED";

export type VdrUploadResult = { ok: true } | { ok: false; code: VdrUploadErrorCode; message: string };

const MESSAGES: Record<VdrUploadErrorCode, string> = {
  WRONG_TYPE: "Only PDF files can be uploaded.",
  TOO_LARGE: "PDF files must be 25 MB or smaller.",
  EMPTY: "The selected file is empty.",
  EXPIRED: "The upload window has expired. Start the upload again.",
  INVALID_TARGET: "The upload could not be prepared. Start the upload again.",
  UPLOAD_FAILED: "The file could not be uploaded. Please try again.",
};

const PATH_PATTERN = /^org\/[0-9a-f-]{36}\/doc\/[0-9a-f-]{36}\/v\/[0-9a-f-]{36}\.pdf$/;

function fail(code: VdrUploadErrorCode): VdrUploadResult {
  return { ok: false, code, message: MESSAGES[code] };
}

/** Client-side pre-checks (convenience only; the database re-checks at finalize). */
export function checkVdrFile(file: Pick<Blob, "type" | "size">): VdrUploadResult {
  if (file.type !== VDR_MIME) return fail("WRONG_TYPE");
  if (file.size <= 0) return fail("EMPTY");
  if (file.size > VDR_MAX_BYTES) return fail("TOO_LARGE");
  return { ok: true };
}

export async function uploadVdrFile(
  client: VdrStorageClient,
  begin: Pick<BeginVdrUploadDTO, "bucket" | "storagePath" | "uploadExpiresAt">,
  file: Blob,
  nowMs: number = Date.now(),
): Promise<VdrUploadResult> {
  const check = checkVdrFile(file);
  if (!check.ok) return check;
  if (begin.bucket !== VDR_BUCKET || !PATH_PATTERN.test(begin.storagePath)) {
    return fail("INVALID_TARGET");
  }
  if (Date.parse(begin.uploadExpiresAt) <= nowMs) return fail("EXPIRED");

  try {
    const { error } = await client.storage.from(VDR_BUCKET).upload(begin.storagePath, file, {
      upsert: false,
      contentType: VDR_MIME,
      cacheControl: "0",
    });
    return error ? fail("UPLOAD_FAILED") : { ok: true };
  } catch {
    return fail("UPLOAD_FAILED");
  }
}
