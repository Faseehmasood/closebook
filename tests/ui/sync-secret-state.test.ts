import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("@/actions/sync-connections", () => ({
  createSyncConnectionAction: vi.fn(),
  rotateSyncConnectionKeyAction: vi.fn(),
  disableSyncConnectionAction: vi.fn(),
}));

import { getModalDialogHandlers } from "@/components/pipeline/modal-dialog";
import { CreateConnectionDialog } from "@/components/sync/create-connection-dialog";
import { DisableConnectionDialog } from "@/components/sync/disable-connection-dialog";
import { RotateKeyDialog } from "@/components/sync/rotate-key-dialog";
import { SecretRevealPanel } from "@/components/sync/secret-reveal-panel";
import { secretFailureMessage } from "@/components/sync/sync-view";
import {
  INITIAL_SECRET_DIALOG_STATE,
  isSecretDialogLocked,
  runSecretSubmit,
  type SecretActionResult,
  type SecretDialogEvent,
  secretDialogReducer,
  type SecretDialogState,
  SYNC_NETWORK_FAILURE_MESSAGE,
} from "@/hooks/sync-secret-state";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONNECTION = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
const SECRET = `cbsk_${"S".repeat(43)}`;
const INGEST = "https://project.supabase.test/functions/v1/sync-ingest";
const secret = { connectionId: CONNECTION, keyVersion: 1, signingSecret: SECRET };

/** Drives the real reducer and runner the way the hook does, without a DOM. */
function harness(): {
  state: () => SecretDialogState;
  dispatch: (event: SecretDialogEvent) => void;
  run: (action: () => Promise<SecretActionResult>, onFailure?: (code?: string) => void) => boolean;
  settled: () => Promise<unknown>;
} {
  let state = INITIAL_SECRET_DIALOG_STATE;
  const pending: Promise<void>[] = [];
  const inFlight = { current: false };
  const dispatch = (event: SecretDialogEvent): void => {
    state = secretDialogReducer(state, event);
  };
  return {
    state: () => state,
    dispatch,
    run: (action, onFailure) =>
      runSecretSubmit(
        { inFlight, dispatch, startTransition: (callback) => void pending.push(callback()) },
        action,
        onFailure,
      ),
    settled: () => Promise.all(pending),
  };
}

