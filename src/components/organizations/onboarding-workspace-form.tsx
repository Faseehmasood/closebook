"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Loader2,
  Lock,
} from "lucide-react";

import { createOrganizationAction } from "@/actions/organizations";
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
import { Select } from "@/components/ui/select";
import {
  type SupportedCurrency,
  supportedCurrencySchema,
} from "@/lib/schemas/common";
import {
  createOrganizationSchema,
  deriveSlugFromName,
} from "@/lib/schemas/organizations";

export interface OnboardingWorkspaceFormProps {
  defaultDisplayName: string;
  isSandboxDemo: boolean;
  existingWorkspacesCount: number;
  fallbackWorkspaceSlug: string | null;
}

export function OnboardingWorkspaceForm({
  defaultDisplayName,
  isSandboxDemo,
  existingWorkspacesCount,
  fallbackWorkspaceSlug,
}: OnboardingWorkspaceFormProps): React.JSX.Element {
  const router = useRouter();
  const idPrefix = React.useId();

  const [name, setName] = React.useState("");
  const [slug, setSlug] = React.useState("");
  const [slugManuallyEdited, setSlugManuallyEdited] = React.useState(false);
  const [baseCurrency, setBaseCurrency] =
    React.useState<SupportedCurrency>("USD");
  const [displayName, setDisplayName] = React.useState(defaultDisplayName);

  const [fieldErrors, setFieldErrors] = React.useState<
    Record<string, string[]>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isPending, startTransition] = React.useTransition();

  const nameError = fieldErrors["name"]?.[0];
  const slugError = fieldErrors["slug"]?.[0];
  const baseCurrencyError = fieldErrors["baseCurrency"]?.[0];
  const displayNameError = fieldErrors["displayName"]?.[0];

  const isDisabled = isSandboxDemo || isPending;

  function handleNameChange(event: React.ChangeEvent<HTMLInputElement>): void {
    const nextName = event.target.value;
    setName(nextName);
    if (!slugManuallyEdited) {
      setSlug(deriveSlugFromName(nextName));
    }
  }

  function handleSlugChange(event: React.ChangeEvent<HTMLInputElement>): void {
    const nextSlug = event.target.value.toLowerCase();
    setSlug(nextSlug);
    setSlugManuallyEdited(nextSlug.trim().length > 0);
  }

  function handleCurrencyChange(
    event: React.ChangeEvent<HTMLSelectElement>,
  ): void {
    const parsed = supportedCurrencySchema.safeParse(event.target.value);
    if (parsed.success) {
      setBaseCurrency(parsed.data);
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (isDisabled) {
      return;
    }

    setFieldErrors({});
    setFormError(null);

    const parsed = createOrganizationSchema.safeParse({
      name,
      slug,
      baseCurrency,
      displayName,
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
      const result = await createOrganizationAction({
        name: parsed.data.name,
        slug: parsed.data.slug,
        baseCurrency: parsed.data.baseCurrency,
        displayName: parsed.data.displayName,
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
    <Card>
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary text-primary"
            >
              <Building2 className="h-4 w-4" />
            </span>
            <CardTitle as="h2" className="text-lg">
              Provision Institutional GP Workspace
            </CardTitle>
          </div>
          {isSandboxDemo ? (
            <Badge variant="pending">Sandbox Read-Only</Badge>
          ) : (
            <Badge variant="secondary">Atomic Owner RPC</Badge>
          )}
        </div>
        <CardDescription>
          Creates a dedicated tenant boundary, assigns your session as{" "}
          <code className="font-mono text-xs text-foreground">GP Owner</code>,
          and records the genesis entry in the immutable governance audit
          ledger.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {isSandboxDemo ? (
          <div
            role="status"
            className="space-y-3 rounded-md border border-amber-300 bg-amber-50/90 p-4 text-xs text-amber-950"
          >
            <div className="flex items-start gap-2.5">
              <Lock
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-800"
              />
              <div className="space-y-1">
                <p className="font-semibold">
                  Shared Reviewer Sandbox Session — Provisioning Disabled
                </p>
                <p className="leading-relaxed text-amber-900">
                  The 1-click reviewer account is locked against creating new
                  tenant workspaces so shared demo environments remain clean.
                  Register a standard account on{" "}
                  <code className="font-mono">/signup</code> to test full
                  organization creation, or return to the seeded sandbox below.
                </p>
              </div>
            </div>
            <div>
              <Link
                href="/app/redwood-crest-capital"
                className={buttonVariants({ variant: "default", size: "sm" })}
              >
                <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Return to Redwood Crest Capital</span>
              </Link>
            </div>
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
            <Label htmlFor={`${idPrefix}-org-name`}>
              Firm / Organization Name
            </Label>
            <Input
              id={`${idPrefix}-org-name`}
              name="name"
              type="text"
              placeholder="Alderbrook Capital Partners"
              value={name}
              disabled={isDisabled}
              aria-invalid={Boolean(nameError)}
              aria-describedby={
                nameError ? `${idPrefix}-org-name-error` : undefined
              }
              onChange={handleNameChange}
            />
            {nameError ? (
              <p
                id={`${idPrefix}-org-name-error`}
                role="alert"
                className="text-xs font-medium text-destructive"
              >
                {nameError}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-org-slug`}>Workspace URL Slug</Label>
            <Input
              id={`${idPrefix}-org-slug`}
              name="slug"
              type="text"
              placeholder="alderbrook-capital-partners"
              value={slug}
              disabled={isDisabled}
              aria-invalid={Boolean(slugError)}
              aria-describedby={
                slugError
                  ? `${idPrefix}-org-slug-error`
                  : `${idPrefix}-org-slug-preview`
              }
              onChange={handleSlugChange}
              className="font-mono"
            />
            {slugError ? (
              <p
                id={`${idPrefix}-org-slug-error`}
                role="alert"
                className="text-xs font-medium text-destructive"
              >
                {slugError}
              </p>
            ) : (
              <p
                id={`${idPrefix}-org-slug-preview`}
                className="font-mono text-xs text-muted-foreground"
              >
                Workspace route: /app/{slug.trim() || "your-firm-slug"}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-currency`}>
                Reporting Base Currency
              </Label>
              <Select
                id={`${idPrefix}-currency`}
                name="baseCurrency"
                value={baseCurrency}
                disabled={isDisabled}
                aria-invalid={Boolean(baseCurrencyError)}
                aria-describedby={
                  baseCurrencyError ? `${idPrefix}-currency-error` : undefined
                }
                onChange={handleCurrencyChange}
              >
                <option value="USD">USD — US Dollar ($)</option>
                <option value="EUR">EUR — Euro (€)</option>
                <option value="GBP">GBP — British Pound (£)</option>
              </Select>
              {baseCurrencyError ? (
                <p
                  id={`${idPrefix}-currency-error`}
                  role="alert"
                  className="text-xs font-medium text-destructive"
                >
                  {baseCurrencyError}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-display-name`}>
                Your Workspace Display Name
              </Label>
              <Input
                id={`${idPrefix}-display-name`}
                name="displayName"
                type="text"
                placeholder="Claire Sterling, Managing Partner"
                value={displayName}
                disabled={isDisabled}
                aria-invalid={Boolean(displayNameError)}
                aria-describedby={
                  displayNameError
                    ? `${idPrefix}-display-name-error`
                    : undefined
                }
                onChange={(event) => setDisplayName(event.target.value)}
              />
              {displayNameError ? (
                <p
                  id={`${idPrefix}-display-name-error`}
                  role="alert"
                  className="text-xs font-medium text-destructive"
                >
                  {displayNameError}
                </p>
              ) : null}
            </div>
          </div>

          <Button type="submit" className="w-full" disabled={isDisabled}>
            {isPending ? (
              <>
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                <span>Provisioning Workspace...</span>
              </>
            ) : (
              <>
                <span>Create Institutional Workspace</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </>
            )}
          </Button>
        </form>
      </CardContent>

      {!isSandboxDemo && existingWorkspacesCount > 0 && fallbackWorkspaceSlug ? (
        <CardFooter className="border-t border-border bg-secondary/25 px-6 py-4">
          <Link
            href={`/app/${fallbackWorkspaceSlug}`}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Back to Active Workspace</span>
          </Link>
        </CardFooter>
      ) : null}
    </Card>
  );
}
