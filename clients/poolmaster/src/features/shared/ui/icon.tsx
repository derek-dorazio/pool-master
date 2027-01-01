import { cva, type VariantProps } from "class-variance-authority";
import type { LucideIcon, LucideProps } from "lucide-react";
import { cn, type Unstyled } from "./class-names";

const iconVariants = cva("shrink-0", {
  variants: {
    tone: {
      /** Takes the colour of the text around it. */
      inherit: "",
      default: "text-foreground",
      muted: "text-muted-foreground",
      /** The full yellow, on any surface (`AccentMark` is its like for a numeral). Pale on white, so words beside it say the same. */
      accent: "accent-mark",
      danger: "text-destructive",
      /** Done or won: the status green, such as the tick on a squares quarter the viewer won. */
      done: "text-done",
    },
    /** Sits in a line of text, with a small gap before the words after it. */
    inline: {
      true: "mr-2 inline",
      false: "",
    },
  },
  defaultVariants: {
    inline: false,
    tone: "inherit",
  },
});

type IconFrameProps = Omit<LucideProps, "ref"> &
  VariantProps<typeof iconVariants> & {
    /** The lucide icon to draw. */
    icon: LucideIcon;
  };

/** An icon that still takes classes, only for the shared pieces that place one. `index.ts` does not export it. */
export function IconFrame({ className, icon: Glyph, inline, tone, ...props }: IconFrameProps) {
  return <Glyph aria-hidden className={cn(iconVariants({ className, inline, tone }))} data-tone={tone === "inherit" ? undefined : tone ?? undefined} {...props} />;
}

export type IconProps = Unstyled<IconFrameProps>;

/** An icon a piece draws before its title or name. Decoration: the words say it. */
export type WordsIcon = Pick<IconProps, "icon" | "tone">;

/**
 * A decorative icon in one of the theme's text colours, so pages pick a tone instead of typing a
 * colour class. It is hidden from screen readers; give the control around it its name.
 *
 * - Props that matter: `icon={Award}`, `tone="muted"`, `size={16}` in pixels. Name the control around it.
 */
export function Icon(props: IconProps) {
  return <IconFrame {...props} />;
}
