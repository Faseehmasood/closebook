import * as React from "react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/components/ui/utils";

export interface CrmPaginationProps {
  label: string;
  page: number;
  totalPages: number;
  totalCount: number;
  hrefForPage: (page: number) => string;
}

export function CrmPagination({
  label,
  page,
  totalPages,
  totalCount,
  hrefForPage,
}: CrmPaginationProps): React.JSX.Element {
  const linkClass = buttonVariants({ variant: "outline", size: "sm" });
  const disabledClass = cn(linkClass, "pointer-events-none opacity-50");

  return (
    <nav
      aria-label={label}
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <p className="text-xs text-muted-foreground tabular-nums">
        Page {page} of {totalPages} · {totalCount}{" "}
        {totalCount === 1 ? "record" : "records"}
      </p>
      <div className="flex items-center gap-2">
        {page > 1 ? (
          <Link href={hrefForPage(page - 1)} rel="prev" className={linkClass}>
            Previous
          </Link>
        ) : (
          <span aria-disabled="true" className={disabledClass}>
            Previous
          </span>
        )}
        {page < totalPages ? (
          <Link href={hrefForPage(page + 1)} rel="next" className={linkClass}>
            Next
          </Link>
        ) : (
          <span aria-disabled="true" className={disabledClass}>
            Next
          </span>
        )}
      </div>
    </nav>
  );
}
