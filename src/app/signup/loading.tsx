import * as React from "react";

import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function SignupLoading(): React.JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading institutional account registration"
      className="mx-auto max-w-xl space-y-6 px-4 py-10 sm:px-6 lg:py-14"
    >
      <span className="sr-only">
        Loading Closebook institutional account registration...
      </span>

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Skeleton className="h-5 w-36 rounded-md" />
          <Skeleton className="h-4 w-44" />
        </div>
        <Skeleton className="h-8 w-72 max-w-full" />
        <Skeleton className="h-4 w-full max-w-md" />
      </div>

      <Card>
        <CardHeader className="space-y-2">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-4 w-full" />
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-9 w-full rounded-md" />
          </div>
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-9 w-full rounded-md" />
          </div>
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-9 w-full rounded-md" />
            <Skeleton className="h-3.5 w-72 max-w-full" />
          </div>
          <Skeleton className="h-9 w-full rounded-md" />
        </CardContent>
        <CardFooter className="justify-between border-t border-border px-6 py-4">
          <Skeleton className="h-4 w-52" />
          <Skeleton className="h-4 w-36" />
        </CardFooter>
      </Card>
    </div>
  );
}
