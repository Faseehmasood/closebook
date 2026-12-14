import * as React from "react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { firstParam } from "@/components/communications/communication-href";
import { OwnerAdminRestricted } from "@/components/communications/restricted";
import { DataWarning, EmptyState, SandboxReadOnlyBanner } from "@/components/crm/notices";
import { ConnectionsTable } from "@/components/sync/connections-table";
import { DeliveriesTable } from "@/components/sync/deliveries-table";
import { CreateConnectionButton, SyncActionsHost } from "@/components/sync/sync-actions-host";
import { canManageSync } from "@/components/sync/sync-view";
import { externalLpRedirectTarget } from "@/components/vdr/lp-portal-redirect";
import { SYNC_INGEST_PATH, SYNC_MAX_ACTIVE_CONNECTIONS } from "@/lib/schemas/communications";
import type { RawSearchParams } from "@/lib/schemas/crm";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import { getWorkspaceContextBySlug } from "@/lib/services/organizations";
import {
  listRecentWebhookEvents,
  listSyncConnections,
  WEBHOOK_EVENTS_DEFAULT_LIMIT,
} from "@/lib/services/sync-connections";

export const metadata: Metadata = {
  title: "Email & meeting sync",
  description: "Sync connections, signing keys and recent deliveries.",
};

function ingestUrl(): string | null {
  const status = getPublicEnvStatus();
  return status.configured
    ? `${status.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, "")}${SYNC_INGEST_PATH}`
    : null;
}

/** Read failures are caught here so the page (and an open secret dialog) stays mounted. */
async function orNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch {
    return null;
  }
}

export default async function SyncSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string }>;
  searchParams?: Promise<RawSearchParams>;
}): Promise<React.JSX.Element> {
  const [{ orgSlug }, rawSearchParams] = await Promise.all([params, searchParams]);
  const context = await getWorkspaceContextBySlug(orgSlug);
  if (!context) {
    notFound();
  }
  const { organization, currentMembership } = context;
  const lpPortalTarget = externalLpRedirectTarget(currentMembership.role, organization.slug);
  if (lpPortalTarget) {
    redirect(lpPortalTarget);
  }
  if (!canManageSync(currentMembership.role)) {
    return (
      <OwnerAdminRestricted
        orgSlug={organization.slug}
        description="Email and meeting sync connections are managed by a GP Owner or GP Admin."
      />
    );
  }

  const connectionList = await orNull(listSyncConnections(organization.id));
  const connections = connectionList?.connections ?? null;
  const droppedConnections = connectionList?.droppedRowCount ?? 0;
  const requested = firstParam(rawSearchParams?.["connection"]);
  const selected =
    connections?.find((connection) => connection.id === requested) ??
    connections?.find((connection) => connection.status === "active") ??
    connections?.[0] ??
    null;
  const eventList = selected
    ? await orNull(listRecentWebhookEvents(organization.id, selected.id))
    : null;

  const url = ingestUrl();
  const writesDisabled = organization.isSandbox;
  const activeCount = connections?.filter((c) => c.status === "active").length ?? 0;

  return (
    <SyncActionsHost organizationId={organization.id} ingestUrl={url}>
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Email &amp; meeting sync
        </h1>
        <p className="text-sm text-muted-foreground">
          Signed connections that deliver emails and meetings into {organization.name}. Newly
          synced items appear when you reload a page.
        </p>
      </header>

      {organization.isSandbox ? <SandboxReadOnlyBanner /> : null}

      <dl className="space-y-1 rounded-lg border border-border bg-card p-4 text-sm shadow-sm">
        <dt className="text-xs text-muted-foreground">Ingest URL</dt>
        <dd className="break-all font-mono text-xs">{url ?? "Unavailable"}</dd>
      </dl>

      <section aria-labelledby="sync-connections-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="sync-connections-heading" className="text-base font-semibold text-foreground">
            Connections
            {connections ? (
              <span className="ml-2 text-xs font-normal tabular-nums text-muted-foreground">
                {droppedConnections > 0 ? "At least " : ""}
                {activeCount} of {SYNC_MAX_ACTIVE_CONNECTIONS} active
              </span>
            ) : null}
          </h2>
          {connections === null || connections.length > 0 || droppedConnections > 0 ? (
            <CreateConnectionButton disabled={writesDisabled} />
          ) : null}
        </div>

        {droppedConnections > 0 ? (
          <DataWarning>
            {droppedConnections} connection record(s) failed validation, so some connections are
            not shown and the active count is partial.
          </DataWarning>
        ) : null}

        {connections === null ? (
          <DataWarning>
            The connection list could not be loaded. This does not mean there are none. Reload
            the page to try again.
          </DataWarning>
        ) : connections.length === 0 && droppedConnections > 0 ? null : connections.length === 0 ? (
          <EmptyState
            title="No sync connections yet"
            description="Create a connection to get a signing secret for your email and calendar sender."
          >
            <CreateConnectionButton
              label="Create your first connection"
              disabled={writesDisabled}
            />
          </EmptyState>
        ) : (
          <ConnectionsTable
            orgSlug={organization.slug}
            connections={connections}
            selectedId={selected?.id ?? null}
            writesDisabled={writesDisabled}
          />
        )}
      </section>

      {selected ? (
        <section aria-labelledby="sync-deliveries-heading" className="space-y-3">
          <div className="space-y-1">
            <h2 id="sync-deliveries-heading" className="text-base font-semibold text-foreground">
              Recent deliveries: {selected.label}
            </h2>
            <p className="text-xs text-muted-foreground tabular-nums">
              Newest {WEBHOOK_EVENTS_DEFAULT_LIMIT} signature-verified deliveries. Rejected
              requests are not listed.
            </p>
          </div>
          {eventList === null ? (
            <DataWarning>Recent deliveries could not be loaded. Reload to try again.</DataWarning>
          ) : (
            <>
              {eventList.droppedRowCount > 0 ? (
                <DataWarning>
                  {eventList.droppedRowCount} delivery record(s) failed validation and are not
                  shown.
                </DataWarning>
              ) : null}
              {eventList.events.length > 0 ? (
                <DeliveriesTable events={eventList.events} />
              ) : eventList.droppedRowCount === 0 ? (
                <EmptyState
                  title="No deliveries yet"
                  description="Deliveries appear here after your sender posts a signed event. Reload the page to check."
                />
              ) : null}
            </>
          )}
        </section>
      ) : null}
    </SyncActionsHost>
  );
}
