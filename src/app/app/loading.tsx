import * as React from "react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function WorkspaceEntryLoading(): React.JSX.Element {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      role="status"
      aria-live="polite"
      aria-label="Resolving institutional workspace context"
      className="mx-auto flex min-h-screen w-full max-w-xl items-center px-4 py-16 focus:outline-none sm:px-6"
    >
      <span className="sr-only">
        Resolving active organization membership and routing to workspace...
      </span>
      <Card className="w-full">
        <CardHeader className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-9 w-9 rounded-md" />
            <Skeleton className="h-5 w-32 rounded-md" />
          </div>
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-4 w-full" />
        </CardHeader>
        <CardContent className="space-y-3">
          <Skeleton className="h-10 w-full rounded-md" />
          <Skeleton className="h-4 w-3/4" />
        </CardContent>
      </Card>
    </main>
  );
}
