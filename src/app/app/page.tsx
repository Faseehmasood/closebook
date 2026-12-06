import * as React from "react";
import { redirect } from "next/navigation";

import { getCurrentAuthUser } from "@/lib/services/auth";
import { listUserMemberships } from "@/lib/services/organizations";

const CANONICAL_SANDBOX_SLUG = "redwood-crest-capital";

export default async function WorkspaceEntryPage(): Promise<React.JSX.Element> {
  const user = await getCurrentAuthUser();
  if (!user) {
    redirect("/login");
  }

  const memberships = await listUserMemberships();
  if (memberships.length === 0) {
    redirect("/app/onboarding");
  }

  if (user.isSandboxDemo) {
    const sandboxPreferred = memberships.find(
      (membership) => membership.organizationSlug === CANONICAL_SANDBOX_SLUG,
    );
    if (sandboxPreferred) {
      redirect(`/app/${sandboxPreferred.organizationSlug}`);
    }
  }

  const primaryMembership = memberships[0];
  if (!primaryMembership) {
    redirect("/app/onboarding");
  }

  redirect(`/app/${primaryMembership.organizationSlug}`);
}
