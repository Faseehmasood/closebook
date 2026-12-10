import * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { VdrContentSkeleton, VdrHeaderSkeleton } from "@/components/vdr/vdr-skeletons";

export default function VdrLoading(): React.JSX.Element {
  return (
    <div className="space-y-6">
      <VdrHeaderSkeleton />
      <Skeleton aria-hidden="true" className="h-14 w-full max-w-md" />
      <VdrContentSkeleton />
    </div>
  );
}
