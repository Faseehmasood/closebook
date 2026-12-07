import "server-only";

import { CRM_PAGE_SIZE, type Paginated } from "@/lib/schemas/crm";

interface PageResponse {
  data: unknown;
  error: { code?: string } | null;
  count: number | null;
}

function totalPagesFor(count: number): number {
  return Math.max(1, Math.ceil(count / CRM_PAGE_SIZE));
}

/**
 * Exact-count offset pagination. A page past the end (PostgREST `PGRST103`, or an empty result
 * with a count) is clamped to the last page.
 *
 * `build(head)` must return a freshly filtered query; `window` adds ordering and the row range.
 */
export async function fetchPage<TBuilder extends PromiseLike<PageResponse>, TItem>(
  requestedPage: number,
  build: (head: boolean) => TBuilder,
  window: (builder: TBuilder, from: number, to: number) => PromiseLike<PageResponse>,
  mapRow: (row: unknown) => TItem | null,
  failureMessage: string,
): Promise<Paginated<TItem>> {
  const run = (page: number): PromiseLike<PageResponse> => {
    const from = (page - 1) * CRM_PAGE_SIZE;
    return window(build(false), from, from + CRM_PAGE_SIZE - 1);
  };

  let page = requestedPage;
  let response = await run(page);

  if (response.error?.code === "PGRST103") {
    const counted = await build(true);
    if (counted.error) {
      throw new Error(failureMessage);
    }
    page = totalPagesFor(counted.count ?? 0);
    response = await run(page);
  } else if (!response.error && page > totalPagesFor(response.count ?? 0)) {
    page = totalPagesFor(response.count ?? 0);
    response = await run(page);
  }

  if (response.error || !Array.isArray(response.data)) {
    throw new Error(failureMessage);
  }

  const items: TItem[] = [];
  let droppedRowCount = 0;
  for (const row of response.data as unknown[]) {
    const mapped = mapRow(row);
    if (mapped === null) {
      droppedRowCount += 1;
    } else {
      items.push(mapped);
    }
  }

  const totalCount = response.count ?? items.length;
  return {
    items,
    page,
    pageSize: CRM_PAGE_SIZE,
    totalCount,
    totalPages: totalPagesFor(totalCount),
    droppedRowCount,
  };
}
