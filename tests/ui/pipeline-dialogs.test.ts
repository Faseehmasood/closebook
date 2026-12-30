import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("@/actions/pipeline", () => ({
  createDealAction: vi.fn(),
  moveDealStageAction: vi.fn(),
  recordDealCloseAction: vi.fn(),
  voidDealCommitmentAction: vi.fn(),
  releaseDealOpenAmountAction: vi.fn(),
}));

import { recordDealCloseAction } from "@/actions/pipeline";
import { PipelineActionsHost } from "@/components/pipeline/actions-host";
import {
  getModalDialogHandlers,
  shouldBlockEscapeKey,
} from "@/components/pipeline/modal-dialog";
import {
  type CloseFormValues,
  submitRecordClose,
} from "@/components/pipeline/record-close-submit";
import type { HostNotice } from "@/components/pipeline/types";
import {
  NETWORK_FAILURE_MESSAGE,
  type PipelineActionFailure,
  type PipelineSubmitOptions,
  runPipelineSubmit,
} from "@/hooks/pipeline-action-runner";
import type { ActionResult } from "@/lib/schemas/common";
import { type CloseAttempt, resetCloseAttempt } from "@/lib/schemas/pipeline-ui";
import { CreateDealDialog } from "@/components/pipeline/create-deal-dialog";
import { MoveDealDialog } from "@/components/pipeline/move-deal-dialog";
import {
  CloseResultNotice,
  PipelineActionAlert,
} from "@/components/pipeline/pipeline-notices";
import { RecordCloseDialog } from "@/components/pipeline/record-close-dialog";
import { ReleaseOpenAmountDialog } from "@/components/pipeline/release-open-amount-dialog";
import type { DealSnapshot } from "@/components/pipeline/types";
import { VoidCommitmentDialog } from "@/components/pipeline/void-commitment-dialog";
import type { PipelineMutationDTO } from "@/lib/schemas/pipeline";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const OPTION_ID = "55555555-5555-4555-8555-555555555555";
const ISO_DATE = /\d{4}-\d{2}-\d{2}/;
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FUND = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const TS = "2026-03-15T14:30:00Z";

const dealSnapshot: DealSnapshot = {
  id: "11111111-1111-4111-8111-111111111111",
  lpName: "Beacon Endowment",
  stage: "hard_circle",
  openAmountCents: 1_000_000_000,
  rowVersion: 4,
  hasLiveCommitments: false,
  ledgerComplete: true,
};

const common = {
  organizationId: ORG,
  currency: "USD" as const,
  onCancel: () => undefined,
  onComplete: () => undefined,
};

function mutation(replayed: boolean, voidedAt: string | null | "none"): PipelineMutationDTO {
  return {
    replayed,
    deal: {
      id: dealSnapshot.id,
      organizationId: ORG,
      fundId: FUND,
      lpInstitutionId: "22222222-2222-4222-8222-222222222222",
      stage: "hard_circle",
      openAmountCents: 600_000_000,
      rowVersion: 5,
      createdAt: TS,
      updatedAt: TS,
    },
    commitment:
      voidedAt === "none"
        ? null
        : {
            id: "33333333-3333-4333-8333-333333333333",
            organizationId: ORG,
            dealId: dealSnapshot.id,
            fundId: FUND,
            amountCents: 400_000_000,
            closeNumber: 1,
            closedOn: "2026-03-10",
            voidedAt,
            voidReason: voidedAt === null ? null : "Entered in error",
            createdAt: TS,
          },
  };
}

