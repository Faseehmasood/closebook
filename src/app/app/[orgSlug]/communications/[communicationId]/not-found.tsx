import * as React from "react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function CommunicationNotFound(): React.JSX.Element {
  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader className="space-y-3">
        <CardTitle as="h2" className="text-xl">
          Communication Not Found
        </CardTitle>
        <CardDescription>
          This item does not exist, was deleted, or is not accessible from your role.
        </CardDescription>
      </CardHeader>
      <CardFooter>
        {/* not-found receives no params; "/app" resolves to the active workspace. */}
        <Link href="/app" className={buttonVariants({ variant: "outline" })}>
          Back to workspace
        </Link>
      </CardFooter>
    </Card>
  );
}
