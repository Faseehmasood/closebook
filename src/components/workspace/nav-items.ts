import {
  Briefcase,
  FolderLock,
  History,
  Kanban,
  LayoutDashboard,
  ListChecks,
  type LucideIcon,
  Mail,
  RefreshCw,
  Users,
  UsersRound,
} from "lucide-react";

import { unmatchedHref } from "@/components/communications/communication-href";
import { reviewHref } from "@/components/review/review-view";
import { canManageSync, syncSettingsHref } from "@/components/sync/sync-view";
import { deriveReviewCapabilities } from "@/lib/schemas/ai-suggestions";
import type { OrgMemberRole } from "@/lib/schemas/organizations";

/** One list for the desktop sidebar, the mobile bar and Home, so they cannot drift apart. */
export interface WorkspaceNavItem {
  label: string;
  href: string;
  /** Highlighted for this path and everything below it (Home: this path only). */
  activeRoot: string;
  exact?: boolean;
  icon: LucideIcon;
  /** One line for the Home page. */
  description: string;
  /** Shown but not linked. */
  restricted?: boolean;
  count?: "invitations" | "review";
}

export interface WorkspaceNavSection {
  title: string | null;
  items: WorkspaceNavItem[];
}

/** External LP accounts see only their document portal (internal routes redirect there). */
export function lpPortalNavItem(orgSlug: string): WorkspaceNavItem {
  const href = `/app/${orgSlug}/vdr`;
  return {
    label: "Shared Documents",
    href,
    activeRoot: href,
    icon: FolderLock,
    description: "Documents shared with you.",
  };
}

export function getWorkspaceNavSections({
  orgSlug,
  role,
  canViewCrm,
}: {
  orgSlug: string;
  role: OrgMemberRole;
  canViewCrm: boolean;
}): WorkspaceNavSection[] {
  if (role === "external_lp") {
    return [{ title: "LP Portal", items: [lpPortalNavItem(orgSlug)] }];
  }

  const root = `/app/${orgSlug}`;
  const manager = canManageSync(role);
  const page = (
    label: string,
    href: string,
    icon: LucideIcon,
    description: string,
    extra: Partial<WorkspaceNavItem> = {},
  ): WorkspaceNavItem => ({ label, href, activeRoot: href, icon, description, ...extra });
  const crm = { restricted: !canViewCrm };

  const main: WorkspaceNavItem[] = [
    page("Home", root, LayoutDashboard, "Workspace start page.", {
      exact: true,
      count: "invitations",
    }),
  ];
  if (deriveReviewCapabilities({ role, isSandbox: false }).canView) {
    main.push(
      page("Review", reviewHref(orgSlug), ListChecks, "Check AI suggestions before anything changes.", {
        count: "review",
      }),
    );
  }
  main.push(
    page("Pipeline", `${root}/pipeline`, Kanban, "Deals by stage for each fund.", crm),
    page("LPs", `${root}/lps`, Users, "Investor institutions and their contacts.", crm),
    page("Funds", `${root}/funds`, Briefcase, "Fund targets, currency and status.", crm),
    page("Data room", `${root}/vdr`, FolderLock, "Fund documents and who can open them.", crm),
  );
  if (manager) {
    main.push(
      page("Unmatched messages", unmatchedHref(orgSlug), Mail, "Synced messages with no matching LP.", {
        activeRoot: `${root}/communications`,
      }),
    );
  }

  const settings: WorkspaceNavItem[] = [
    page("Members", `${root}/settings/members`, UsersRound, "People in this workspace and their roles."),
  ];
  if (manager) {
    settings.push(
      page("Email sync", syncSettingsHref(orgSlug), RefreshCw, "Connections that send in email and meetings."),
    );
  }
  settings.push(
    page("Activity log", `${root}/settings/activity`, History, "Record of changes made in this workspace."),
  );

  return [
    { title: null, items: main },
    { title: "Settings", items: settings },
  ];
}
