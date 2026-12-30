"use client";

import * as React from "react";
import { Toaster as SonnerToaster } from "sonner";

/** Success messages only; errors stay beside the field they belong to. */
export function Toaster(
  props: React.ComponentProps<typeof SonnerToaster>,
): React.JSX.Element {
  return (
    <SonnerToaster
      theme="light"
      position="bottom-right"
      toastOptions={{
        classNames: { toast: "!rounded-lg !border-border !bg-card !font-sans !text-foreground" },
      }}
      {...props}
    />
  );
}
