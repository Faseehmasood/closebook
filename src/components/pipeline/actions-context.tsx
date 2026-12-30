"use client";

import * as React from "react";

import type {
  CommitmentSnapshot,
  DealSnapshot,
  HostNotice,
} from "@/components/pipeline/types";
import type { SupportedCurrency } from "@/lib/schemas/common";
import type { MoveTarget } from "@/lib/schemas/pipeline-ui";

export type ActiveDialog =
  | { kind: "create" }
  | { kind: "move"; deal: DealSnapshot; target: MoveTarget }
  | { kind: "close"; deal: DealSnapshot }
  | { kind: "release"; deal: DealSnapshot }
  | { kind: "void"; commitment: CommitmentSnapshot };

/** One instance per subject: typed amounts and request ids must never carry to another deal. */
export function getPipelineDialogKey(dialog: ActiveDialog): string {
  switch (dialog.kind) {
    case "create":
      return "create";
    case "move":
      return `move:${dialog.deal.id}:${dialog.target.stage}`;
    case "close":
    case "release":
      return `${dialog.kind}:${dialog.deal.id}`;
    case "void":
      return `void:${dialog.commitment.id}`;
  }
}

export interface PipelineActionsApi {
  open: (dialog: ActiveDialog) => void;
}

const NOOP_API: PipelineActionsApi = { open: () => undefined };

const PipelineActionsContext = React.createContext<PipelineActionsApi>(NOOP_API);

export const PipelineActionsProvider = PipelineActionsContext.Provider;

/** Without a host (read-only views, server tests) opening a dialog is a no-op. */
export function usePipelineActions(): PipelineActionsApi {
  return React.useContext(PipelineActionsContext);
}

/** Props shared by every pipeline dialog; supplied by the host. */
export interface DialogCommonProps {
  organizationId: string;
  currency: SupportedCurrency;
  onCancel: () => void;
  onComplete: (notice: HostNotice) => void;
}
