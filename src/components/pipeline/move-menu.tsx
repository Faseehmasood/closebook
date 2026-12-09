"use client";

import * as React from "react";
import { ArrowRightLeft, ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { MoveTarget } from "@/lib/schemas/pipeline-ui";

export interface MoveMenuProps {
  lpName: string;
  targets: readonly MoveTarget[];
  onSelect: (target: MoveTarget) => void;
}

/**
 * Disclosure menu (no drag and drop). Trigger: aria-haspopup/aria-expanded. Items:
 * role="menuitem" with roving focus (Arrow Up/Down, Home, End), Escape closes and returns focus
 * to the trigger, Tab or focus leaving closes it. The list renders in flow (not absolutely
 * positioned) so scrolling board columns can never clip it.
 */
export function MoveMenu({ lpName, targets, onSelect }: MoveMenuProps): React.JSX.Element | null {
  const [isOpen, setIsOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const itemRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const pendingFocus = React.useRef<number | null>(null);
  const menuId = React.useId();

  React.useEffect(() => {
    if (isOpen && pendingFocus.current !== null) {
      itemRefs.current[pendingFocus.current]?.focus();
      pendingFocus.current = null;
    }
  }, [isOpen]);

  if (targets.length === 0) return null;

  function openMenu(index: number): void {
    pendingFocus.current = index;
    setIsOpen(true);
  }

  function closeMenu(returnFocus: boolean): void {
    setIsOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }

  function focusItem(index: number): void {
    const count = targets.length;
    itemRefs.current[(index + count) % count]?.focus();
  }

  function onTriggerKeyDown(event: React.KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      openMenu(0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openMenu(targets.length - 1);
    }
  }

  function onMenuKeyDown(event: React.KeyboardEvent<HTMLUListElement>): void {
    const current = itemRefs.current.findIndex((item) => item === document.activeElement);
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusItem(current + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusItem(current - 1);
        break;
      case "Home":
        event.preventDefault();
        focusItem(0);
        break;
      case "End":
        event.preventDefault();
        focusItem(targets.length - 1);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        break;
      case "Tab":
        setIsOpen(false);
        break;
      default:
        break;
    }
  }

  return (
    <div
      className="space-y-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
    >
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onClick={() => (isOpen ? closeMenu(false) : openMenu(0))}
        onKeyDown={onTriggerKeyDown}
      >
        <ArrowRightLeft aria-hidden="true" />
        <span>Move to…</span>
        <span className="sr-only"> for {lpName}</span>
        <ChevronDown aria-hidden="true" />
      </Button>
      {isOpen ? (
        <ul
          id={menuId}
          role="menu"
          aria-label={`Move ${lpName}`}
          onKeyDown={onMenuKeyDown}
          className="min-w-[12rem] rounded-md border border-border bg-card p-1 shadow-md"
        >
          {targets.map((target, index) => (
            <li key={`${target.stage}:${target.label}`} role="none">
              <button
                ref={(node) => {
                  itemRefs.current[index] = node;
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                // Keep focus inside the menu while pressing, so Safari/Firefox (which do not
                // focus buttons on click) cannot trigger the blur-to-close before the click.
                onMouseDown={(event) => event.preventDefault()}
                className="block w-full rounded px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-secondary focus-visible:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  // Focus the trigger first so the dialog host records it as the opener.
                  closeMenu(true);
                  onSelect(target);
                }}
              >
                {target.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
