"use client";

import { useEffect, useId, useState, type ReactNode } from "react";

import { Button } from "../../../design-system/components/Button";

/**
 * Administrator-only help. It does not submit a form or run the nearby action.
 * Hover, keyboard focus, and click/touch all reveal the same description.
 */
export function AdminHelpTip({
  label,
  text,
}: {
  readonly label: string;
  readonly text: string;
}) {
  const [open, setOpen] = useState(false);
  const tipId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <span className={open ? "admin-help admin-help--open" : "admin-help"}>
      <button
        type="button"
        className="admin-help__button"
        aria-label={`Help: ${label}`}
        aria-expanded={open}
        aria-describedby={tipId}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen((current) => !current);
        }}
      >
        ?
      </button>
      <span id={tipId} role="tooltip" className="admin-help__bubble">
        {text}
      </span>
    </span>
  );
}

export function AdminActionButton({
  help,
  helpLabel,
  children,
  variant,
  disabled,
  type = "button",
  onClick,
  "aria-label": ariaLabel,
  "aria-pressed": ariaPressed,
}: {
  readonly help: string;
  readonly helpLabel: string;
  readonly children: ReactNode;
  readonly variant?: "primary" | "secondary" | "tertiary" | "danger";
  readonly disabled?: boolean;
  readonly type?: "button" | "submit";
  readonly onClick?: () => void;
  readonly "aria-label"?: string;
  readonly "aria-pressed"?: boolean;
}) {
  return (
    <div className="admin-languages__action">
      <Button
        type={type}
        variant={variant}
        disabled={disabled}
        onClick={onClick}
        aria-label={ariaLabel}
        aria-pressed={ariaPressed}
      >
        {children}
      </Button>
      <AdminHelpTip label={helpLabel} text={help} />
    </div>
  );
}
