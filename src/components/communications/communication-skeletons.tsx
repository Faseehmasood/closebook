import * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";

export function LpCommunicationsSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <span className="sr-only">Loading communications...</span>
      <Skeleton className="h-6 w-44" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <Skeleton className="h-28 w-full rounded-lg" />
    </div>
  );
}
