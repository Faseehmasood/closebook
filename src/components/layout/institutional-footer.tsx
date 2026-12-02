import * as React from "react";
import { ShieldCheck } from "lucide-react";

export function InstitutionalFooter(): React.JSX.Element {
  return (
    <footer className="border-t border-border bg-card">
      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold tracking-tight text-foreground">
            <ShieldCheck aria-hidden="true" className="h-4 w-4 text-primary" />
            <span>
              Closebook · Institutional Private Markets Capital Formation &amp;
              Investor Relations
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            Synthetic Data Compliance: All fund vehicles, institutional LP
            entities, and commitment amounts displayed in sandbox previews are
            strictly fictitious.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium text-muted-foreground">
          <span>PostgreSQL RLS Isolation</span>
          <span aria-hidden="true" className="text-border">
            •
          </span>
          <span>Zero Client Secret Exposure</span>
          <span aria-hidden="true" className="text-border">
            •
          </span>
          <span>Human-in-the-Loop AI Governance</span>
        </div>
      </div>
    </footer>
  );
}
