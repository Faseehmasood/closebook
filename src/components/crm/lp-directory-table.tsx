import * as React from "react";
import Link from "next/link";

import { OpenPanelButton } from "@/components/crm/create-panel";
import {
  CREATE_PANEL_IDS,
  formatTicketRange,
  INSTITUTION_TYPE_LABELS,
  STRATEGY_LABELS,
} from "@/components/crm/labels";
import { DataWarning, EmptyState } from "@/components/crm/notices";
import { CrmPagination } from "@/components/crm/pagination";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type LpDirectoryQuery,
  type LpInstitutionDTO,
  type Paginated,
  toLpDirectorySearchParams,
} from "@/lib/schemas/crm";

export interface LpDirectoryTableProps {
  orgSlug: string;
  query: LpDirectoryQuery;
  result: Paginated<LpInstitutionDTO>;
  canWriteLps: boolean;
}

export function LpDirectoryTable({
  orgSlug,
  query,
  result,
  canWriteLps,
}: LpDirectoryTableProps): React.JSX.Element {
  const basePath = `/app/${orgSlug}/lps`;

  if (result.totalCount === 0) {
    const isFiltered =
      query.q !== null ||
      query.strategies.length > 0 ||
      query.types.length > 0 ||
      query.country !== null ||
      query.ticketCents !== null;

    if (isFiltered) {
      return (
        <EmptyState
          title="No LP institutions match these filters"
          description={
            query.ticketCents !== null
              ? "Try widening the filters. LPs with unknown ticket sizes are excluded while filtering by ticket."
              : "Try widening or clearing the filters."
          }
        >
          <Link
            href={basePath}
            className={buttonVariants({ variant: "outline" })}
          >
            Clear filters
          </Link>
        </EmptyState>
      );
    }

    return (
      <EmptyState
        title={
          query.includeArchived
            ? "No LP institutions yet"
            : "No active LP institutions"
        }
        description={
          canWriteLps
            ? "Add an institution to start tracking mandates, ticket sizes and contacts."
            : "There are no institutions to show."
        }
      >
        <div className="flex flex-wrap gap-2">
          {canWriteLps ? (
            <OpenPanelButton
              toggleId={CREATE_PANEL_IDS.institution}
              label="Add your first LP"
            />
          ) : null}
          {!query.includeArchived ? (
            <Link
              href={`${basePath}?includeArchived=true`}
              className={buttonVariants({ variant: "outline" })}
            >
              Include archived
            </Link>
          ) : null}
        </div>
      </EmptyState>
    );
  }

  return (
    <div className="space-y-4">
      {result.droppedRowCount > 0 ? (
        <DataWarning>
          {result.droppedRowCount} record(s) on this page failed validation and
          are not shown.
        </DataWarning>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-border bg-card shadow-sm">
        <Table>
          <caption className="sr-only">LP institution directory</caption>
          <TableHeader>
            <TableRow>
              <TableHead>Institution</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Country</TableHead>
              <TableHead>Mandate</TableHead>
              <TableHead className="text-right">Ticket size</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.items.map((institution) => (
              <TableRow key={institution.id}>
                <TableCell>
                  <Link
                    href={`${basePath}/${institution.id}`}
                    className="font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {institution.name}
                  </Link>
                  {institution.archivedAt !== null ? (
                    <Badge variant="outline" className="ml-2">
                      Archived
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell>
                  {INSTITUTION_TYPE_LABELS[institution.institutionType]}
                </TableCell>
                <TableCell>{institution.countryCode ?? "Unknown"}</TableCell>
                <TableCell className="max-w-xs">
                  {institution.mandateStrategies.length === 0 ? (
                    <span className="text-xs text-muted-foreground">
                      Not recorded
                    </span>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {institution.mandateStrategies.map((strategy) => (
                        <Badge key={strategy} variant="secondary">
                          {STRATEGY_LABELS[strategy]}
                        </Badge>
                      ))}
                    </div>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">
                  {formatTicketRange(institution)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <CrmPagination
        label="LP directory pagination"
        page={result.page}
        totalPages={result.totalPages}
        totalCount={result.totalCount}
        hrefForPage={(page) => {
          const search = toLpDirectorySearchParams({ ...query, page });
          return search ? `${basePath}?${search}` : basePath;
        }}
      />
    </div>
  );
}
