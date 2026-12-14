import * as React from "react";

import { CrmHeaderSkeleton } from "@/components/crm/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function CommunicationDetailLoading(): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">Loading communication...</span>
      <Skeleton className="h-8 w-44" />
      <CrmHeaderSkeleton />
      <Skeleton className="h-48 w-full rounded-lg" />
      <Skeleton className="h-40 w-full rounded-lg" />
    </div>
  );
}
