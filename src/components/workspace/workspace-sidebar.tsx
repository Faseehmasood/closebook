"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bot,
  Briefcase,
  CalendarRange,
  FolderLock,
  Kanban,
  Landmark,
  LayoutDashboard,
  Lock,
  Mail,
  RefreshCw,
  Shield,
  Users,
} from "lucide-react";

import { unmatchedHref } from "@/components/communications/communication-href";
import { canManageSync, syncSettingsHref } from "@/components/sync/sync-view";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/components/ui/utils";
import { RoleBadge } from "@/components/workspace/role-badge";
import type { SupportedCurrency } from "@/lib/schemas/common";
import type { OrgMemberRole } from "@/lib/schemas/organizations";

export interface WorkspaceSidebarProps {
  orgSlug: string;
  orgName: string;
  baseCurrency: SupportedCurrency;
  isSandbox: boolean;
  role: OrgMemberRole;
  pendingInvitationsCount: number;
  canViewCrm: boolean;
}

interface UpcomingNavItem {
  label: string;
  cycle: string;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
}

const UPCOMING_NAV_ITEMS: readonly UpcomingNavItem[] = [
  { label: "AI Intelligence", cycle: "Cycle 7", icon: Bot },
  { label: "Roadshows", cycle: "Cycle 8", icon: CalendarRange },
];

function crmNavItems(
  orgSlug: string,
): ReadonlyArray<{ label: string; href: string; icon: typeof Briefcase }> {
  return [
    { label: "Funds", href: `/app/${orgSlug}/funds`, icon: Briefcase },
    { label: "LP Directory", href: `/app/${orgSlug}/lps`, icon: Users },
    { label: "Capital Pipeline", href: `/app/${orgSlug}/pipeline`, icon: Kanban },
    { label: "Data Room", href: `/app/${orgSlug}/vdr`, icon: FolderLock },
  ];
}

/** Owner / Admin only; every other role gets no links at all. */
function syncNavItems(
  orgSlug: string,
  role: OrgMemberRole,
): ReadonlyArray<{ label: string; href: string; activeRoot: string; icon: typeof Mail }> {
  if (!canManageSync(role)) return [];
  return [
    {
      label: "Communications",
      href: unmatchedHref(orgSlug),
      activeRoot: `/app/${orgSlug}/communications`,
      icon: Mail,
    },
    {
      label: "Email & meeting sync",
      href: syncSettingsHref(orgSlug),
      activeRoot: syncSettingsHref(orgSlug),
      icon: RefreshCw,
    },
  ];
}

/** External LP accounts see only their document portal (internal routes redirect there). */
export function lpPortalNavItem(orgSlug: string): { label: string; href: string } {
  return { label: "Shared Documents", href: `/app/${orgSlug}/vdr` };
}

function isPathWithin(pathname: string | null, href: string): boolean {
  return pathname === href || (pathname?.startsWith(`${href}/`) ?? false);
}

