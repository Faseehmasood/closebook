"use client";

import * as React from "react";

import {
  INITIAL_SECRET_DIALOG_STATE,
  runSecretSubmit,
  type SecretActionResult,
  type SecretDialogEvent,
  secretDialogReducer,
  type SecretDialogState,
} from "@/hooks/sync-secret-state";

export interface SecretDialogController {
  state: SecretDialogState;
  dispatch: (event: SecretDialogEvent) => void;
  submit: (
    action: () => Promise<SecretActionResult>,
    onFailure?: (code: string | undefined) => void,
  ) => void;
}

/** Holds the one-time secret for exactly as long as the dialog is mounted and open. */
export function useSyncSecretDialog(): SecretDialogController {
  const [state, dispatch] = React.useReducer(secretDialogReducer, INITIAL_SECRET_DIALOG_STATE);
  const [, startTransition] = React.useTransition();
  const inFlight = React.useRef(false);

  React.useEffect(() => () => dispatch({ type: "closed" }), []);

  // A reload or tab close would lose the secret for good: ask the browser to confirm.
  const isRevealed = state.phase === "revealed";
  React.useEffect(() => {
    if (!isRevealed) return;
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isRevealed]);

  return {
    state,
    dispatch,
    submit: (action, onFailure) => {
      runSecretSubmit({ inFlight, dispatch, startTransition }, action, onFailure);
    },
  };
}
