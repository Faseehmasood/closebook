"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

import {
  signInSandboxAction,
  signInWithPasswordAction,
} from "@/actions/auth";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signInSchema } from "@/lib/schemas/auth";

export interface LoginFormCardProps {
  nextPath: string;
  sandboxAvailable: boolean;
  envConfigured: boolean;
  callbackError?: boolean;
  envUnconfiguredRedirect?: boolean;
}

export function LoginFormCard({
  nextPath,
  sandboxAvailable,
  envConfigured,
  callbackError = false,
  envUnconfiguredRedirect = false,
}: LoginFormCardProps): React.JSX.Element {
  const router = useRouter();
  const idPrefix = React.useId();

  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<
    Record<string, string[]>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [sandboxError, setSandboxError] = React.useState<string | null>(null);

  const [isSignInPending, startSignInTransition] = React.useTransition();
  const [isSandboxPending, startSandboxTransition] = React.useTransition();

  const isBusy = isSignInPending || isSandboxPending;
  const emailError = fieldErrors["email"]?.[0];
  const passwordError = fieldErrors["password"]?.[0];

  const signupHref =
    nextPath !== "/app"
      ? `/signup?next=${encodeURIComponent(nextPath)}`
      : "/signup";

  function handleSandboxLaunch(): void {
    if (!sandboxAvailable || isBusy) {
      return;
    }

    setSandboxError(null);
    setFormError(null);

    startSandboxTransition(async () => {
      const result = await signInSandboxAction();
      if (!result.success) {
        setSandboxError(result.error);
        return;
      }

      router.push(result.data.redirectTo);
      router.refresh();
    });
  }

  function handleCredentialSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (isBusy) {
      return;
    }

    setFieldErrors({});
    setFormError(null);
    setSandboxError(null);

    const parsed = signInSchema.safeParse({
      email,
      password,
      next: nextPath,
    });

    if (!parsed.success) {
      const flattened = parsed.error.flatten().fieldErrors;
      const mappedErrors: Record<string, string[]> = {};
      for (const [key, messages] of Object.entries(flattened)) {
        if (Array.isArray(messages) && messages.length > 0) {
          mappedErrors[key] = messages;
        }
      }
      setFieldErrors(mappedErrors);
      return;
    }

    startSignInTransition(async () => {
      const result = await signInWithPasswordAction({
        email: parsed.data.email,
        password: parsed.data.password,
        next: parsed.data.next,
      });

      if (!result.success) {
        if (result.fieldErrors) {
          setFieldErrors(result.fieldErrors);
        }
        setFormError(result.error);
        return;
      }

      router.push(result.data.redirectTo);
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      {/* 1-Click Recruiter & Portfolio Reviewer Sandbox Card */}
      <Card className="border-primary/25 bg-card shadow-sm">
        <CardHeader className="space-y-3 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm"
              >
                <Sparkles className="h-4 w-4" />
              </span>
              <Badge variant="default">Instant Portfolio Review</Badge>
            </div>
            {sandboxAvailable ? (
              <Badge variant="verified">Read-Only Sandbox Ready</Badge>
            ) : (
              <Badge variant="pending">Setup Required</Badge>
            )}
          </div>

          <div className="space-y-1.5">
            <CardTitle as="h2" className="text-lg">
              Explore Sandbox Workspace (1-Click Demo)
            </CardTitle>
            <CardDescription>
              Portfolio reviewers enter{" "}
              <span className="font-medium text-foreground">
                Redwood Crest Capital
              </span>{" "}
              (<code className="font-mono text-xs text-foreground">Owner</code>)
              with instant Org Switcher access to{" "}
              <span className="font-medium text-foreground">
                Solstice Municipal Partners
              </span>{" "}
              (
              <code className="font-mono text-xs text-foreground">
                Deal Lead
              </code>
              ) to inspect live multi-tenant RBAC and PostgreSQL RLS.
            </CardDescription>
          </div>
        </CardHeader>

        <CardContent className="space-y-3 pt-0">
          <div className="grid grid-cols-1 gap-2 rounded-md border border-border bg-secondary/45 p-3 text-xs sm:grid-cols-2">
            <div className="flex items-start gap-2">
              <Building2
                aria-hidden="true"
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary"
              />
              <div>
                <p className="font-semibold text-foreground">
                  Redwood Crest Capital
                </p>
                <p className="text-muted-foreground">
                  GP Owner · USD · Read-Only Guarded
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <ShieldCheck
                aria-hidden="true"
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary"
              />
              <div>
                <p className="font-semibold text-foreground">
                  Solstice Municipal Partners
                </p>
                <p className="text-muted-foreground">
                  Deal Lead · USD · Least-Privilege View
                </p>
              </div>
            </div>
          </div>

          {sandboxError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs text-destructive"
            >
              <AlertCircle
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0"
              />
              <span>{sandboxError}</span>
            </div>
          ) : null}

          <Button
            type="button"
            size="lg"
            className="w-full"
            disabled={!sandboxAvailable || isBusy}
            onClick={handleSandboxLaunch}
          >
            {isSandboxPending ? (
              <>
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                <span>Launching Sandbox Workspace...</span>
              </>
            ) : (
              <>
                <Sparkles aria-hidden="true" className="h-4 w-4" />
                <span>Launch 1-Click Sandbox Demo</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </>
            )}
          </Button>

          {!sandboxAvailable ? (
            <p className="rounded-md border border-amber-300 bg-amber-50/90 px-3 py-2 font-mono text-xs text-amber-950">
              Set SANDBOX_DEMO_EMAIL &amp; SANDBOX_DEMO_PASSWORD in .env.local to
              enable 1-click demo
            </p>
          ) : null}
        </CardContent>
      </Card>

      {/* Institutional Email & Password Sign-In Card */}
      <Card>
        <CardHeader className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <CardTitle as="h2" className="text-lg">
              Sign In to Institutional Workspace
            </CardTitle>
            <Lock
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-muted-foreground"
            />
          </div>
          <CardDescription>
            Authenticate with your firm credentials to access tenant-isolated
            funds, LP pipelines, and governance controls.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {callbackError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-950"
            >
              <AlertCircle
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-800"
              />
              <span>
                Your verification or callback link expired or could not be
                validated. Please sign in with your email and password.
              </span>
            </div>
          ) : null}

          {envUnconfiguredRedirect || !envConfigured ? (
            <div
              role="status"
              className="rounded-md border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-950"
            >
              Configure{" "}
              <code className="font-mono font-semibold">
                NEXT_PUBLIC_SUPABASE_URL
              </code>{" "}
              and{" "}
              <code className="font-mono font-semibold">
                NEXT_PUBLIC_SUPABASE_ANON_KEY
              </code>{" "}
              in <code className="font-mono">.env.local</code> to enable
              live authentication.
            </div>
          ) : null}

          {formError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive"
            >
              <AlertCircle
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0"
              />
              <span>{formError}</span>
            </div>
          ) : null}

          <form
            noValidate
            onSubmit={handleCredentialSubmit}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-email`}>
                Institutional Email Address
              </Label>
              <Input
                id={`${idPrefix}-email`}
                name="email"
                type="email"
                autoComplete="email"
                placeholder="partner@redwoodcrest-example.com"
                value={email}
                disabled={!envConfigured || isBusy}
                aria-invalid={Boolean(emailError)}
                aria-describedby={
                  emailError ? `${idPrefix}-email-error` : undefined
                }
                onChange={(event) => setEmail(event.target.value)}
              />
              {emailError ? (
                <p
                  id={`${idPrefix}-email-error`}
                  role="alert"
                  className="text-xs font-medium text-destructive"
                >
                  {emailError}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-password`}>Password</Label>
              <Input
                id={`${idPrefix}-password`}
                name="password"
                type="password"
                autoComplete="current-password"
                placeholder="Minimum 8 characters"
                value={password}
                disabled={!envConfigured || isBusy}
                aria-invalid={Boolean(passwordError)}
                aria-describedby={
                  passwordError ? `${idPrefix}-password-error` : undefined
                }
                onChange={(event) => setPassword(event.target.value)}
              />
              {passwordError ? (
                <p
                  id={`${idPrefix}-password-error`}
                  role="alert"
                  className="text-xs font-medium text-destructive"
                >
                  {passwordError}
                </p>
              ) : null}
            </div>

            <Button
              type="submit"
              variant="outline"
              className="w-full"
              disabled={!envConfigured || isBusy}
            >
              {isSignInPending ? (
                <>
                  <Loader2
                    aria-hidden="true"
                    className="h-4 w-4 animate-spin"
                  />
                  <span>Verifying Credentials...</span>
                </>
              ) : (
                <span>Sign In with Credentials</span>
              )}
            </Button>
          </form>
        </CardContent>

        <CardFooter className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-secondary/25 px-6 py-4 text-xs text-muted-foreground">
          <span>Provisioning a new GP organization?</span>
          <Link
            href={signupHref}
            className="font-semibold text-primary underline-offset-4 hover:underline"
          >
            Create Institutional Account →
          </Link>
        </CardFooter>
      </Card>
    </div>
  );
}
