import * as React from "react";

import { cn } from "@/components/ui/utils";

export type CardProps = React.ComponentProps<"div">;

export function Card({ className, ...props }: CardProps): React.JSX.Element {
  return (
    <div
      className={cn(
        "rounded-lg border border-border bg-card text-card-foreground shadow-sm",
        className,
      )}
      {...props}
    />
  );
}

export type CardHeaderProps = React.ComponentProps<"div">;

export function CardHeader({
  className,
  ...props
}: CardHeaderProps): React.JSX.Element {
  return (
    <div
      className={cn("flex flex-col space-y-1.5 p-6", className)}
      {...props}
    />
  );
}

export interface CardTitleProps
  extends React.HTMLAttributes<HTMLHeadingElement> {
  as?: "h1" | "h2" | "h3" | "h4";
  ref?: React.Ref<HTMLHeadingElement>;
}

export function CardTitle({
  as: Heading = "h3",
  className,
  ...props
}: CardTitleProps): React.JSX.Element {
  return (
    <Heading
      className={cn(
        "text-base font-semibold leading-snug tracking-tight text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export type CardDescriptionProps = React.ComponentProps<"p">;

export function CardDescription({
  className,
  ...props
}: CardDescriptionProps): React.JSX.Element {
  return (
    <p
      className={cn("text-sm leading-relaxed text-muted-foreground", className)}
      {...props}
    />
  );
}

export type CardContentProps = React.ComponentProps<"div">;

export function CardContent({
  className,
  ...props
}: CardContentProps): React.JSX.Element {
  return <div className={cn("p-6 pt-0", className)} {...props} />;
}

export type CardFooterProps = React.ComponentProps<"div">;

export function CardFooter({
  className,
  ...props
}: CardFooterProps): React.JSX.Element {
  return (
    <div
      className={cn("flex items-center p-6 pt-0", className)}
      {...props}
    />
  );
}
