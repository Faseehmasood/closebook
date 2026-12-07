"use client";

import * as React from "react";

import { CrmRouteError } from "@/components/crm/route-error";

export default function LpDirectoryError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}): React.JSX.Element {
  return (
    <CrmRouteError
      title="LP Directory Temporarily Unavailable"
      digest={error.digest}
      reset={reset}
    />
  );
}
