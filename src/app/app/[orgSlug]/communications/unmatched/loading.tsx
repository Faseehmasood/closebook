import * as React from "react";

import { CrmHeaderSkeleton, CrmListSkeleton } from "@/components/crm/skeletons";

export default function UnmatchedCommunicationsLoading(): React.JSX.Element {
  return (
    <div className="space-y-6">
      <CrmHeaderSkeleton />
      <CrmListSkeleton label="Loading unmatched communications..." />
    </div>
  );
}