export function WorkspaceSidebar({
  orgSlug,
  orgName,
  baseCurrency,
  isSandbox,
  role,
  pendingInvitationsCount,
  canViewCrm,
}: WorkspaceSidebarProps): React.JSX.Element {
  const pathname = usePathname();
  const overviewHref = `/app/${orgSlug}`;
  const membersHref = `/app/${orgSlug}/settings/members`;

  const isOverviewActive = pathname === overviewHref;
  const isMembersActive =
    pathname === membersHref ||
    (typeof pathname === "string" && pathname.startsWith(`${membersHref}/`));

  return (
    <aside
      aria-label="Workspace navigation"
      className="hidden w-64 shrink-0 border-r border-border bg-card lg:flex lg:flex-col"
    >
      {/* Brand Bar */}
      <div className="flex h-16 items-center justify-between border-b border-border px-5">
        <Link
          href="/"
          className="group inline-flex items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm"
          >
            <Landmark className="h-4 w-4" />
          </span>
          <span className="flex flex-col">
            <span className="text-sm font-semibold tracking-tight text-foreground">
              Closebook
            </span>
            <span className="text-[11px] font-medium text-muted-foreground">
              Institutional Workspace
            </span>
          </span>
        </Link>
      </div>

      {/* Tenant Posture Summary */}
      <div className="space-y-2 border-b border-border bg-secondary/30 px-5 py-4">
        <p className="truncate text-xs font-semibold text-foreground">
          {orgName}
        </p>
        <p className="truncate font-mono text-[11px] text-muted-foreground">
          /app/{orgSlug}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <RoleBadge role={role} />
          <Badge variant="outline" className="font-mono text-[11px]">
            {baseCurrency}
          </Badge>
          {isSandbox ? (
            <Badge variant="pending" className="text-[11px]">
              Sandbox
            </Badge>
          ) : null}
        </div>
      </div>

      {role === "external_lp" ? (
        <nav aria-label="LP portal" className="flex-1 space-y-1 p-4">
          <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            LP Portal
          </p>
          <Link
            href={lpPortalNavItem(orgSlug).href}
            aria-current={isPathWithin(pathname, lpPortalNavItem(orgSlug).href) ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isPathWithin(pathname, lpPortalNavItem(orgSlug).href)
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-foreground hover:bg-secondary",
            )}
          >
            <FolderLock aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>{lpPortalNavItem(orgSlug).label}</span>
          </Link>
        </nav>
      ) : (
      <nav aria-label="Active workspace modules" className="flex-1 space-y-6 p-4">
        <div className="space-y-1">
          <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Governance &amp; Access
          </p>
          <Link
            href={overviewHref}
            aria-current={isOverviewActive ? "page" : undefined}
            className={cn(
              "flex items-center justify-between rounded-md px-2.5 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isOverviewActive
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-foreground hover:bg-secondary",
            )}
          >
            <span className="inline-flex items-center gap-2.5">
              <LayoutDashboard aria-hidden="true" className="h-4 w-4 shrink-0" />
              <span>Workspace Overview</span>
            </span>
            {pendingInvitationsCount > 0 ? (
              <Badge
                variant={isOverviewActive ? "secondary" : "pending"}
                className="px-1.5 py-0 text-[11px] tabular-nums"
              >
                {pendingInvitationsCount}
              </Badge>
            ) : null}
          </Link>

          <Link
            href={membersHref}
            aria-current={isMembersActive ? "page" : undefined}
            className={cn(
              "flex items-center justify-between rounded-md px-2.5 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isMembersActive
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-foreground hover:bg-secondary",
            )}
          >
            <span className="inline-flex items-center gap-2.5">
              <Shield aria-hidden="true" className="h-4 w-4 shrink-0" />
              <span>Members &amp; RBAC</span>
            </span>
          </Link>
        </div>

        {/* Funds & LP CRM */}
        <div className="space-y-1">
          <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Funds &amp; LP CRM
          </p>
          {crmNavItems(orgSlug).map((item) => {
            const Icon = item.icon;
            const isActive = isPathWithin(pathname, item.href);
            return canViewCrm ? (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isActive
                    ? "bg-primary text-primary-foreground shadow-sm"
                    : "text-foreground hover:bg-secondary",
                )}
              >
                <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            ) : (
              <span
                key={item.href}
                aria-disabled="true"
                className="flex cursor-default items-center justify-between rounded-md px-2.5 py-2 text-sm text-muted-foreground"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                <span className="inline-flex items-center gap-1 text-[11px]">
                  <Lock aria-hidden="true" className="h-3 w-3" />
                  Restricted
                </span>
              </span>
            );
          })}
        </div>

        {canManageSync(role) ? (
          <div className="space-y-1">
            <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Email &amp; Meetings
            </p>
            {syncNavItems(orgSlug, role).map((item) => {
              const Icon = item.icon;
              const isActive = isPathWithin(pathname, item.activeRoot);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isActive
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-foreground hover:bg-secondary",
                  )}
                >
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        ) : null}

        {/* Upcoming Domain Modules */}
        <div className="space-y-1">
          <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Capital Formation Roadmap
          </p>
          <ul className="space-y-0.5">
            {UPCOMING_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.label}>
                  <span
                    aria-disabled="true"
                    className="flex cursor-default items-center justify-between rounded-md px-2.5 py-2 text-xs text-muted-foreground/80"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Icon aria-hidden={true} className="h-3.5 w-3.5 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    <span className="rounded border border-border bg-secondary/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {item.cycle}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </nav>
      )}

      {/* Sidebar Footer */}
      <div className="border-t border-border px-5 py-3.5 text-[11px] text-muted-foreground">
        PostgreSQL RLS Isolation Active
      </div>
    </aside>
  );
}