describe("dialog server output", () => {
  const dialogs: [string, React.ReactElement][] = [
    ["record close", React.createElement(RecordCloseDialog, { ...common, deal: dealSnapshot })],
    [
      "move",
      React.createElement(MoveDealDialog, {
        ...common,
        deal: { ...dealSnapshot, stage: "soft_circle" },
        target: { stage: "hard_circle", requiresAmount: true, label: "Move to Hard circle" },
      }),
    ],
    [
      "reopen",
      React.createElement(MoveDealDialog, {
        ...common,
        deal: { ...dealSnapshot, stage: "closed", openAmountCents: null, hasLiveCommitments: true },
        target: { stage: "hard_circle", requiresAmount: true, label: "Reopen for further closes" },
      }),
    ],
    ["release", React.createElement(ReleaseOpenAmountDialog, { ...common, deal: dealSnapshot })],
    [
      "void",
      React.createElement(VoidCommitmentDialog, {
        ...common,
        commitment: {
          id: "44444444-4444-4444-8444-444444444444",
          lpName: "Beacon Endowment",
          closeNumber: 2,
          amountCents: 400_000_000,
        },
      }),
    ],
    [
      "create",
      React.createElement(CreateDealDialog, {
        ...common,
        fundId: FUND,
        fundName: "QA Test Fund I",
        lpOptions: [{ id: OPTION_ID, name: "Solstice Municipal Pension" }],
      }),
    ],
  ];

  it.each(dialogs)(
    "%s dialog renders no UUID or request id (nothing is generated during render)",
    (_name, element) => {
      const html = renderToStaticMarkup(element);
      expect(html).toContain('role="dialog"');
      expect(html).toContain("aria-labelledby=");
      // The create dialog lists its option ids (props); nothing else may look like an id.
      expect(html.replaceAll(OPTION_ID, "")).not.toMatch(UUID);
    },
  );

  it("record-close SSR output never pre-fills the close date from a clock", () => {
    const html = renderToStaticMarkup(
      React.createElement(RecordCloseDialog, { ...common, deal: dealSnapshot }),
    );
    expect(html).not.toMatch(ISO_DATE);
    expect(html).toContain('type="date"');
    expect(html).toContain("Close number");
    // Amount is prefilled from the open amount in major units.
    expect(html).toContain('value="10000000"');
  });

  it("amount-less moves and reopen are labelled correctly", () => {
    const html = renderToStaticMarkup(
      React.createElement(MoveDealDialog, {
        ...common,
        deal: { ...dealSnapshot, stage: "closed", openAmountCents: null, hasLiveCommitments: true },
        target: { stage: "hard_circle", requiresAmount: true, label: "Reopen for further closes" },
      }),
    );
    expect(html).toContain("Reopen for further closes");
    expect(html).toContain("Reopen deal");

    const decline = renderToStaticMarkup(
      React.createElement(MoveDealDialog, {
        ...common,
        deal: { ...dealSnapshot, stage: "engaged", openAmountCents: null },
        target: { stage: "declined", requiresAmount: false, label: "Move to Declined" },
      }),
    );
    expect(decline).not.toContain('name="openAmount"');
  });

  it("the actions host mounts no dialog until one is opened", () => {
    const html = renderToStaticMarkup(
      React.createElement(PipelineActionsHost, {
        organizationId: ORG,
        fundId: FUND,
        fundName: "QA Test Fund I",
        currency: "USD",
        lpOptions: [],
        children: React.createElement("p", null, "board"),
      }),
    );
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toMatch(UUID);
  });
});

describe("CloseResultNotice (F4 replay messaging)", () => {
  function render(result: PipelineMutationDTO): string {
    return renderToStaticMarkup(React.createElement(CloseResultNotice, { result }));
  }

  it("shows a fresh close as a success", () => {
    const html = render(mutation(false, null));
    expect(html).toContain('data-result-kind="recorded"');
    expect(html).toContain("Close recorded.");
    expect(html).toContain("emerald");
  });

  it("shows a replay of a live close as already recorded, nothing changed", () => {
    const html = render(mutation(true, null));
    expect(html).toContain('data-result-kind="replayed_live"');
    expect(html).toContain("already recorded");
    expect(html).toContain("Nothing changed");
    expect(html).not.toContain("Close recorded.");
    expect(html).not.toContain("emerald");
  });

  it("NEVER shows a replay of a voided close as recorded or closed", () => {
    const html = render(mutation(true, "2026-03-12T09:05:00Z"));
    expect(html).toContain('data-result-kind="replayed_voided"');
    expect(html).toContain("later voided");
    expect(html).toContain("Already voided, nothing changed");
    expect(html).not.toContain("Close recorded.");
    expect(html).not.toContain('data-result-kind="recorded"');
    expect(html).not.toContain("emerald");
    expect(html).not.toMatch(/\bsuccess\b/i);
  });

  it("treats a replay without a commitment as not closed", () => {
    const html = render(mutation(true, "none"));
    expect(html).toContain('data-result-kind="replayed_voided"');
    expect(html).not.toContain("Close recorded.");
  });
});

