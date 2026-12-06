import * as React from "react";
import Link from "next/link";
import { ArrowRight, Landmark, Sparkles } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/components/ui/utils";
import { getCurrentAuthUser } from "@/lib/services/auth";

export async function InstitutionalHeader(): Promise<React.JSX.Element> {
  const currentUser = await getCurrentAuthUser();

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="group inline-flex items-center gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <span
              aria-hidden="true"
              className="flex h-9 w-9 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm transition-colors group-hover:bg-primary/90"
            >
              <Landmark className="h-4 w-4" />
            </span>
            <span className="flex flex-col">
              <span className="text-sm font-semibold tracking-tight text-foreground">
                Closebook
              </span>
              <span className="text-[11px] font-medium text-muted-foreground">
                Capital Formation &amp; IR
              </span>
            </span>
          </Link>

          <nav
            aria-label="Closebook platform sections"
            className="hidden items-center gap-5 border-l border-border pl-6 md:flex"
          >
            <Link
              href="/#architecture-posture"
              className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Security &amp; Guardrails
            </Link>
            <Link
              href="/#fund-preview"
              className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              LP Pipeline Preview
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {currentUser ? (
            <>
              {currentUser.isSandboxDemo ? (
                <Badge variant="secondary" className="hidden sm:inline-flex">
                  Sandbox Session
                </Badge>
              ) : (
                <span className="hidden max-w-[180px] truncate font-mono text-xs text-muted-foreground sm:inline-block">
                  {currentUser.email}
                </span>
              )}
              <Link
                href="/app"
                className={buttonVariants({ variant: "default", size: "sm" })}
              >
                <span>Open Workspace</span>
                <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
              </Link>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                  "hidden sm:inline-flex",
                )}
              >
                <Sparkles
                  aria-hidden="true"
                  className="h-3.5 w-3.5 text-primary"
                />
                <span>Explore Demo</span>
              </Link>
              <Link
                href="/login"
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
                Sign In
              </Link>
              <Link
                href="/signup"
                className={buttonVariants({ variant: "default", size: "sm" })}
              >
                Get Started
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
