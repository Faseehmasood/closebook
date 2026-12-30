import * as React from "react";

import { CrmHeaderSkeleton, CrmListSkeleton } from "@/components/crm/skeletons";

export default function ActivityLogLoading(): React.JSX.Element {
  return (
    <div className="space-y-4">
      <CrmHeaderSkeleton />
      <CrmListSkeleton label="Loading the activity log..." />
    </div>
  );
}
