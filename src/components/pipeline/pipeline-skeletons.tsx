import * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";

const STATS = [1, 2, 3, 4, 5, 6] as const;
const COLUMNS = [1, 2, 3, 4, 5, 6] as const;

/** Geometry-matched placeholder for summary cards plus the board (no layout shift). */
export function PipelineContentSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">Loading pipeline...</span>
      <div aria-hidden="true" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {STATS.map((item) => (
          <Skeleton key={item} className="h-[5.5rem] w-full rounded-lg" />
        ))}
      </div>
      <div
        aria-hidden="true"
        className="relative grid auto-cols-[minmax(15rem,1fr)] grid-flow-col gap-3 overflow-x-hidden"
      >
        {COLUMNS.map((item) => (
          <Skeleton key={item} className="h-64 w-full rounded-lg" />
        ))}
      </div>
    </div>
  );
}

export function PipelineHeaderSkeleton(): React.JSX.Element {
  return (
    <div aria-hidden="true" className="space-y-2">
      <Skeleton className="h-9 w-64 max-w-full" />
      <Skeleton className="h-4 w-96 max-w-full" />
    </div>
  );
}

export function LpPipelineSectionSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <span className="sr-only">Loading pipeline deals...</span>
      <Skeleton aria-hidden="true" className="h-6 w-28" />
      <Skeleton aria-hidden="true" className="h-28 w-full rounded-lg" />
    </div>
  );
}

export function DealDetailSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">Loading deal...</span>
      <Skeleton aria-hidden="true" className="h-8 w-40" />
      <PipelineHeaderSkeleton />
      <Skeleton aria-hidden="true" className="h-32 w-full rounded-lg" />
      <Skeleton aria-hidden="true" className="h-48 w-full rounded-lg" />
      <Skeleton aria-hidden="true" className="h-48 w-full rounded-lg" />
    </div>
  );
}
