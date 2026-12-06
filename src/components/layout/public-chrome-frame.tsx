"use client";

import * as React from "react";
import { usePathname } from "next/navigation";

export interface PublicChromeFrameProps {
  header: React.ReactNode;
  footer: React.ReactNode;
  children: React.ReactNode;
}

export function PublicChromeFrame({
  header,
  footer,
  children,
}: PublicChromeFrameProps): React.JSX.Element {
  const pathname = usePathname();
  const isWorkspaceRoute =
    pathname === "/app" ||
    (typeof pathname === "string" && pathname.startsWith("/app/"));

  if (isWorkspaceRoute) {
    return <div className="flex min-h-screen flex-1 flex-col">{children}</div>;
  }

  return (
    <>
      {header}
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 focus:outline-none"
      >
        {children}
      </main>
      {footer}
    </>
  );
}
