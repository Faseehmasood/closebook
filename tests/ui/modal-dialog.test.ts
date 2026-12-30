import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Props the component hands to the Radix wrappers, captured to prove the wiring. */
const captured = vi.hoisted(() => ({
  root: null as Record<string, unknown> | null,
  content: null as Record<string, unknown> | null,
}));

vi.mock("@/components/ui/dialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/dialog")>();
  return {
    ...actual,
    Dialog: (props: React.ComponentProps<typeof actual.Dialog>) => {
      captured.root = props as Record<string, unknown>;
      return React.createElement(actual.Dialog, props);
    },
    DialogContent: (props: React.ComponentProps<typeof actual.DialogContent>) => {
      captured.content = props as Record<string, unknown>;
      return React.createElement(actual.DialogContent, props);
    },
  };
});

import { getPipelineDialogKey } from "@/components/pipeline/actions-context";
import { claimDialogSlot } from "@/components/pipeline/dialog-slot";
import {
  getFocusAfterPending,
  shouldFocusDialogContainer,
  getFocusReturnTarget,
  getModalDialogHandlers,
  ModalDialog,
  type ModalDialogProps,
} from "@/components/pipeline/modal-dialog";

function render(props: Partial<ModalDialogProps> = {}): string {
  return renderToStaticMarkup(
    React.createElement(ModalDialog, {
      title: "Record close",
      onClose: vi.fn(),
      children: React.createElement("p", null, "body"),
      ...props,
    }),
  );
}

type Handler = (event: { preventDefault: () => void }) => void;
const fire = (name: string): number => {
  const preventDefault = vi.fn();
  (captured.content?.[name] as Handler)({ preventDefault });
  return preventDefault.mock.calls.length;
};

beforeEach(() => {
  captured.root = null;
  captured.content = null;
});

describe("ModalDialog server markup", () => {
  it("renders a labelled, described modal dialog without a portal", () => {
    const html = render({ description: "Beacon Endowment" });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    const titleId = /aria-labelledby="([^"]+)"/.exec(html)?.[1];
    const descriptionId = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(html).toContain(`id="${titleId}"`);
    expect(html).toMatch(/<h2[^>]*>Record close<\/h2>/);
    expect(html).toMatch(new RegExp(`<p id="${descriptionId}"[^>]*>Beacon Endowment</p>`));
    expect(html).toContain("!m-0");
    expect(html).toContain("z-50");
    expect(html).not.toContain("translate");
  });

  it("has no aria-describedby without a description", () => {
    const html = render();
    expect(html).toContain('role="dialog"');
    expect(html).not.toContain("aria-describedby");
  });
});

describe("ModalDialog close rules", () => {
  it("while saving, blocks Escape, outside click and outside interaction", () => {
    const onClose = vi.fn();
    render({ preventClose: true, onClose });
    expect(captured.root?.open).toBe(true);
    for (const name of ["onEscapeKeyDown", "onPointerDownOutside", "onInteractOutside"]) {
      expect(fire(name), name).toBe(1);
    }
    (captured.root?.onOpenChange as (open: boolean) => void)(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("when idle, Escape closes but an outside click never does", () => {
    const onClose = vi.fn();
    render({ onClose });
    expect(fire("onEscapeKeyDown")).toBe(0);
    expect(fire("onPointerDownOutside")).toBe(1);
    expect(fire("onInteractOutside")).toBe(1);
    expect(onClose).not.toHaveBeenCalled();
    (captured.root?.onOpenChange as (open: boolean) => void)(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    getModalDialogHandlers({ preventClose: false, onClose }).onOpenChange(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("focus return decision", () => {
  const body = {};
  const opener = { isConnected: true };

  it("returns to the opener when nobody moved focus", () => {
    expect(getFocusReturnTarget({ activeElement: body, body, opener })).toBe(opener);
    expect(getFocusReturnTarget({ activeElement: null, body, opener })).toBe(opener);
  });

  it("leaves focus where a host already put it", () => {
    expect(getFocusReturnTarget({ activeElement: {}, body, opener })).toBeNull();
  });

  it("does nothing when the opener is gone or unknown", () => {
    expect(getFocusReturnTarget({ activeElement: body, body, opener: { isConnected: false } })).toBeNull();
    expect(getFocusReturnTarget({ activeElement: body, body, opener: null })).toBeNull();
  });
});

describe("focus while a request is pending", () => {
  it.each([
    ["focus fell to the body", true, false, false, true],
    ["the focused control is now disabled", true, true, true, true],
    ["an enabled field (revealed secret) has focus", true, true, false, false],
    ["nothing is pending", false, false, false, false],
  ])("%s", (_name, preventClose, activeInside, activeDisabled, expected) => {
    expect(shouldFocusDialogContainer({ preventClose, activeInside, activeDisabled })).toBe(expected);
  });

  it("after an error returns to the earlier control, else the first enabled one", () => {
    const base = { activeIsUsableControl: false, previous: "amount", firstEnabled: "cancel" };
    expect(getFocusAfterPending(base)).toBe("amount");
    expect(getFocusAfterPending({ ...base, previous: null })).toBe("cancel");
    expect(getFocusAfterPending({ ...base, activeIsUsableControl: true })).toBeNull();
  });
});

describe("one dialog per host", () => {
  it("a second claim in the same tick is refused until the slot is released", () => {
    const slot = { current: false };
    expect(claimDialogSlot(slot)).toBe(true);
    expect(claimDialogSlot(slot)).toBe(false);
    slot.current = false;
    expect(claimDialogSlot(slot)).toBe(true);
  });

  it.each([
    "pipeline/actions-host.tsx",
    "review/review-actions-host.tsx",
    "sync/sync-actions-host.tsx",
  ])("%s claims the slot before opening and releases it on close", (file) => {
    const source = readFileSync(path.resolve(__dirname, "../../src/components", file), "utf8");
    expect(source).toContain("if (!claimDialogSlot(slot)) return;");
    expect(source).toContain("slot.current = false;");
  });
});

describe("pipeline dialog keys", () => {
  const deal = (id: string) => ({
    id,
    lpName: "Beacon Endowment",
    stage: "hard_circle" as const,
    openAmountCents: 100,
    rowVersion: 1,
    hasLiveCommitments: false,
    ledgerComplete: true,
  });
  const commitment = (id: string) => ({ id, lpName: "Beacon Endowment", closeNumber: 1, amountCents: 100 });

  it("differs for every kind, deal, commitment and target", () => {
    const keys = [
      getPipelineDialogKey({ kind: "create" }),
      getPipelineDialogKey({ kind: "close", deal: deal("a") }),
      getPipelineDialogKey({ kind: "close", deal: deal("b") }),
      getPipelineDialogKey({ kind: "release", deal: deal("a") }),
      getPipelineDialogKey({
        kind: "move",
        deal: deal("a"),
        target: { stage: "declined", requiresAmount: false, label: "x" },
      }),
      getPipelineDialogKey({
        kind: "move",
        deal: deal("a"),
        target: { stage: "soft_circle", requiresAmount: true, label: "y" },
      }),
      getPipelineDialogKey({ kind: "void", commitment: commitment("a") }),
      getPipelineDialogKey({ kind: "void", commitment: commitment("b") }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});
