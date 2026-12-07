import * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";

const ROWS = [1, 2, 3, 4, 5, 6] as const;

export function CrmListSkeleton({
  label,
}: {
  label: string;
}): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <span className="sr-only">{label}</span>
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        {ROWS.map((row) => (
          <div
            key={row}
            className="grid grid-cols-2 gap-4 px-5 py-4 sm:grid-cols-4"
          >
            <Skeleton className="h-4 w-44 max-w-full" />
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-5 w-20" />
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-8 w-40" />
      </div>
    </div>
  );
}

export function CrmHeaderSkeleton(): React.JSX.Element {
  return (
    <div aria-hidden="true" className="space-y-2">
      <Skeleton className="h-9 w-72 max-w-full" />
      <Skeleton className="h-4 w-96 max-w-full" />
    </div>
  );
}
