import * as React from "react";

import {
  cursorPageHref,
  firstParam,
  RECEIVED_MATCHING_COPY,
} from "@/components/communications/communication-href";
import { CommunicationList, CursorPagination } from "@/components/communications/communication-list";
import { DataWarning } from "@/components/crm/notices";
import { parseCommunicationCursor } from "@/lib/schemas/communications";
import type { RawSearchParams } from "@/lib/schemas/crm";
import { type CommunicationPage, listLpCommunications } from "@/lib/services/communications";

export const LP_COMMUNICATIONS_EMPTY = "No synced communications matched when received.";

/** Async section: a failed read degrades only this section, never the LP page. */
export async function LpCommunicationsSection({
  orgSlug,
  organizationId,
  institutionId,
  searchParams,
}: {
  orgSlug: string;
  organizationId: string;
  institutionId: string;
  searchParams: RawSearchParams;
}): Promise<React.JSX.Element> {
  const cursor = parseCommunicationCursor(firstParam(searchParams["commBefore"]));
  const path = `/app/${orgSlug}/lps/${institutionId}`;

  let page: CommunicationPage | null = null;
  try {
    page = await listLpCommunications(organizationId, institutionId, cursor);
  } catch {
    page = null;
  }

  return (
    <section aria-labelledby="lp-communications-heading" className="space-y-3">
      <div className="space-y-1">
        <h2
          id="lp-communications-heading"
          className="text-lg font-semibold tracking-tight text-foreground"
        >
          Communications
        </h2>
        <p className="text-xs text-muted-foreground">{RECEIVED_MATCHING_COPY}</p>
      </div>

      {page === null ? (
        <DataWarning>
          Communications could not be loaded. The rest of this page is unaffected. Reload the
          page to try again.
        </DataWarning>
      ) : (
        <>
          {page.droppedRowCount > 0 ? (
            <DataWarning>
              {page.droppedRowCount} communication record(s) failed validation and are not shown.
            </DataWarning>
          ) : null}
          {page.items.length > 0 ? (
            <CommunicationList
              orgSlug={orgSlug}
              items={page.items}
              label="Communications with this institution"
            />
          ) : page.droppedRowCount === 0 ? (
            <p className="rounded-lg border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">
              {cursor ? "No older communications." : LP_COMMUNICATIONS_EMPTY}
            </p>
          ) : null}
          <CursorPagination
            label="Communications pages"
            newestHref={cursor ? cursorPageHref(path, searchParams, "commBefore", null) : null}
            olderHref={
              page.nextCursor
                ? cursorPageHref(path, searchParams, "commBefore", page.nextCursor)
                : null
            }
          />
        </>
      )}
    </section>
  );
}
