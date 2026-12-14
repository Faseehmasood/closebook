import * as React from "react";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function OwnerAdminRestricted({
  orgSlug,
  description,
}: {
  orgSlug: string;
  description: string;
}): React.JSX.Element {
  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader className="space-y-3">
        <ShieldAlert aria-hidden="true" className="h-6 w-6 text-primary" />
        <CardTitle as="h2" className="text-xl">
          Access Restricted
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <Link href={`/app/${orgSlug}`} className={buttonVariants({ variant: "outline" })}>
          Back to Overview
        </Link>
      </CardContent>
    </Card>
  );
}
