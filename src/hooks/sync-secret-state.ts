/**
 * React-free state of the create / rotate dialogs, so the signing-secret lifecycle is testable
 * in node. The plaintext secret exists ONLY in the `revealed` state held by the open dialog:
 * it is never logged, cached, stored or put in a URL, and `closed` drops it.
 */
export interface RevealedSecret {
  connectionId: string;
  keyVersion: number;
  signingSecret: string;
  /** Rotate only: until when the previous key is still accepted (`null` = revoked at once). */
  previousKeyExpiresAt?: string | null;
}

export interface SyncDialogFailure {
  code?: string;
  message: string;
}

export type SecretDialogState =
  | { phase: "form"; failure: SyncDialogFailure | null; fieldErrors: Record<string, string[]> }
  | { phase: "submitting" }
  | { phase: "revealed"; secret: RevealedSecret };

export type SecretDialogEvent =
  | { type: "submit" }
  | { type: "invalid"; fieldErrors: Record<string, string[]> }
  | { type: "succeeded"; secret: RevealedSecret }
  | { type: "failed"; failure: SyncDialogFailure; fieldErrors?: Record<string, string[]> }
  | { type: "closed" };

export const INITIAL_SECRET_DIALOG_STATE: SecretDialogState = {
  phase: "form",
  failure: null,
  fieldErrors: {},
};

export function secretDialogReducer(
  state: SecretDialogState,
  event: SecretDialogEvent,
): SecretDialogState {
  switch (event.type) {
    case "submit":
      return state.phase === "form" ? { phase: "submitting" } : state;
    case "invalid":
      return state.phase === "form"
        ? { phase: "form", failure: null, fieldErrors: event.fieldErrors }
        : state;
    case "succeeded":
      // A result that arrives after the dialog was closed is dropped, never kept.
      return state.phase === "submitting" ? { phase: "revealed", secret: event.secret } : state;
    case "failed":
      return state.phase === "submitting"
        ? { phase: "form", failure: event.failure, fieldErrors: event.fieldErrors ?? {} }
        : state;
    case "closed":
      return INITIAL_SECRET_DIALOG_STATE;
  }
}

/** Escape must not close the dialog while saving, nor while the one-time secret is on screen. */
export function isSecretDialogLocked(state: SecretDialogState): boolean {
  return state.phase !== "form";
}

/**
 * After `INVALID_STATE` the dialog's key version snapshot is out of date: it must be reopened,
 * so submit stays disabled.
 */
export function isRotateSubmitBlocked(state: SecretDialogState): boolean {
  return state.phase === "form" && state.failure?.code === "INVALID_STATE";
}

export const SYNC_NETWORK_FAILURE_MESSAGE =
  "The request did not complete, so the outcome is unknown. Close this dialog, reload the page and check the connection list before retrying. If the change was made, its secret was not received: rotate the key to get a new one.";

export type SecretActionResult =
  | { success: true; data: RevealedSecret }
  | { success: false; error: string; code?: string; fieldErrors?: Record<string, string[]> };

export interface SecretSubmitContext {
  /** Synchronous guard against a double click in the same tick. */
  inFlight: { current: boolean };
  dispatch: (event: SecretDialogEvent) => void;
  startTransition: (callback: () => Promise<void>) => void;
}

/** Returns `false` when a submit is already in flight and nothing was sent. */
export function runSecretSubmit(
  ctx: SecretSubmitContext,
  action: () => Promise<SecretActionResult>,
  onFailure?: (code: string | undefined) => void,
): boolean {
  if (ctx.inFlight.current) return false;
  ctx.inFlight.current = true;
  ctx.dispatch({ type: "submit" });
  ctx.startTransition(async () => {
    try {
      const result = await action();
      if (result.success) {
        ctx.dispatch({ type: "succeeded", secret: result.data });
        return;
      }
      ctx.dispatch({
        type: "failed",
        failure: { code: result.code, message: result.error },
        fieldErrors: result.fieldErrors,
      });
      onFailure?.(result.code);
    } catch {
      ctx.dispatch({ type: "failed", failure: { message: SYNC_NETWORK_FAILURE_MESSAGE } });
    } finally {
      ctx.inFlight.current = false;
    }
  });
  return true;
}

/** Rotate submit: on `INVALID_STATE` the route is refreshed so the table shows the truth. */
export function submitRotation(
  submit: (
    action: () => Promise<SecretActionResult>,
    onFailure: (code: string | undefined) => void,
  ) => void,
  action: () => Promise<SecretActionResult>,
  refresh: () => void,
): void {
  submit(action, (code) => {
    if (code === "INVALID_STATE") refresh();
  });
}
