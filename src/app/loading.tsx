import * as React from "react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";

const GUARDRAIL_SKELETON_SLOTS = [1, 2, 3, 4] as const;
const SUMMARY_METRIC_SLOTS = [1, 2, 3] as const;
const TABLE_ROW_SLOTS = [1, 2, 3, 4] as const;

export default function RootLoading(): React.JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading Closebook workspace"
      className="mx-auto max-w-7xl space-y-10 px-4 py-10 sm:px-6 lg:px-8 lg:py-12"
    >
      <span className="sr-only">
        Loading institutional capital formation workspace...
      </span>

      {/* Hero Skeleton */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-6 w-80 max-w-full" />
        </div>
        <div className="max-w-3xl space-y-3">
          <Skeleton className="h-10 w-full max-w-2xl" />
          <Skeleton className="h-5 w-full max-w-xl" />
          <Skeleton className="h-5 w-4/5 max-w-lg" />
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Skeleton className="h-10 w-64 rounded-md" />
          <Skeleton className="h-10 w-48 rounded-md" />
        </div>
        <Skeleton className="h-14 w-full rounded-lg" />
      </section>

      <Separator />

      {/* 4-Card Readiness Grid Skeleton */}
      <section className="space-y-4">
        <div className="space-y-2">
          <Skeleton className="h-6 w-72" />
          <Skeleton className="h-4 w-96 max-w-full" />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {GUARDRAIL_SKELETON_SLOTS.map((slot) => (
            <Card key={slot} className="flex flex-col justify-between">
              <CardHeader className="space-y-3 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-8 w-8 rounded-md" />
                  <Skeleton className="h-5 w-24 rounded-md" />
                </div>
                <Skeleton className="h-5 w-44" />
              </CardHeader>
              <CardContent className="space-y-2">
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3.5 w-11/12" />
                <Skeleton className="h-3.5 w-3/4" />
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      {/* Synthetic Fund Preview Table Skeleton */}
      <section>
        <Card>
          <CardHeader className="space-y-4 border-b border-border pb-6">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div className="space-y-2">
                <Skeleton className="h-7 w-80 max-w-full" />
                <Skeleton className="h-4 w-96 max-w-full" />
              </div>
              <Skeleton className="h-6 w-44" />
            </div>

            <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-3">
              {SUMMARY_METRIC_SLOTS.map((slot) => (
                <div
                  key={slot}
                  className="space-y-2 rounded-md border border-border bg-background px-4 py-3.5"
                >
                  <Skeleton className="h-3.5 w-36" />
                  <Skeleton className="h-8 w-28" />
                  <Skeleton className="h-3 w-40" />
                </div>
              ))}
            </div>
          </CardHeader>

          <CardContent className="p-0">
            <div className="divide-y divide-border">
              <div className="grid grid-cols-5 gap-4 bg-secondary/40 px-6 py-3.5">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="ml-auto h-3.5 w-28" />
                <Skeleton className="h-3.5 w-36" />
                <Skeleton className="ml-auto h-3.5 w-24" />
              </div>
              {TABLE_ROW_SLOTS.map((row) => (
                <div
                  key={row}
                  className="grid grid-cols-1 gap-3 px-6 py-4 sm:grid-cols-5 sm:items-center"
                >
                  <div className="space-y-1.5">
                    <Skeleton className="h-4 w-44" />
                    <Skeleton className="h-3 w-36" />
                  </div>
                  <Skeleton className="h-5 w-24" />
                  <div className="space-y-1.5 sm:ml-auto">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                  <div className="space-y-1.5">
                    <Skeleton className="h-5 w-32" />
                    <Skeleton className="h-3 w-48 max-w-full" />
                  </div>
                  <Skeleton className="h-3.5 w-28 sm:ml-auto" />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