describe("signing secret lifecycle", () => {
  it("reveals the secret once and drops it completely on close", async () => {
    const h = harness();
    h.run(async () => ({ success: true, data: secret }));
    await h.settled();
    expect(h.state()).toEqual({ phase: "revealed", secret });

    h.dispatch({ type: "closed" });
    expect(h.state()).toEqual(INITIAL_SECRET_DIALOG_STATE);
    expect(JSON.stringify(h.state())).not.toContain("cbsk_");
  });

  it("never keeps a result that arrives after the dialog was closed", () => {
    const closed = secretDialogReducer({ phase: "submitting" }, { type: "closed" });
    const late = secretDialogReducer(closed, { type: "succeeded", secret });
    expect(late).toEqual(INITIAL_SECRET_DIALOG_STATE);
  });

  it("cannot be resubmitted or overwritten while the secret is on screen", () => {
    const revealed: SecretDialogState = { phase: "revealed", secret };
    for (const event of [
      { type: "submit" },
      { type: "invalid", fieldErrors: {} },
      { type: "failed", failure: { message: "x" } },
    ] as const) {
      expect(secretDialogReducer(revealed, event)).toBe(revealed);
    }
  });

  it("blocks a double submit", async () => {
    const h = harness();
    const action = vi.fn(async (): Promise<SecretActionResult> => ({ success: true, data: secret }));
    expect(h.run(action)).toBe(true);
    expect(h.run(action)).toBe(false);
    await h.settled();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("is locked against Escape while saving and while revealed, and ignores a close request", () => {
    expect(isSecretDialogLocked(INITIAL_SECRET_DIALOG_STATE)).toBe(false);
    expect(isSecretDialogLocked({ phase: "submitting" })).toBe(true);
    expect(isSecretDialogLocked({ phase: "revealed", secret })).toBe(true);

    const onClose = vi.fn();
    const handlers = getModalDialogHandlers({ preventClose: true, onClose });
    const event = { preventDefault: vi.fn() };
    handlers.onEscapeKeyDown(event);
    handlers.onOpenChange(false);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("returns to the form on failure and reports the code", async () => {
    const h = harness();
    const onFailure = vi.fn();
    h.run(async () => ({ success: false, error: "server text", code: "INVALID_STATE" }), onFailure);
    await h.settled();
    expect(h.state()).toMatchObject({ phase: "form", failure: { code: "INVALID_STATE" } });
    expect(onFailure).toHaveBeenCalledWith("INVALID_STATE");
  });

  it("says the outcome is unknown when the request throws, without echoing the error", async () => {
    const h = harness();
    h.run(async () => {
      throw new Error("socket canary");
    });
    await h.settled();
    expect(h.state()).toMatchObject({
      phase: "form",
      failure: { message: SYNC_NETWORK_FAILURE_MESSAGE },
    });
    expect(JSON.stringify(h.state())).not.toContain("canary");
  });

  it("explains INVALID_STATE per operation", () => {
    const failure = { code: "INVALID_STATE", message: "server text" };
    expect(secretFailureMessage("create", failure)).toContain("label already exists");
    expect(secretFailureMessage("create", failure)).toContain("limit of 10 active connections");
    expect(secretFailureMessage("rotate", failure)).toContain("already updated by someone else");
    expect(secretFailureMessage("rotate", failure)).toContain("disabled");
    expect(secretFailureMessage("rotate", { code: "FORBIDDEN", message: "server text" })).toBe(
      "server text",
    );
  });
});

describe("dialog markup", () => {
  const onClose = (): void => undefined;

  it("secret panel is read-only, autocomplete off, with the one-time warning and a copy button", () => {
    const html = renderToStaticMarkup(
      React.createElement(SecretRevealPanel, {
        secret: { ...secret, previousKeyExpiresAt: null },
        ingestUrl: INGEST,
        onDone: onClose,
      }),
    );
    const input = /<input[^>]*>/.exec(html)?.[0] ?? "";
    expect(input).toContain(SECRET);
    expect(input).toContain("readOnly");
    expect(input).toContain('autoComplete="off"');
    expect(html).toContain("This secret will not be shown again.");
    expect(html).toContain(">Copy</span>");
    expect(html).toContain("Stopped working immediately.");
    expect(html).not.toContain("href=");
  });

  it("create and rotate start without any secret; rotation defaults to the 24 hour grace", () => {
    const create = renderToStaticMarkup(
      React.createElement(CreateConnectionDialog, { organizationId: ORG, ingestUrl: INGEST, onClose }),
    );
    const rotate = renderToStaticMarkup(
      React.createElement(RotateKeyDialog, {
        organizationId: ORG,
        target: { id: CONNECTION, label: "Kestrel mailbox", keyVersion: 3 },
        ingestUrl: INGEST,
        onClose,
      }),
    );
    expect(create + rotate).not.toContain("cbsk_");
    expect(rotate).toContain("current key version 3");
    expect(rotate).toMatch(/<input[^>]*checked=""[^>]*value="24h"|<input[^>]*value="24h"[^>]*checked=""/);
    expect(rotate).toContain("suspected leak");
  });

  it("disable asks for confirmation and says it is permanent", () => {
    const html = renderToStaticMarkup(
      React.createElement(DisableConnectionDialog, {
        organizationId: ORG,
        target: { id: CONNECTION, label: "Kestrel mailbox", keyVersion: 1 },
        onClose,
        onDisabled: () => undefined,
      }),
    );
    expect(html).toContain("Disabling is permanent.");
    expect(html).toContain("Disable permanently");
  });

  it("sync and communications UI never logs, stores or parses HTML", () => {
    const root = path.resolve(__dirname, "../../src");
    const files = [
      "components/sync",
      "components/communications",
      "app/app/[orgSlug]/communications",
      "app/app/[orgSlug]/settings/sync",
    ].flatMap((dir) =>
      readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => /\.tsx?$/.test(file))
        .map((file) => path.join(root, dir, file)),
    );
    files.push(
      path.join(root, "hooks/sync-secret-state.ts"),
      path.join(root, "hooks/use-sync-secret-dialog.ts"),
    );
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(
        /dangerouslySetInnerHTML|innerHTML|DOMParser|console\.|localStorage|sessionStorage/,
      );
    }
  });
});
