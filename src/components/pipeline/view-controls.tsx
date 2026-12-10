import * as React from "react";
import Link from "next/link";

import { FUND_STATUS_LABELS } from "@/components/crm/labels";
import {
  type PipelineView,
  pipelineHref,
} from "@/components/pipeline/pipeline-query";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { FundStatus } from "@/lib/schemas/crm";

export interface FundChoice {
  id: string;
  name: string;
  status: FundStatus;
}

/**
 * Plain GET form (works without JavaScript, no client component): picking a fund and pressing
 * Show reloads the route with `?fund=...`; the current view is carried in a hidden field.
 */
export function FundPicker({
  orgSlug,
  funds,
  selectedFundId,
  view,
}: {
  orgSlug: string;
  funds: readonly FundChoice[];
  selectedFundId: string;
  view: PipelineView;
}): React.JSX.Element {
  return (
    <form
      method="get"
      action={`/app/${orgSlug}/pipeline`}
      className="flex flex-wrap items-end gap-2"
    >
      <input type="hidden" name="view" value={view} />
      <div className="min-w-[14rem] space-y-1.5">
        <Label htmlFor="pipeline-fund">Fund</Label>
        <Select id="pipeline-fund" name="fund" defaultValue={selectedFundId}>
          {funds.map((fund) => (
            <option key={fund.id} value={fund.id}>
              {fund.name} ({FUND_STATUS_LABELS[fund.status]})
            </option>
          ))}
        </Select>
      </div>
      <Button type="submit" variant="outline" size="sm" className="h-9">
        Show fund
      </Button>
    </form>
  );
}

export function ViewToggle({
  orgSlug,
  fundId,
  view,
}: {
  orgSlug: string;
  fundId: string;
  view: PipelineView;
}): React.JSX.Element {
  const options: readonly { view: PipelineView; label: string }[] = [
    { view: "board", label: "Board" },
    { view: "table", label: "Table" },
  ];
  return (
    <nav aria-label="Pipeline view" className="flex gap-1">
      {options.map((option) => {
        const isCurrent = option.view === view;
        return (
          <Link
            key={option.view}
            href={pipelineHref(orgSlug, { fundId, view: option.view })}
            aria-current={isCurrent ? "page" : undefined}
            className={buttonVariants({
              variant: isCurrent ? "default" : "outline",
              size: "sm",
            })}
          >
            {option.label}
          </Link>
        );
      })}
    </nav>
  );
}