export interface WorkspaceMobileNavProps {
  orgSlug: string;
  pendingInvitationsCount: number;
  canViewCrm: boolean;
  role: OrgMemberRole;
}

export function WorkspaceMobileNav({
  orgSlug,
  pendingInvitationsCount,
  canViewCrm,
  role,
}: WorkspaceMobileNavProps): React.JSX.Element {
  const pathname = usePathname();
  const overviewHref = `/app/${orgSlug}`;
  const membersHref = `/app/${orgSlug}/settings/members`;

  const isOverviewActive = pathname === overviewHref;
  const isMembersActive =
    pathname === membersHref ||
    (typeof pathname === "string" && pathname.startsWith(`${membersHref}/`));

  if (role === "external_lp") {
    const portal = lpPortalNavItem(orgSlug);
    const isActive = isPathWithin(pathname, portal.href);
    return (
      <nav
        aria-label="Mobile LP portal navigation"
        className="flex items-center gap-2 overflow-x-auto border-b border-border bg-card px-4 py-2 lg:hidden"
      >
        <Link
          href={portal.href}
          aria-current={isActive ? "page" : undefined}
          className={cn(
            "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
            isActive ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-secondary",
          )}
        >
          <FolderLock aria-hidden="true" className="h-3.5 w-3.5" />
          <span>{portal.label}</span>
        </Link>
      </nav>
    );
  }

  return (
    <nav
      aria-label="Mobile workspace navigation"
      className="flex items-center gap-2 overflow-x-auto border-b border-border bg-card px-4 py-2 lg:hidden"
    >
      <Link
        href={overviewHref}
        aria-current={isOverviewActive ? "page" : undefined}
        className={cn(
          "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
          isOverviewActive
            ? "bg-primary text-primary-foreground"
            : "text-foreground hover:bg-secondary",
        )}
      >
        <LayoutDashboard aria-hidden="true" className="h-3.5 w-3.5" />
        <span>Overview</span>
        {pendingInvitationsCount > 0 ? (
          <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-950 tabular-nums">
            {pendingInvitationsCount}
          </span>
        ) : null}
      </Link>

      <Link
        href={membersHref}
        aria-current={isMembersActive ? "page" : undefined}
        className={cn(
          "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
          isMembersActive
            ? "bg-primary text-primary-foreground"
            : "text-foreground hover:bg-secondary",
        )}
      >
        <Shield aria-hidden="true" className="h-3.5 w-3.5" />
        <span>Members &amp; RBAC</span>
      </Link>

      {crmNavItems(orgSlug).map((item) => {
        const Icon = item.icon;
        const isActive = isPathWithin(pathname, item.href);
        return canViewCrm ? (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              isActive
                ? "bg-primary text-primary-foreground"
                : "text-foreground hover:bg-secondary",
            )}
          >
            <Icon aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{item.label}</span>
          </Link>
        ) : (
          <span
            key={item.href}
            aria-disabled="true"
            className="inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-xs text-muted-foreground"
          >
            <Lock aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{item.label} (restricted)</span>
          </span>
        );
      })}

      {syncNavItems(orgSlug, role).map((item) => {
        const Icon = item.icon;
        const isActive = isPathWithin(pathname, item.activeRoot);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              isActive
                ? "bg-primary text-primary-foreground"
                : "text-foreground hover:bg-secondary",
            )}
          >
            <Icon aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
