import * as React from "react";

import {
  PipelineContentSkeleton,
  PipelineHeaderSkeleton,
} from "@/components/pipeline/pipeline-skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function PipelineLoading(): React.JSX.Element {
  return (
    <div className="space-y-6">
      <PipelineHeaderSkeleton />
      <Skeleton className="h-14 w-full max-w-md" />
      <PipelineContentSkeleton />
    </div>
  );
}
