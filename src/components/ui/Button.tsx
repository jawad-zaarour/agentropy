import { LoaderCircle, type LucideIcon } from "lucide-react";
import type { IconType } from "./ToolIcon";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-primary text-on-primary shadow-primary hover:opacity-90 active:opacity-80",
  secondary: "border border-line bg-surface text-fg shadow-card hover:bg-raised",
  ghost: "text-dim hover:bg-raised hover:text-fg",
  danger: "border border-danger/40 bg-surface text-danger hover:bg-danger-soft",
};

const SIZE: Record<ButtonSize, string> = {
  sm: "h-7 gap-1.5 px-2.5 text-xs",
  md: "h-8 gap-2 px-3 text-[13px]",
};

const ICON_SIZE: Record<ButtonSize, number> = { sm: 13, md: 14 };

const BASE =
  "inline-flex shrink-0 items-center justify-center rounded-md font-medium whitespace-nowrap select-none transition-[background-color,color,opacity,border-color] duration-150 disabled:pointer-events-none disabled:opacity-45";

/** Tell a `<dialog>` which control takes the focus when it opens. React's `autoFocus` would focus too early. */
function dialogFocusRef(enabled: boolean) {
  return enabled
    ? (element: HTMLButtonElement | null) => {
        element?.setAttribute("autofocus", "");
      }
    : undefined;
}

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  /** Shows a spinner in place of the icon and disables the button. */
  loading?: boolean;
  /** Receives the focus when the surrounding dialog opens. */
  dialogFocus?: boolean;
  children: ReactNode;
}

export function Button({
  variant = "secondary",
  size = "md",
  icon: Icon,
  loading = false,
  dialogFocus = false,
  disabled,
  className = "",
  children,
  ...rest
}: ButtonProps) {
  const Glyph = loading ? LoaderCircle : Icon;
  return (
    <button
      type="button"
      disabled={disabled || loading}
      ref={dialogFocusRef(dialogFocus)}
      className={`${BASE} ${VARIANT[variant]} ${SIZE[size]} ${className}`}
      {...rest}
    >
      {Glyph && <Glyph size={ICON_SIZE[size]} aria-hidden="true" className={loading ? "animate-spin" : undefined} />}
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> {
  icon: IconType;
  /** Read by assistive technology and shown as a tooltip. An icon alone says nothing. */
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const SQUARE: Record<ButtonSize, string> = { sm: "h-7 w-7", md: "h-8 w-8" };

export function IconButton({ icon: Icon, label, variant = "ghost", size = "md", className = "", ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`${BASE} ${VARIANT[variant]} ${SQUARE[size]} ${className}`}
      {...rest}
    >
      <Icon size={size === "sm" ? 14 : 15} aria-hidden="true" />
    </button>
  );
}
