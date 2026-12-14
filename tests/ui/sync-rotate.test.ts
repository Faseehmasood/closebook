import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ useSyncSecretDialog: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/actions/sync-connections", () => ({ rotateSyncConnectionKeyAction: vi.fn() }));
vi.mock("@/hooks/use-sync-secret-dialog", () => ({
  useSyncSecretDialog: mocks.useSyncSecretDialog,
}));

import { RotateKeyDialog } from "@/components/sync/rotate-key-dialog";
import {
  INITIAL_SECRET_DIALOG_STATE,
  isRotateSubmitBlocked,
  runSecretSubmit,
  type SecretActionResult,
  secretDialogReducer,
  type SecretDialogState,
  submitRotation,
} from "@/hooks/sync-secret-state";

async function rotate(code: string): Promise<{ state: SecretDialogState; refresh: () => void }> {
  let state = INITIAL_SECRET_DIALOG_STATE;
  let pending: Promise<void> = Promise.resolve();
  const refresh = vi.fn();
  const action = async (): Promise<SecretActionResult> => ({
    success: false,
    error: "server text",
    code,
  });
  submitRotation(
    (run, onFailure) => {
      runSecretSubmit(
        {
          inFlight: { current: false },
          dispatch: (event) => {
            state = secretDialogReducer(state, event);
          },
          startTransition: (callback) => {
            pending = callback();
          },
        },
        run,
        onFailure,
      );
    },
    action,
    refresh,
  );
  await pending;
  return { state, refresh };
}

function submitButton(state: SecretDialogState): string {
  mocks.useSyncSecretDialog.mockReturnValue({ state, dispatch: vi.fn(), submit: vi.fn() });
  const html = renderToStaticMarkup(
    React.createElement(RotateKeyDialog, {
      organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      target: { id: "cccccccc-cccc-4ccc-8ccc-cccccccccc01", label: "Kestrel mailbox", keyVersion: 3 },
      ingestUrl: null,
      onClose: () => undefined,
    }),
  );
  return /<button[^>]*type="submit"[^>]*>/.exec(html)?.[0] ?? "";
}

describe("rotate INVALID_STATE", () => {
  it("refreshes the route and keeps submit disabled", async () => {
    const { state, refresh } = await rotate("INVALID_STATE");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(isRotateSubmitBlocked(state)).toBe(true);
    expect(submitButton(state)).toContain('disabled=""');
  });

  it("any other failure does not refresh and can be retried", async () => {
    const { state, refresh } = await rotate("OPERATION_FAILED");
    expect(refresh).not.toHaveBeenCalled();
    expect(isRotateSubmitBlocked(state)).toBe(false);
    expect(submitButton(state)).not.toContain('disabled=""');
  });
});
