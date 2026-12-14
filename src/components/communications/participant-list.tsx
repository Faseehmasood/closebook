import * as React from "react";
import Link from "next/link";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import type {
  CommunicationParticipantDTO,
  ParticipantKind,
  ParticipantRole,
} from "@/lib/schemas/communications";

const ROLE_LABELS: Record<ParticipantRole, string> = {
  from: "From",
  to: "To",
  cc: "Cc",
  organizer: "Organizer",
  attendee: "Attendee",
};

const KIND_BADGES: Record<ParticipantKind, { label: string; variant: BadgeProps["variant"] }> = {
  lp_contact: { label: "LP contact", variant: "verified" },
  ambiguous: { label: "Ambiguous match", variant: "pending" },
  internal: { label: "Internal", variant: "secondary" },
  unknown: { label: "Unknown", variant: "outline" },
};

export function ParticipantList({
  orgSlug,
  participants,
}: {
  orgSlug: string;
  participants: readonly CommunicationParticipantDTO[];
}): React.JSX.Element {
  return (
    <ul
      aria-label="Participants"
      className="divide-y divide-border rounded-lg border border-border bg-card shadow-sm"
    >
      {participants.map((participant) => {
        const badge = KIND_BADGES[participant.kind];
        return (
          <li
            key={participant.id}
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="break-words text-sm font-medium">
                <span className="text-xs text-muted-foreground">
                  {ROLE_LABELS[participant.role]}:{" "}
                </span>
                {participant.displayName || participant.email}
              </p>
              {participant.displayName ? (
                <p className="break-all font-mono text-[11px] text-muted-foreground">
                  {participant.email}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={badge.variant}>{badge.label}</Badge>
              {participant.lpInstitutionId ? (
                <Link
                  href={`/app/${orgSlug}/lps/${participant.lpInstitutionId}`}
                  className="text-xs text-primary underline underline-offset-4"
                >
                  {participant.lpInstitutionName ?? "View LP institution"}
                </Link>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
