import type { ReactNode } from "react";
import { AccentMark } from "./accent-mark";
import { cn } from "./class-names";

type IconAvatarProps = {
  children: ReactNode;
  label?: string;
  selected?: boolean;
  size?: "sm" | "md" | "lg";
} & (
  | { theme?: never; tone?: keyof typeof toneClassNames }
  /** A team's colours, in place of a tone. */
  | { theme: IconAvatarTheme; tone?: never }
);

/** The colours a team's icon comes in. */
const themeClassNames = {
  candy: "team-icon-theme-candy",
  field: "team-icon-theme-field",
  midnight: "team-icon-theme-midnight",
  ocean: "team-icon-theme-ocean",
  sunset: "team-icon-theme-sunset",
};

export type IconAvatarTheme = keyof typeof themeClassNames;

const sizeClassNames = {
  sm: "h-9 w-9",
  md: "h-12 w-12",
  lg: "h-16 w-16",
};

const toneClassNames = {
  default: "bg-primary/10",
  inverse: "bg-primary text-primary-foreground",
  muted: "bg-background text-muted-foreground",
};

/**
 * An icon in a rounded square, such as a league's icon.
 *
 * - Props that matter: `size` (`sm`, `md`, `lg`), `tone`, or `theme` for a team's
 *   colours in its place, `selected`.
 * - Don't: use it for a team; that is `TeamAvatar` in `features/teams`.
 */
export function IconAvatar({
  children,
  label,
  selected = false,
  size = "md",
  theme,
  tone = "default",
}: IconAvatarProps) {
  return (
    <span
      aria-label={label}
      aria-hidden={label ? undefined : "true"}
      data-selected={selected || undefined}
      data-team-theme={theme}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-2xl border",
        sizeClassNames[size],
        theme === undefined ? toneClassNames[tone] : themeClassNames[theme],
        selected ? "border-primary" : "border-transparent",
      )}
    >
      {theme === undefined && tone === "default" ? <AccentMark>{children}</AccentMark> : children}
    </span>
  );
}
