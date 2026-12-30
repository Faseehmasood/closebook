"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Landmark, Lock } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/components/ui/utils";
import {
  getWorkspaceNavSections,
  type WorkspaceNavItem,
} from "@/components/workspace/nav-items";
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
  /** `null` = unknown; no number is shown for `null` or zero. */
  pendingReviewCount?: number | null;
}

function isActive(pathname: string | null, item: WorkspaceNavItem): boolean {
  if (pathname === item.activeRoot) return true;
  return !item.exact && (pathname?.startsWith(`${item.activeRoot}/`) ?? false);
}

function NavCount({
  item,
  pendingInvitationsCount,
  pendingReviewCount,
}: {
  item: WorkspaceNavItem;
  pendingInvitationsCount: number;
  pendingReviewCount: number | null | undefined;
}): React.JSX.Element | null {
  const count =
    item.count === "review"
      ? pendingReviewCount
      : item.count === "invitations"
        ? pendingInvitationsCount
        : null;
  if (!count) return null;
  const [one, many] =
    item.count === "review"
      ? ["pending suggestion", "pending suggestions"]
      : ["pending invitation", "pending invitations"];
  return (
    <>
      <span aria-hidden="true" className="rounded bg-warning-tint px-1.5 text-xs tabular-nums text-warning">
        {count}
      </span>
      <span className="sr-only">
        , {count} {count === 1 ? one : many}
      </span>
    </>
  );
}

function NavEntry({
  item,
  pathname,
  variant,
  pendingInvitationsCount,
  pendingReviewCount,
}: {
  item: WorkspaceNavItem;
  pathname: string | null;
  variant: "sidebar" | "mobile";
  pendingInvitationsCount: number;
  pendingReviewCount: number | null | undefined;
}): React.JSX.Element {
  const Icon = item.icon;
  const active = isActive(pathname, item);
  const base = cn(
    "flex items-center gap-2 rounded-md px-2.5 py-1.5 font-medium",
    variant === "mobile" && "shrink-0 whitespace-nowrap text-xs",
  );

  if (item.restricted) {
    return (
      <span aria-disabled="true" className={cn(base, "cursor-default text-muted-foreground")}>
        <Lock aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span>{item.label} (restricted)</span>
      </span>
    );
  }

  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        base,
        "transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-secondary",
      )}
    >
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span className={variant === "sidebar" ? "flex-1" : undefined}>{item.label}</span>
      <NavCount
        item={item}
        pendingInvitationsCount={pendingInvitationsCount}
        pendingReviewCount={pendingReviewCount}
      />
    </Link>
  );
}

export function WorkspaceSidebar({
  orgSlug,
  orgName,
  baseCurrency,
  isSandbox,
  role,
  pendingInvitationsCount,
  canViewCrm,
  pendingReviewCount,
}: WorkspaceSidebarProps): React.JSX.Element {
  const pathname = usePathname();
  const sections = getWorkspaceNavSections({ orgSlug, role, canViewCrm });

  return (
    <aside
      aria-label="Workspace navigation"
      className="hidden w-56 shrink-0 border-r border-border bg-card lg:flex lg:flex-col"
    >
      {/* Brand Bar */}
      <div className="flex h-12 items-center border-b border-border px-4">
        <Link
          href="/"
          className="group inline-flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground"
          >
            <Landmark className="h-4 w-4" />
          </span>
          <span className="text-sm font-semibold tracking-tight text-foreground">Closebook</span>
        </Link>
      </div>

      {/* Workspace summary */}
      <div className="space-y-1.5 border-b border-border bg-secondary/30 px-4 py-3">
        <p className="truncate text-xs font-semibold text-foreground">{orgName}</p>
        <p className="truncate font-mono text-xs text-muted-foreground">/app/{orgSlug}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <RoleBadge role={role} />
          <Badge variant="outline" className="font-mono text-xs">
            {baseCurrency}
          </Badge>
          {isSandbox ? (
            <Badge variant="pending" className="text-xs">
              Sandbox
            </Badge>
          ) : null}
        </div>
      </div>

      <nav
        aria-label={role === "external_lp" ? "LP portal" : "Active workspace modules"}
        className="flex-1 space-y-4 p-3"
      >
        {sections.map((section) => (
          <div key={section.title ?? "main"} className="space-y-0.5">
            {section.title ? (
              <p className="px-2.5 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {section.title}
              </p>
            ) : null}
            {section.items.map((item) => (
              <NavEntry
                key={item.href}
                item={item}
                pathname={pathname}
                variant="sidebar"
                pendingInvitationsCount={pendingInvitationsCount}
                pendingReviewCount={pendingReviewCount}
              />
            ))}
          </div>
        ))}
      </nav>
    </aside>
  );
}

export interface WorkspaceMobileNavProps {
  orgSlug: string;
  pendingInvitationsCount: number;
  canViewCrm: boolean;
  role: OrgMemberRole;
  pendingReviewCount?: number | null;
}

export function WorkspaceMobileNav({
  orgSlug,
  pendingInvitationsCount,
  canViewCrm,
  role,
  pendingReviewCount,
}: WorkspaceMobileNavProps): React.JSX.Element {
  const pathname = usePathname();
  const sections = getWorkspaceNavSections({ orgSlug, role, canViewCrm });

  return (
    <nav
      aria-label={
        role === "external_lp" ? "Mobile LP portal navigation" : "Mobile workspace navigation"
      }
      // `relative` keeps the absolutely positioned sr-only text inside this scroll box.
      className="relative flex min-w-0 items-center gap-1 overflow-x-auto border-b border-border bg-card px-4 py-2 lg:hidden"
    >
      {sections.map((section) => (
        <React.Fragment key={section.title ?? "main"}>
          {section.title ? (
            <span className="shrink-0 border-l border-border pl-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {section.title}
            </span>
          ) : null}
          {section.items.map((item) => (
            <NavEntry
              key={item.href}
              item={item}
              pathname={pathname}
              variant="mobile"
              pendingInvitationsCount={pendingInvitationsCount}
              pendingReviewCount={pendingReviewCount}
            />
          ))}
        </React.Fragment>
      ))}
    </nav>
  );
}
