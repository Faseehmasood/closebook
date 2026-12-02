import * as React from "react";
import Link from "next/link";
import { Landmark, Lock } from "lucide-react";

import { Badge } from "@/components/ui/badge";

export function InstitutionalHeader(): React.JSX.Element {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="group inline-flex items-center gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <span
              aria-hidden="true"
              className="flex h-9 w-9 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm transition-colors group-hover:bg-primary/90"
            >
              <Landmark className="h-4 w-4" />
            </span>
            <span className="flex flex-col">
              <span className="text-sm font-semibold tracking-tight text-foreground">
                Closebook
              </span>
              <span className="text-[11px] font-medium text-muted-foreground">
                Capital Formation &amp; IR
              </span>
            </span>
          </Link>

          <nav
            aria-label="Workspace foundation sections"
            className="hidden items-center gap-5 border-l border-border pl-6 md:flex"
          >
            <a
              href="#architecture-posture"
              className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Security &amp; Guardrails
            </a>
            <a
              href="#fund-preview"
              className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              LP Pipeline Preview
            </a>
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          <Badge variant="secondary" className="hidden sm:inline-flex">
            Cycle 1 Foundation
          </Badge>
          <Badge variant="outline" className="gap-1.5 text-muted-foreground">
            <Lock aria-hidden="true" className="h-3 w-3 text-primary" />
            <span>Auth &amp; Org Switcher · Cycle 2</span>
          </Badge>
        </div>
      </div>
    </header>
  );
}
