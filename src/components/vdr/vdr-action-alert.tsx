import * as React from "react";

import { vdrActionMessage } from "@/components/vdr/vdr-copy";
import { VdrNotice } from "@/components/vdr/vdr-notice";

/** Failed VDR action: readable copy for the error code, else the server's fixed message. */
export function VdrActionAlert({
  failure,
}: {
  failure: { code?: string; message: string } | null;
}): React.JSX.Element | null {
  if (!failure) return null;
  return (
    <VdrNotice tone="error" title="Nothing was changed">
      {vdrActionMessage(failure.code, failure.message)}
    </VdrNotice>
  );
}
