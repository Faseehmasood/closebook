import * as React from "react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

const MEMBER_ROW_SLOTS = [1, 2, 3, 4] as const;

export default function WorkspaceMembersLoading(): React.JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading workspace member directory"
      className="space-y-8"
    >
      <span className="sr-only">
        Loading workspace member directory and RBAC controls...
      </span>

      {/* Header Skeleton */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Skeleton className="h-5 w-40 rounded-md" />
            <Skeleton className="h-5 w-24 rounded-md" />
          </div>
          <Skeleton className="h-8 w-96 max-w-full" />
          <Skeleton className="h-4 w-full max-w-xl" />
        </div>
        <Skeleton className="h-8 w-36 rounded-md" />
      </div>

      {/* Invite Card Skeleton */}
      <Card>
        <CardHeader className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-6 w-72 max-w-full" />
            <Skeleton className="h-5 w-36 rounded-md" />
          </div>
          <Skeleton className="h-4 w-full max-w-lg" />
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            <Skeleton className="h-9 md:col-span-6" />
            <Skeleton className="h-9 md:col-span-4" />
            <Skeleton className="h-9 md:col-span-2" />
          </div>
        </CardContent>
      </Card>

      {/* Member Directory Table Skeleton */}
      <Card>
        <CardHeader className="space-y-2 border-b border-border pb-5">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-6 w-60" />
            <Skeleton className="h-5 w-24 rounded-md" />
          </div>
          <Skeleton className="h-4 w-96 max-w-full" />
        </CardHeader>
        <CardContent className="p-0">
          <div className="divide-y divide-border">
            {MEMBER_ROW_SLOTS.map((row) => (
              <div
                key={row}
                className="grid grid-cols-1 gap-3 px-6 py-4 sm:grid-cols-4 sm:items-center"
              >
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-44" />
                  <Skeleton className="h-3 w-52" />
                </div>
                <Skeleton className="h-5 w-24 rounded-md" />
                <Skeleton className="h-5 w-24 rounded-md" />
                <Skeleton className="h-4 w-28 sm:ml-auto" />
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
