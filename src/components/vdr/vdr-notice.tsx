import * as React from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react";

import { cn } from "@/components/ui/utils";
import type { VdrNoticeTone } from "@/components/vdr/vdr-feedback";

const TONE_CLASSES: Record<VdrNoticeTone, string> = {
  success: "border-emerald-200 bg-emerald-50/80 text-emerald-950",
  warning: "border-amber-300 bg-amber-50/90 text-amber-950",
  error: "border-destructive/40 bg-destructive/5 text-destructive",
  info: "border-border bg-secondary/50 text-foreground",
};

const TONE_ICONS: Record<VdrNoticeTone, typeof Info> = {
  success: CheckCircle2,
  warning: AlertTriangle,
  error: AlertCircle,
  info: Info,
};

/** Shared server/client notice. Errors are alerts; everything else is a polite status. */
export function VdrNotice({
  tone,
  title,
  children,
  className,
}: {
  tone: VdrNoticeTone;
  title?: string;
  children: React.ReactNode;
  className?: string;
}): React.JSX.Element {
  const Icon = TONE_ICONS[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      data-tone={tone}
      className={cn(
        "flex items-start gap-2 rounded-md border px-3.5 py-2.5 text-xs leading-relaxed",
        TONE_CLASSES[tone],
        className,
      )}
    >
      <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 space-y-0.5">
        {title ? <p className="font-semibold">{title}</p> : null}
        <div>{children}</div>
      </div>
    </div>
  );
}
