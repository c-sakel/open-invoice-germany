import type { ButtonHTMLAttributes, Ref } from "react";

export type ButtonVariant = "primary" | "secondary" | "tonal" | "quiet" | "danger" | "danger-quiet";
export type ButtonSize = "sm" | "md";

const BASE =
  "inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] font-semibold whitespace-nowrap transition-[background-color,color,transform,box-shadow] duration-150 ease-smooth active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-pen-fill text-on-accent shadow-pen hover:bg-pen-fill-hover",
  secondary: "bg-sheet text-ink shadow-card ring-1 ring-inset ring-rule hover:bg-well",
  tonal: "bg-pen-wash text-pen hover:bg-pen-fill hover:text-on-accent",
  quiet: "text-ink-soft hover:bg-well hover:text-ink",
  danger: "bg-stamp-fill text-on-accent hover:brightness-110",
  "danger-quiet": "text-stamp hover:bg-well",
};

const SIZE: Record<ButtonSize, string> = {
  sm: "min-h-9 px-3 text-[0.8125rem]",
  md: "min-h-11 px-4 text-sm",
};

/** Klassen fuer Buttons und Links im Button-Look (z. B. `<Link className={buttonClass("primary")}>`). */
export function buttonClass(variant: ButtonVariant, size: ButtonSize = "md"): string {
  return `${BASE} ${VARIANT[variant]} ${SIZE[size]}`;
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant: ButtonVariant;
  size?: ButtonSize;
  /** z. B. um den Fokus nach einer Aktion zu setzen. */
  ref?: Ref<HTMLButtonElement>;
}

export function Button({ variant, size = "md", className, type = "button", ...rest }: ButtonProps) {
  const cls = buttonClass(variant, size);
  return <button type={type} className={className ? `${cls} ${className}` : cls} {...rest} />;
}
