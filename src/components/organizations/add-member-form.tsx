"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Loader2, UserPlus } from "lucide-react";

import { addOrganizationMemberAction } from "@/actions/organizations";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { formatOrgMemberRole } from "@/components/workspace/role-badge";
import {
  addOrganizationMemberSchema,
  type OrgMemberRole,
  orgMemberRoleSchema,
} from "@/lib/schemas/organizations";

export interface AddMemberFormProps {
  organizationId: string;
  callerRole: OrgMemberRole;
}

const OWNER_INVITABLE_ROLES: readonly OrgMemberRole[] = [
  "deal_lead",
  "admin",
  "external_lp",
  "owner",
];

const ADMIN_INVITABLE_ROLES: readonly OrgMemberRole[] = [
  "deal_lead",
  "admin",
  "external_lp",
];

export function AddMemberForm({
  organizationId,
  callerRole,
}: AddMemberFormProps): React.JSX.Element {
  const router = useRouter();
  const idPrefix = React.useId();

  const selectableRoles =
    callerRole === "owner" ? OWNER_INVITABLE_ROLES : ADMIN_INVITABLE_ROLES;

  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState<OrgMemberRole>("deal_lead");
  const [fieldErrors, setFieldErrors] = React.useState<
    Record<string, string[]>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [isPending, startTransition] = React.useTransition();

  const emailError = fieldErrors["email"]?.[0];
  const roleError = fieldErrors["role"]?.[0];

  function handleRoleChange(event: React.ChangeEvent<HTMLSelectElement>): void {
    const parsed = orgMemberRoleSchema.safeParse(event.target.value);
    if (parsed.success && selectableRoles.includes(parsed.data)) {
      setRole(parsed.data);
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (isPending) {
      return;
    }

    setFieldErrors({});
    setFormError(null);
    setStatusMessage(null);

    const parsed = addOrganizationMemberSchema.safeParse({
      organizationId,
      email,
      role,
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
      const result = await addOrganizationMemberAction({
        organizationId: parsed.data.organizationId,
        email: parsed.data.email,
        role: parsed.data.role,
      });

      if (!result.success) {
        if (result.fieldErrors) {
          setFieldErrors(result.fieldErrors);
        }
        setFormError(result.error);
        return;
      }

      setEmail("");
      setStatusMessage(result.data.message);
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2">
            <UserPlus aria-hidden="true" className="h-4 w-4 text-primary" />
            <CardTitle as="h2" className="text-lg">
              Invite Institutional Team Member or External LP
            </CardTitle>
          </div>
          <Badge variant="secondary">Consent-Gated Invite</Badge>
        </div>
        <CardDescription>
          Invitations remain pending until the recipient signs in with the
          invited email address and explicitly accepts. You can revoke a
          pending invitation at any time below. Invitations expire after 14
          days.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {statusMessage ? (
          <div
            role="status"
            className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs text-emerald-950"
          >
            <CheckCircle2
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0 text-emerald-800"
            />
            <span>{statusMessage}</span>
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
          onSubmit={handleSubmit}
          className="grid grid-cols-1 gap-4 md:grid-cols-12 md:items-start"
        >
          <div className="space-y-1.5 md:col-span-6">
            <Label htmlFor={`${idPrefix}-invite-email`}>
              Recipient Institutional Email
            </Label>
            <Input
              id={`${idPrefix}-invite-email`}
              name="email"
              type="email"
              autoComplete="off"
              placeholder="associate@kestrelheritage.example"
              value={email}
              disabled={isPending}
              aria-invalid={Boolean(emailError)}
              aria-describedby={
                emailError ? `${idPrefix}-invite-email-error` : undefined
              }
              onChange={(event) => setEmail(event.target.value)}
            />
            {emailError ? (
              <p
                id={`${idPrefix}-invite-email-error`}
                role="alert"
                className="text-xs font-medium text-destructive"
              >
                {emailError}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5 md:col-span-4">
            <Label htmlFor={`${idPrefix}-invite-role`}>Assigned Role</Label>
            <Select
              id={`${idPrefix}-invite-role`}
              name="role"
              value={role}
              disabled={isPending}
              aria-invalid={Boolean(roleError)}
              aria-describedby={
                roleError ? `${idPrefix}-invite-role-error` : undefined
              }
              onChange={handleRoleChange}
            >
              {selectableRoles.map((roleOption) => (
                <option key={roleOption} value={roleOption}>
                  {formatOrgMemberRole(roleOption)}
                </option>
              ))}
            </Select>
            {roleError ? (
              <p
                id={`${idPrefix}-invite-role-error`}
                role="alert"
                className="text-xs font-medium text-destructive"
              >
                {roleError}
              </p>
            ) : null}
          </div>

          <div className="md:col-span-2 md:pt-[22px]">
            <Button type="submit" className="w-full" disabled={isPending}>
              {isPending ? (
                <>
                  <Loader2
                    aria-hidden="true"
                    className="h-4 w-4 animate-spin"
                  />
                  <span>Sending...</span>
                </>
              ) : (
                <span>Send Invite</span>
              )}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
