import * as React from "react";
import Link from "next/link";
import { ArrowLeft, FileSearch } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function RootNotFound(): React.JSX.Element {
  return (
    <div className="mx-auto flex max-w-2xl items-center px-4 py-16 sm:px-6 lg:px-8">
      <Card className="w-full">
        <CardHeader className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 items-center justify-center rounded-md border border-border bg-secondary text-primary"
            >
              <FileSearch className="h-5 w-5" />
            </span>
            <Badge variant="secondary" className="tabular-nums">
              404 · Not Found
            </Badge>
          </div>
          <CardTitle as="h1" className="text-xl">
            Requested Workspace Resource Not Found
          </CardTitle>
          <CardDescription>
            The route you requested does not exist in this Closebook workspace
            or requires an authenticated organization context introduced in
            Cycle 2.
          </CardDescription>
        </CardHeader>

        <CardFooter>
          <Link
            href="/"
            className={buttonVariants({ variant: "default" })}
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Return to Closebook Overview</span>
          </Link>
        </CardFooter>
      </Card>
    </div>
  );
}
