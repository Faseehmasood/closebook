import * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";

const ROWS = [1, 2, 3, 4, 5] as const;

export function VdrHeaderSkeleton(): React.JSX.Element {
  return (
    <div aria-hidden="true" className="space-y-2">
      <Skeleton className="h-9 w-64 max-w-full" />
      <Skeleton className="h-4 w-96 max-w-full" />
    </div>
  );
}

/** Folders column plus the document table (matches the loaded VDR page geometry). */
export function VdrContentSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="grid grid-cols-1 gap-6 lg:grid-cols-[18rem_1fr]">
      <span className="sr-only">Loading data room...</span>
      <div aria-hidden="true" className="space-y-3">
        <Skeleton className="h-6 w-28" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-40 w-full rounded-lg" />
      </div>
      <div aria-hidden="true" className="space-y-3">
        <Skeleton className="h-6 w-36" />
        <div className="divide-y divide-border rounded-lg border border-border bg-card">
          {ROWS.map((row) => (
            <div key={row} className="grid grid-cols-3 gap-4 px-4 py-4 sm:grid-cols-5">
              <Skeleton className="h-4 w-40 max-w-full" />
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-5 w-24" />
              <Skeleton className="hidden h-4 w-20 sm:block" />
              <Skeleton className="hidden h-8 w-24 sm:block" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function VdrDocumentSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">Loading document...</span>
      <Skeleton aria-hidden="true" className="h-8 w-32" />
      <VdrHeaderSkeleton />
      <Skeleton aria-hidden="true" className="h-24 w-full rounded-lg" />
      <Skeleton aria-hidden="true" className="h-40 w-full rounded-lg" />
      <Skeleton aria-hidden="true" className="h-40 w-full rounded-lg" />
    </div>
  );
}

export function VdrSectionSkeleton({ label }: { label: string }): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <span className="sr-only">{label}</span>
      <Skeleton aria-hidden="true" className="h-6 w-40" />
      <Skeleton aria-hidden="true" className="h-28 w-full rounded-lg" />
    </div>
  );
}
