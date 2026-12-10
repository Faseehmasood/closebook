"use client";

import * as React from "react";

import { CrmRouteError } from "@/components/crm/route-error";

export default function DealDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}): React.JSX.Element {
  return (
    <CrmRouteError
      title="Deal Temporarily Unavailable"
      digest={error.digest}
      reset={reset}
    />
  );
}
