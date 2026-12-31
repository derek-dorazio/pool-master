import type { ReactNode } from "react";
import { cn } from "./class-names";

type IconAvatarProps = {
  children: ReactNode;
  className?: string;
  label?: string;
  selected?: boolean;
  size?: "sm" | "md" | "lg";
  /** `custom` sets no colours, for a caller whose `className` brings its own (a team icon's theme). */
  tone?: "custom" | "default" | "inverse" | "muted";
};

const sizeClassNames = {
  sm: "h-9 w-9",
  md: "h-12 w-12",
  lg: "h-16 w-16",
};

const toneClassNames = {
  custom: "",
  default: "bg-primary/10 text-primary",
  inverse: "bg-primary text-primary-foreground",
  muted: "bg-background text-muted-foreground",
};

/**
 * An icon in a rounded square, such as a league's icon.
 *
 * - Props that matter: `size` (`sm`, `md`, `lg`), `tone` (`custom` when the caller's `className`
 *   brings a team's colours), `selected`.
 * - Don't use when: it is a team; that is `TeamAvatar` in `features/teams`.
 */
export function IconAvatar({
  children,
  className,
  label,
  selected = false,
  size = "md",
  tone = "default",
}: IconAvatarProps) {
  return (
    <span
      aria-label={label}
      aria-hidden={label ? undefined : "true"}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-2xl border",
        sizeClassNames[size],
        toneClassNames[tone],
        selected ? "border-primary" : "border-transparent",
        className,
      )}
    >
      {children}
    </span>
  );
}
