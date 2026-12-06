"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  MailCheck,
  UserPlus,
} from "lucide-react";

import { signUpAction } from "@/actions/auth";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
import { signUpSchema } from "@/lib/schemas/auth";

export interface SignupFormCardProps {
  nextPath: string;
  envConfigured: boolean;
}

export function SignupFormCard({
  nextPath,
  envConfigured,
}: SignupFormCardProps): React.JSX.Element {
  const router = useRouter();
  const idPrefix = React.useId();

  const [fullName, setFullName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<
    Record<string, string[]>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [confirmationSentTo, setConfirmationSentTo] = React.useState<
    string | null
  >(null);

  const [isPending, startTransition] = React.useTransition();

  const fullNameError = fieldErrors["fullName"]?.[0];
  const emailError = fieldErrors["email"]?.[0];
  const passwordError = fieldErrors["password"]?.[0];

  const loginHref =
    nextPath !== "/app"
      ? `/login?next=${encodeURIComponent(nextPath)}`
      : "/login";

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (isPending || !envConfigured) {
      return;
    }

    setFieldErrors({});
    setFormError(null);

    const parsed = signUpSchema.safeParse({
      fullName,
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

    startTransition(async () => {
      const result = await signUpAction({
        fullName: parsed.data.fullName,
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

      if (result.data.requiresEmailConfirmation) {
        setConfirmationSentTo(parsed.data.email);
        return;
      }

      router.push(result.data.redirectTo);
      router.refresh();
    });
  }

  if (confirmationSentTo) {
    return (
      <Card>
        <CardHeader className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 items-center justify-center rounded-md border border-emerald-200 bg-emerald-50 text-emerald-900"
            >
              <MailCheck className="h-5 w-5" />
            </span>
            <Badge variant="verified">Verification Dispatched</Badge>
          </div>
          <CardTitle as="h2" className="text-xl">
            Confirm Your Institutional Email
          </CardTitle>
          <CardDescription>
            We dispatched a single-use verification link to{" "}
            <span className="font-mono font-medium text-foreground">
              {confirmationSentTo}
            </span>
            . Confirming your email activates your session and routes you to
            workspace onboarding.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-2 rounded-md border border-border bg-secondary/50 px-3.5 py-2.5">
            <CheckCircle2
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-emerald-700"
            />
            <span>
              After confirming, you can provision a new GP organization or
              accept pending workspace invitations.
            </span>
          </div>
        </CardContent>
        <CardFooter className="border-t border-border bg-secondary/25 px-6 py-4">
          <Link
            href={loginHref}
            className={buttonVariants({ variant: "default" })}
          >
            <span>Proceed to Sign In</span>
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle as="h2" className="text-lg">
            Create Institutional Account
          </CardTitle>
          <UserPlus
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-muted-foreground"
          />
        </div>
        <CardDescription>
          Register your GP Partner, IR Associate, or LP account to provision an
          isolated fundraise workspace or accept an organization invitation.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {!envConfigured ? (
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
            in <code className="font-mono">.env.local</code> to enable account
            registration.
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

        <form noValidate onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-full-name`}>Full Name</Label>
            <Input
              id={`${idPrefix}-full-name`}
              name="fullName"
              type="text"
              autoComplete="name"
              placeholder="Claire Sterling"
              value={fullName}
              disabled={!envConfigured || isPending}
              aria-invalid={Boolean(fullNameError)}
              aria-describedby={
                fullNameError ? `${idPrefix}-full-name-error` : undefined
              }
              onChange={(event) => setFullName(event.target.value)}
            />
            {fullNameError ? (
              <p
                id={`${idPrefix}-full-name-error`}
                role="alert"
                className="text-xs font-medium text-destructive"
              >
                {fullNameError}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-email`}>
              Institutional Email Address
            </Label>
            <Input
              id={`${idPrefix}-email`}
              name="email"
              type="email"
              autoComplete="email"
              placeholder="csterling@alderbrook-example.com"
              value={email}
              disabled={!envConfigured || isPending}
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
              autoComplete="new-password"
              placeholder="8+ characters with letters and numbers"
              value={password}
              disabled={!envConfigured || isPending}
              aria-invalid={Boolean(passwordError)}
              aria-describedby={
                passwordError
                  ? `${idPrefix}-password-error`
                  : `${idPrefix}-password-hint`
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
            ) : (
              <p
                id={`${idPrefix}-password-hint`}
                className="text-xs text-muted-foreground"
              >
                Minimum 8 characters including at least one letter and one
                number.
              </p>
            )}
          </div>

          <Button
            type="submit"
            className="w-full"
            disabled={!envConfigured || isPending}
          >
            {isPending ? (
              <>
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                <span>Creating Institutional Account...</span>
              </>
            ) : (
              <>
                <span>Create Account &amp; Continue</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </>
            )}
          </Button>
        </form>
      </CardContent>

      <CardFooter className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-secondary/25 px-6 py-4 text-xs text-muted-foreground">
        <span>Already registered or reviewing the portfolio demo?</span>
        <Link
          href={loginHref}
          className="font-semibold text-primary underline-offset-4 hover:underline"
        >
          Sign In / 1-Click Sandbox →
        </Link>
      </CardFooter>
    </Card>
  );
}
