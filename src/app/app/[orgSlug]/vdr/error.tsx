"use client";

import * as React from "react";

import { CrmRouteError } from "@/components/crm/route-error";

export default function VdrError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}): React.JSX.Element {
  return <CrmRouteError title="Data Room Temporarily Unavailable" digest={error.digest} reset={reset} />;
}
