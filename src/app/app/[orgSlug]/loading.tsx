import * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";

const LINK_SLOTS = [1, 2, 3, 4, 5, 6] as const;

export default function WorkspaceHomeLoading(): React.JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading workspace home"
      className="max-w-[720px] space-y-6"
    >
      <span className="sr-only">Loading workspace home...</span>
      <Skeleton className="h-8 w-72 max-w-full" />
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        {LINK_SLOTS.map((slot) => (
          <div key={slot} className="space-y-1.5 px-4 py-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-4 w-64 max-w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
