import * as React from "react";

import { CrmHeaderSkeleton, CrmListSkeleton } from "@/components/crm/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function SyncSettingsLoading(): React.JSX.Element {
  return (
    <div className="space-y-6">
      <CrmHeaderSkeleton />
      <Skeleton className="h-16 w-full rounded-lg" />
      <CrmListSkeleton label="Loading sync connections..." />
    </div>
  );
}
