import * as React from "react";

import { CrmHeaderSkeleton, CrmListSkeleton } from "@/components/crm/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function LpInstitutionLoading(): React.JSX.Element {
  return (
    <div className="space-y-6">
      <Skeleton className="h-8 w-32" />
      <CrmHeaderSkeleton />
      <Skeleton className="h-36 w-full rounded-lg" />
      <CrmListSkeleton label="Loading LP institution..." />
      <Skeleton className="h-28 w-full rounded-lg" />
    </div>
  );
}
