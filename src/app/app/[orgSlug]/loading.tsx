import * as React from "react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

const POSTURE_SLOTS = [1, 2, 3, 4] as const;
const AUDIT_ROW_SLOTS = [1, 2, 3, 4] as const;

export default function WorkspaceOverviewLoading(): React.JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading workspace overview"
      className="space-y-8"
    >
      <span className="sr-only">
        Loading workspace governance overview and audit ledger...
      </span>

      {/* Header Skeleton */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Skeleton className="h-5 w-36 rounded-md" />
            <Skeleton className="h-5 w-32 rounded-md" />
          </div>
          <Skeleton className="h-8 w-72 max-w-full" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <Skeleton className="h-9 w-44 rounded-md" />
      </div>

      {/* 4-Card Posture Grid Skeleton */}
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Skeleton className="h-5 w-64" />
          <Skeleton className="h-3.5 w-96 max-w-full" />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {POSTURE_SLOTS.map((slot) => (
            <Card key={slot}>
              <CardHeader className="space-y-3 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-8 w-8 rounded-md" />
                  <Skeleton className="h-5 w-24 rounded-md" />
                </div>
                <Skeleton className="h-5 w-40" />
              </CardHeader>
              <CardContent className="space-y-2">
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3.5 w-4/5" />
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      {/* Audit Log Table Skeleton */}
      <Card>
        <CardHeader className="space-y-2 border-b border-border pb-5">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-6 w-64" />
            <Skeleton className="h-5 w-24 rounded-md" />
          </div>
          <Skeleton className="h-4 w-96 max-w-full" />
        </CardHeader>
        <CardContent className="p-0">
          <div className="divide-y divide-border">
            {AUDIT_ROW_SLOTS.map((row) => (
              <div
                key={row}
                className="grid grid-cols-1 gap-3 px-6 py-4 sm:grid-cols-5 sm:items-center"
              >
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-44" />
                  <Skeleton className="h-3 w-32" />
                </div>
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-5 w-36 rounded-md" />
                <Skeleton className="h-3.5 w-28 sm:ml-auto" />
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
