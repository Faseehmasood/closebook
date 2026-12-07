"use client";

import * as React from "react";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";

export interface CreatePanelProps {
  toggleId: string;
  buttonLabel: string;
  title: string;
  /** Render the form; call `close` with a confirmation node after a successful save. */
  children: (close: (success?: React.ReactNode) => void) => React.ReactNode;
}

export function CreatePanel({
  toggleId,
  buttonLabel,
  title,
  children,
}: CreatePanelProps): React.JSX.Element {
  const [isOpen, setIsOpen] = React.useState(false);
  const [success, setSuccess] = React.useState<React.ReactNode>(null);
  const panelId = `${toggleId}-panel`;

  return (
    <div className="space-y-3">
      <Button
        id={toggleId}
        type="button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        onClick={() => {
          setSuccess(null);
          setIsOpen((open) => !open);
        }}
      >
        <Plus aria-hidden="true" />
        <span>{buttonLabel}</span>
      </Button>

      <div aria-live="polite">{success}</div>

      {isOpen ? (
        <section
          id={panelId}
          aria-label={title}
          className="space-y-4 rounded-lg border border-border bg-card p-5 shadow-sm"
        >
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          {children((node) => {
            setIsOpen(false);
            setSuccess(node ?? null);
          })}
        </section>
      ) : null}
    </div>
  );
}

/** Empty-state CTA that opens the matching `CreatePanel` and moves focus to it. */
export function OpenPanelButton({
  toggleId,
  label,
}: {
  toggleId: string;
  label: string;
}): React.JSX.Element {
  return (
    <Button
      type="button"
      onClick={() => {
        const toggle = document.getElementById(toggleId);
        if (!toggle) {
          return;
        }
        toggle.focus();
        if (toggle.getAttribute("aria-expanded") === "false") {
          toggle.click();
        }
      }}
    >
      <Plus aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );
}
