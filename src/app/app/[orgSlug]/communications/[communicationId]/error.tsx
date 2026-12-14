"use client";

import * as React from "react";

import { CrmRouteError } from "@/components/crm/route-error";

export default function CommunicationDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}): React.JSX.Element {
  return <CrmRouteError title="Communication Temporarily Unavailable" digest={error.digest} reset={reset} />;
}
