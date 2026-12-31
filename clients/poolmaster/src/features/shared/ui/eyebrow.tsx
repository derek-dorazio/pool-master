import { cva, type VariantProps } from "class-variance-authority";
import type { LucideIcon } from "lucide-react";
import type { HTMLAttributes } from "react";
import { cn, type Unstyled } from "./class-names";
import { Icon } from "./icon";
import { EYEBROW_TYPE_CLASS_NAME } from "./type-styles";

const eyebrowVariants = cva(EYEBROW_TYPE_CLASS_NAME, {
  variants: {
    tone: {
      accent: "text-label",
      muted: "text-muted-foreground",
      /** On a navy panel, where the label blue would be too dark to read. */
      inverse: "text-label-on-inverse",
      /** The gold name of a tools area on its navy band: you are somewhere other than the member pages. */
      highlight: "text-primary",
    },
  },
  defaultVariants: {
    tone: "accent",
  },
});

export type EyebrowProps = Unstyled<HTMLAttributes<HTMLDivElement>> & VariantProps<typeof eyebrowVariants> & {
  /** Drawn before the words, in their colour. Decoration: the words say it. */
  icon?: LucideIcon;
};

/**
 * The small uppercase line over a title: a card's kind, an admin area's name, a menu group.
 *
 * - Props that matter: `tone`; `icon` draws one icon before the words.
 * - Don't: hand-type `tracking-[…]`; letter spacing is the theme's `tracking-eyebrow` and
 *   `tracking-label`.
 */
export function Eyebrow({ children, icon, tone, ...props }: EyebrowProps) {
  return (
    <div className={cn(eyebrowVariants({ tone }), icon ? "flex items-center gap-2" : undefined)} {...props}>
      {icon ? <Icon icon={icon} size={16} /> : null}
      {children}
    </div>
  );
}
