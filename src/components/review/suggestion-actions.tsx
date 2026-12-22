"use client";

import * as React from "react";

import { ReviewActionsContext } from "@/components/review/review-actions-host";
import {
  decisionBlockReasons,
  SANDBOX_REVIEW_REASON,
  type SuggestionSnapshot,
} from "@/components/review/review-view";
import { Button } from "@/components/ui/button";

export function SuggestionActions({
  snapshot,
  isSandbox,
}: {
  snapshot: SuggestionSnapshot;
  isSandbox: boolean;
}): React.JSX.Element {
  const actions = React.useContext(ReviewActionsContext);
  const reasonId = React.useId();
  const blocked = decisionBlockReasons(snapshot);
  const reason = isSandbox ? SANDBOX_REVIEW_REASON : blocked.approve;
  const busy = actions === null;
  const target = `${snapshot.institutionName}, ${snapshot.fundName}`;

  return (
    <div className="space-y-2">
      <div role="group" aria-label={`Review suggestion for ${target}`} className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || isSandbox || blocked.approve !== null}
          aria-describedby={reason ? reasonId : undefined}
          onClick={() => actions?.open(snapshot, "approve")}
        >
          Approve
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || isSandbox || blocked.edit !== null}
          aria-describedby={isSandbox || blocked.edit ? reasonId : undefined}
          onClick={() => actions?.open(snapshot, "edit")}
        >
          Edit &amp; approve
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy || isSandbox}
          aria-describedby={isSandbox ? reasonId : undefined}
          onClick={() => actions?.open(snapshot, "dismiss")}
        >
          Dismiss
        </Button>
      </div>
      {reason ? (
        <p id={reasonId} className="text-xs text-muted-foreground">
          {reason}
        </p>
      ) : null}
    </div>
  );
}
