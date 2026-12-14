import * as React from "react";
import Link from "next/link";

import { communicationHref } from "@/components/communications/communication-href";
import { safeUtcDateTime } from "@/components/pipeline/format";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import type { CommunicationSummaryDTO } from "@/lib/schemas/communications";

export function CommunicationList({
  orgSlug,
  items,
  label,
}: {
  orgSlug: string;
  items: readonly CommunicationSummaryDTO[];
  label: string;
}): React.JSX.Element {
  return (
    <ul
      aria-label={label}
      className="divide-y divide-border rounded-lg border border-border bg-card shadow-sm"
    >
      {items.map((item) => (
        <li key={item.id} className="space-y-1.5 px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{item.kind === "email" ? "Email" : "Meeting"}</Badge>
            <span className="text-xs text-muted-foreground tabular-nums">
              {safeUtcDateTime(item.occurredAt)}
            </span>
          </div>
          <Link
            href={communicationHref(orgSlug, item.id)}
            className="block break-words text-sm font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {item.subject || "(No subject)"}
          </Link>
          {item.snippet ? (
            <p className="line-clamp-2 break-words text-xs text-muted-foreground">{item.snippet}</p>
          ) : null}
          <p className="text-xs text-muted-foreground tabular-nums">
            Participants: {item.participantCount} · LP institutions matched:{" "}
            {item.matchedInstitutionCount} · Unknown: {item.unknownParticipantCount}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function CursorPagination({
  label,
  newestHref,
  olderHref,
}: {
  label: string;
  newestHref: string | null;
  olderHref: string | null;
}): React.JSX.Element | null {
  if (!newestHref && !olderHref) return null;
  const linkClass = buttonVariants({ variant: "outline", size: "sm" });
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-end gap-2">
      {newestHref ? (
        <Link href={newestHref} scroll={false} className={linkClass}>
          Newest
        </Link>
      ) : null}
      {olderHref ? (
        <Link href={olderHref} scroll={false} rel="next" className={linkClass}>
          Older
        </Link>
      ) : null}
    </nav>
  );
}
