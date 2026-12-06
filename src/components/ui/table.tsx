import * as React from "react";

import { cn } from "@/components/ui/utils";

export type TableProps = React.ComponentProps<"table">;

export function Table({
  className,
  ...props
}: TableProps): React.JSX.Element {
  return (
    <div className="relative w-full overflow-x-auto">
      <table
        className={cn("w-full caption-bottom border-collapse text-left text-sm", className)}
        {...props}
      />
    </div>
  );
}

export type TableHeaderProps = React.ComponentProps<"thead">;

export function TableHeader({
  className,
  ...props
}: TableHeaderProps): React.JSX.Element {
  return (
    <thead
      className={cn(
        "border-b border-border bg-secondary/50 text-xs font-medium uppercase tracking-wider text-muted-foreground [&_tr]:border-b",
        className,
      )}
      {...props}
    />
  );
}

export type TableBodyProps = React.ComponentProps<"tbody">;

export function TableBody({
  className,
  ...props
}: TableBodyProps): React.JSX.Element {
  return (
    <tbody
      className={cn(
        "divide-y divide-border bg-card [&_tr:last-child]:border-0",
        className,
      )}
      {...props}
    />
  );
}

export type TableFooterProps = React.ComponentProps<"tfoot">;

export function TableFooter({
  className,
  ...props
}: TableFooterProps): React.JSX.Element {
  return (
    <tfoot
      className={cn(
        "border-t border-border bg-secondary/40 font-medium [&>tr]:last:border-b-0",
        className,
      )}
      {...props}
    />
  );
}

export type TableRowProps = React.ComponentProps<"tr">;

export function TableRow({
  className,
  ...props
}: TableRowProps): React.JSX.Element {
  return (
    <tr
      className={cn(
        "border-b border-border transition-colors hover:bg-secondary/35 data-[state=selected]:bg-secondary",
        className,
      )}
      {...props}
    />
  );
}

export type TableHeadProps = React.ComponentProps<"th">;

export function TableHead({
  className,
  ...props
}: TableHeadProps): React.JSX.Element {
  return (
    <th
      scope="col"
      className={cn(
        "h-10 px-4 py-3 text-left align-middle text-xs font-medium uppercase tracking-wider text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export type TableCellProps = React.ComponentProps<"td">;

export function TableCell({
  className,
  ...props
}: TableCellProps): React.JSX.Element {
  return (
    <td
      className={cn("px-4 py-3.5 align-middle text-sm text-foreground", className)}
      {...props}
    />
  );
}

export type TableCaptionProps = React.ComponentProps<"caption">;

export function TableCaption({
  className,
  ...props
}: TableCaptionProps): React.JSX.Element {
  return (
    <caption
      className={cn("mt-4 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}
