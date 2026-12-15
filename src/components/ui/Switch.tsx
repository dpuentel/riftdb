import { forwardRef, type ButtonHTMLAttributes } from "react";

export interface SwitchProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(
  function Switch(
    { checked, onCheckedChange, disabled, className = "", ...props },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={`inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
          checked
            ? "border-[var(--accent)] bg-[var(--accent)]"
            : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
        } ${className}`}
        {...props}
      >
        <span
          aria-hidden="true"
          className={`pointer-events-none block h-3 w-3 rounded-full shadow transition-transform ${
            checked
              ? "translate-x-3 bg-[var(--accent-fg)]"
              : "translate-x-0.5 bg-[var(--text-primary)]"
          }`}
        />
      </button>
    );
  },
);
