import * as React from "react";

import { splitByQuotes } from "@/components/review/review-view";

/** Untrusted external content: every segment is a React text node, never HTML. */
export function HighlightedBody({
  body,
  quotes,
}: {
  body: string;
  quotes: readonly (string | null)[];
}): React.JSX.Element {
  return (
    <>
      {/* Leading line breaks are dropped: the HTML parser eats one inside <pre>. */}
      {splitByQuotes(body.replace(/^[\r\n]+/, ""), quotes).map((segment, index) =>
        segment.marked ? (
          <mark key={index} className="rounded-sm bg-amber-200 text-foreground">
            {segment.text}
          </mark>
        ) : (
          <React.Fragment key={index}>{segment.text}</React.Fragment>
        ),
      )}
    </>
  );
}
