"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { dismissAiSuggestionAction } from "@/actions/ai-suggestions";
import { DialogFooter, ModalDialog } from "@/components/pipeline/modal-dialog";
import { PipelineActionAlert } from "@/components/pipeline/pipeline-notices";
import { refreshWhenOutdated, requiresFreshReview } from "@/components/review/review-runners";
import type { SuggestionSnapshot } from "@/components/review/review-view";
import { usePipelineAction } from "@/hooks/use-pipeline-action";
import { dismissAiSuggestionSchema } from "@/lib/schemas/ai-suggestions";

/**
 * Cancel comes before the destructive button: the dialog focuses its first tabbable control on
 * open, so initial focus lands on Cancel.
 */
export function DismissDialog({
  organizationId,
  snapshot,
  onCancel,
  onComplete,
}: {
  organizationId: string;
  snapshot: SuggestionSnapshot;
  onCancel: () => void;
  onComplete: (message: string) => void;
}): React.JSX.Element {
  const router = useRouter();
  const { failure, isPending, submit } = usePipelineAction();
  const { institutionName, fundName } = snapshot;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const action = refreshWhenOutdated(dismissAiSuggestionAction, () => router.refresh());
    submit({
      schema: dismissAiSuggestionSchema,
      input: { organizationId, suggestionId: snapshot.id },
      action,
      onSuccess: () =>
        onComplete(
          `Dismissed the suggestion for ${institutionName}. The deal was not changed.`,
        ),
    });
  }

  return (
    <ModalDialog
      title="Dismiss AI suggestion"
      description={`${institutionName}, ${fundName}`}
      onClose={onCancel}
      preventClose={isPending}
    >
      <form noValidate aria-busy={isPending} onSubmit={handleSubmit} className="space-y-4">
        <PipelineActionAlert failure={failure} />
        <p className="text-sm text-foreground">
          The deal will not change. This can&apos;t be undone: this version of the message
          can&apos;t be analyzed again for this deal, for anyone in your workspace.
        </p>
        <DialogFooter
          isPending={isPending}
          submitLabel="Dismiss suggestion"
          pendingLabel="Dismissing..."
          submitDisabled={requiresFreshReview(failure?.code)}
          destructive
          onCancel={onCancel}
        />
      </form>
    </ModalDialog>
  );
}
