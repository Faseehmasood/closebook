import * as React from "react";

import { cn } from "@/components/ui/utils";

export type SkeletonProps = React.ComponentProps<"div">;

export function Skeleton({
  className,
  ...props
}: SkeletonProps): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-slate-200/80", className)}
      {...props}
    />
  );
}
