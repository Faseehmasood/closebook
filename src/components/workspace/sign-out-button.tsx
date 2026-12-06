"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, LogOut } from "lucide-react";

import { signOutAction } from "@/actions/auth";
import { Button, type ButtonProps } from "@/components/ui/button";

export interface SignOutButtonProps {
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  className?: string;
}

export function SignOutButton({
  variant = "outline",
  size = "sm",
  className,
}: SignOutButtonProps): React.JSX.Element {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  function handleSignOut(): void {
    if (isPending) {
      return;
    }

    setErrorMessage(null);
    startTransition(async () => {
      const result = await signOutAction();
      if (!result.success) {
        setErrorMessage(result.error);
        return;
      }

      router.push("/login");
      router.refresh();
    });
  }

  return (
    <div className="inline-flex flex-col items-end gap-1">
      <Button
        type="button"
        variant={variant}
        size={size}
        disabled={isPending}
        onClick={handleSignOut}
        className={className}
      >
        {isPending ? (
          <>
            <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
            <span>Signing Out...</span>
          </>
        ) : (
          <>
            <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Sign Out</span>
          </>
        )}
      </Button>
      {errorMessage ? (
        <span role="alert" className="text-[11px] font-medium text-destructive">
          {errorMessage}
        </span>
      ) : null}
    </div>
  );
}