describe("PipelineActionAlert", () => {
  it("renders an alert with the server message and the guidance hint", () => {
    const html = renderToStaticMarkup(
      React.createElement(PipelineActionAlert, {
        failure: { code: "HARD_CAP_EXCEEDED", message: "This close would exceed the fund hard cap." },
      }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("This close would exceed the fund hard cap.");
    expect(html).toContain("Hard cap exceeded");
    expect(html).toContain("Reduce the amount, or raise the fund hard cap first.");
  });

  it("adds the reload-and-retry message for a stale write", () => {
    const html = renderToStaticMarkup(
      React.createElement(PipelineActionAlert, {
        failure: { code: "STALE_WRITE", message: "This deal was changed by someone else." },
      }),
    );
    expect(html).toContain("latest data has been reloaded");
  });

  it("shows only the message for an unknown code and nothing for no failure", () => {
    const unknown = renderToStaticMarkup(
      React.createElement(PipelineActionAlert, {
        failure: { code: "SOMETHING_NEW", message: "The operation could not be completed." },
      }),
    );
    expect(unknown).toContain("The operation could not be completed.");
    expect(
      renderToStaticMarkup(React.createElement(PipelineActionAlert, { failure: null })),
    ).toBe("");
  });
});

// -----------------------------------------------------------------------------
// Record-close submission: the dialog's real submit handler (`submitRecordClose`) driving the
// real submit core of `usePipelineAction` (`runPipelineSubmit`), with a mocked Server Action.
// -----------------------------------------------------------------------------
type CloseResult = ActionResult<PipelineMutationDTO>;

function deferred(): { promise: Promise<CloseResult>; resolve: (value: CloseResult) => void } {
  let resolve: (value: CloseResult) => void = () => undefined;
  const promise = new Promise<CloseResult>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** One mounted dialog instance: a fresh attempt ref, as the dialog's mount effect creates. */
function openCloseDialog(idPrefix = "1") {
  const state = {
    failure: null as PipelineActionFailure | null,
    invalid: 0,
    refreshes: 0,
    completed: [] as HostNotice[],
    transitions: [] as Promise<void>[],
  };
  const inFlight = { current: false };
  const attemptRef: { current: CloseAttempt | null } = { current: resetCloseAttempt() };
  let counter = 0;
  const generateId = vi.fn(
    () => `${idPrefix.repeat(8)}-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
  );

  function submit<TInput, TData>(options: PipelineSubmitOptions<TInput, TData>): boolean {
    return runPipelineSubmit(
      {
        inFlight,
        isPending: false,
        setFieldErrors: () => undefined,
        setFailure: (failure) => {
          state.failure = failure;
        },
        refresh: () => {
          state.refreshes += 1;
        },
        startTransition: (callback) => {
          state.transitions.push(callback());
        },
      },
      options,
    );
  }

  const send = (values: CloseFormValues): void =>
    submitRecordClose(
      {
        organizationId: ORG,
        deal: dealSnapshot,
        attemptRef,
        generateId,
        reportInvalid: () => {
          state.invalid += 1;
        },
        submit,
        onComplete: (notice) => state.completed.push(notice),
      },
      values,
    );
  const settle = async (): Promise<void> => {
    await Promise.all(state.transitions.splice(0));
  };
  return { state, inFlight, attemptRef, generateId, send, settle };
}

const VALUES: CloseFormValues = { amount: "4000000", closeNumber: "1", closedOn: "2026-03-10" };
const action = vi.mocked(recordDealCloseAction);
const sentRequestIds = (): unknown[] =>
  action.mock.calls.map((call) => (call[0] as { clientRequestId: string }).clientRequestId);

describe("RecordCloseDialog submission (mocked recordDealCloseAction)", () => {
  it("sends the parsed form with a generated request id and completes with the result", async () => {
    action.mockResolvedValueOnce({ success: true, data: mutation(false, null) });
    const dialog = openCloseDialog();
    dialog.send(VALUES);
    await dialog.settle();
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0]?.[0]).toMatchObject({
      organizationId: ORG,
      dealId: dealSnapshot.id,
      expectedRowVersion: dealSnapshot.rowVersion,
      amount: "4000000",
      closeNumber: "1",
      closedOn: "2026-03-10",
    });
    expect(sentRequestIds()[0]).toMatch(UUID);
    expect(dialog.state.completed).toEqual([{ type: "close", result: mutation(false, null) }]);
    expect(dialog.attemptRef.current).toBeNull();
    expect(dialog.state.refreshes).toBe(1);
  });

  it("refreshes the route after success and STALE_WRITE only, never after other failures", async () => {
    const run = async (result: CloseResult | Error): Promise<number> => {
      if (result instanceof Error) action.mockRejectedValueOnce(result);
      else action.mockResolvedValueOnce(result);
      const dialog = openCloseDialog();
      dialog.send(VALUES);
      await dialog.settle();
      return dialog.state.refreshes;
    };
    expect(await run({ success: true, data: mutation(false, null) })).toBe(1);
    expect(await run({ success: false, code: "STALE_WRITE", error: "Changed." })).toBe(1);
    expect(await run({ success: false, code: "HARD_CAP_EXCEEDED", error: "Over cap." })).toBe(0);
    expect(await run(new Error("network down"))).toBe(0);
  });

  it("an unchanged retry after a network failure reuses the SAME request id", async () => {
    action.mockRejectedValueOnce(new Error("network down"));
    action.mockResolvedValueOnce({ success: true, data: mutation(true, null) });
    const dialog = openCloseDialog();
    dialog.send(VALUES);
    await dialog.settle();
    expect(dialog.state.failure).toEqual({ message: NETWORK_FAILURE_MESSAGE });
    expect(dialog.inFlight.current).toBe(false);

    dialog.send({ ...VALUES });
    await dialog.settle();
    expect(action).toHaveBeenCalledTimes(2);
    expect(sentRequestIds()[1]).toBe(sentRequestIds()[0]);
    expect(dialog.generateId).toHaveBeenCalledTimes(1);
    expect(dialog.state.completed).toHaveLength(1);
  });

  it("an unchanged retry after a server rejection also reuses the id", async () => {
    action.mockResolvedValueOnce({ success: false, code: "HARD_CAP_EXCEEDED", error: "Over cap." });
    action.mockResolvedValueOnce({ success: false, code: "HARD_CAP_EXCEEDED", error: "Over cap." });
    const dialog = openCloseDialog();
    dialog.send(VALUES);
    await dialog.settle();
    dialog.send(VALUES);
    await dialog.settle();
    expect(sentRequestIds()).toHaveLength(2);
    expect(new Set(sentRequestIds()).size).toBe(1);
    expect(dialog.state.failure).toEqual({ code: "HARD_CAP_EXCEEDED", message: "Over cap." });
  });

  it("a changed payload gets a FRESH request id", async () => {
    action.mockResolvedValue({ success: false, code: "HARD_CAP_EXCEEDED", error: "Over cap." });
    const dialog = openCloseDialog();
    dialog.send(VALUES);
    await dialog.settle();
    dialog.send({ ...VALUES, amount: "3000000" });
    await dialog.settle();
    dialog.send({ ...VALUES, amount: "3000000", closedOn: "2026-03-11" });
    await dialog.settle();
    dialog.send({ ...VALUES, amount: "3000000", closedOn: "2026-03-11", closeNumber: "2" });
    await dialog.settle();
    const ids = sentRequestIds();
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });

  it("a newly opened dialog gets a fresh id, and so does a close after a success", async () => {
    action.mockRejectedValueOnce(new Error("network down"));
    const first = openCloseDialog("1");
    first.send(VALUES);
    await first.settle();

    // Closed and reopened: a new mount, a new attempt ref, the same values.
    action.mockResolvedValueOnce({ success: true, data: mutation(false, null) });
    const reopened = openCloseDialog("2");
    reopened.send(VALUES);
    await reopened.settle();
    expect(sentRequestIds()[1]).not.toBe(sentRequestIds()[0]);

    // After a success the attempt is cleared: the next close is a new request.
    action.mockResolvedValueOnce({ success: true, data: mutation(false, null) });
    reopened.send(VALUES);
    await reopened.settle();
    expect(new Set(sentRequestIds()).size).toBe(3);
  });

  it("a double click while pending sends only ONE request", async () => {
    const pending = deferred();
    action.mockReturnValueOnce(pending.promise);
    const dialog = openCloseDialog();
    dialog.send(VALUES);
    const sentAttempt = dialog.attemptRef.current;
    dialog.send(VALUES);
    dialog.send({ ...VALUES, amount: "1" });
    expect(action).toHaveBeenCalledTimes(1);
    expect(dialog.inFlight.current).toBe(true);
    // A blocked submit (even with different values) never replaces the pending attempt.
    expect(dialog.attemptRef.current).toBe(sentAttempt);
    expect(dialog.attemptRef.current?.requestId).toBe(sentRequestIds()[0]);

    pending.resolve({ success: true, data: mutation(false, null) });
    await dialog.settle();
    expect(action).toHaveBeenCalledTimes(1);
    expect(dialog.state.completed).toHaveLength(1);
    expect(dialog.inFlight.current).toBe(false);
  });

  it("invalid input sends nothing and generates no id", () => {
    const dialog = openCloseDialog();
    dialog.send({ amount: "abc", closeNumber: "0", closedOn: "" });
    expect(action).not.toHaveBeenCalled();
    expect(dialog.generateId).not.toHaveBeenCalled();
    expect(dialog.state.invalid).toBe(1);
  });

  it("repeated Escape while saving keeps the dialog open, its pending attempt and its result", async () => {
    const pending = deferred();
    action.mockReturnValueOnce(pending.promise);
    const dialog = openCloseDialog();
    dialog.send(VALUES);
    const attemptBefore = dialog.attemptRef.current;
    expect(attemptBefore).not.toBeNull();

    const onCancel = vi.fn();
    // Rebuilt on each use, as the component does on each render.
    const handlers = () =>
      getModalDialogHandlers({ preventClose: dialog.inFlight.current, onClose: onCancel });
    for (let i = 0; i < 3; i += 1) {
      expect(shouldBlockEscapeKey("Escape", dialog.inFlight.current)).toBe(true);
      const event = { preventDefault: vi.fn() };
      handlers().onEscapeKeyDown(event);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
      // Even if a close request got through, it is not reported while saving.
      handlers().onOpenChange(false);
    }
    expect(onCancel).not.toHaveBeenCalled();
    expect(dialog.attemptRef.current).toBe(attemptBefore);

    pending.resolve({ success: true, data: mutation(false, null) });
    await dialog.settle();
    expect(action).toHaveBeenCalledTimes(1);
    expect(dialog.state.completed).toEqual([{ type: "close", result: mutation(false, null) }]);

    // Not saving any more: Escape closes normally.
    expect(shouldBlockEscapeKey("Escape", dialog.inFlight.current)).toBe(false);
    const escape = { preventDefault: vi.fn() };
    handlers().onEscapeKeyDown(escape);
    expect(escape.preventDefault).not.toHaveBeenCalled();
    handlers().onOpenChange(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Escape while a failed attempt is shown closes, and the failure never leaks a new id", async () => {
    action.mockRejectedValueOnce(new Error("network down"));
    const dialog = openCloseDialog();
    dialog.send(VALUES);
    await dialog.settle();
    expect(shouldBlockEscapeKey("Escape", dialog.inFlight.current)).toBe(false);
    expect(shouldBlockEscapeKey("Enter", true)).toBe(false);
    const onCancel = vi.fn();
    getModalDialogHandlers({ preventClose: false, onClose: onCancel }).onOpenChange(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(dialog.generateId).toHaveBeenCalledTimes(1);
  });
});
