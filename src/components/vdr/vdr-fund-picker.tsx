import * as React from "react";

import { FUND_STATUS_LABELS } from "@/components/crm/labels";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { FundStatus } from "@/lib/schemas/crm";
import { uuidSchema } from "@/lib/schemas/common";
import type { RawSearchParams } from "@/lib/schemas/crm";

export interface VdrFundChoice {
  id: string;
  name: string;
  status: FundStatus;
}

/**
 * `?fund=<uuid>`: a visible fund, else the first raising, else planning, else any fund.
 * Unknown or foreign ids fall back to the default; never throws.
 */
export function resolveVdrFund<T extends VdrFundChoice>(
  raw: RawSearchParams,
  funds: readonly T[],
): T | null {
  const value = raw["fund"];
  const requested = uuidSchema.safeParse(Array.isArray(value) ? value[0] : value);
  if (requested.success) {
    const match = funds.find((fund) => fund.id === requested.data);
    if (match) return match;
  }
  return (
    funds.find((fund) => fund.status === "raising") ??
    funds.find((fund) => fund.status === "planning") ??
    funds[0] ??
    null
  );
}

/** Plain GET form (works without JavaScript): reloads `/vdr?fund=...`. */
export function VdrFundPicker({
  orgSlug,
  funds,
  selectedFundId,
}: {
  orgSlug: string;
  funds: readonly VdrFundChoice[];
  selectedFundId: string;
}): React.JSX.Element {
  return (
    <form method="get" action={`/app/${orgSlug}/vdr`} className="flex flex-wrap items-end gap-2">
      <div className="min-w-[14rem] space-y-1.5">
        <Label htmlFor="vdr-fund">Fund</Label>
        <Select id="vdr-fund" name="fund" defaultValue={selectedFundId}>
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
