import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { type HTMLAttributes } from "react";
import { cn, type Unstyled } from "./class-names";

const statusBadgeVariants = cva(
  "inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium uppercase tracking-eyebrow",
  {
    variants: {
      tone: {
        active:
          "border-[color:var(--status-active-border)] bg-[var(--status-active-surface)] [color:var(--status-active-text)]",
        completed:
          "border-[color:var(--status-completed-border)] bg-[var(--status-completed-surface)] [color:var(--status-completed-text)]",
        danger:
          "border-[color:var(--status-danger-border)] bg-[var(--status-danger-surface)] [color:var(--status-danger-text)]",
        failed:
          "border-[color:var(--status-danger-border)] bg-[var(--status-danger-surface)] [color:var(--status-danger-text)]",
        inactive:
          "border-[color:var(--status-neutral-border)] bg-[var(--status-neutral-surface)] [color:var(--status-neutral-text)]",
        final:
          "border-[color:var(--status-final-border)] bg-[var(--status-final-surface)] [color:var(--status-final-text)]",
        info: "border-[color:var(--status-info-border)] bg-[var(--status-info-surface)] [color:var(--status-info-text)]",
        live: "border-[color:var(--status-danger-border)] bg-[var(--status-danger-surface)] [color:var(--status-danger-text)] shadow-[var(--shadow-red-pulse)]",
        locked:
          "border-[color:var(--status-neutral-border)] bg-[var(--status-neutral-surface)] [color:var(--status-completed-text)]",
        neutral:
          "border-[color:var(--status-neutral-border)] bg-[var(--status-neutral-surface)] [color:var(--status-neutral-text)]",
        success:
          "border-[color:var(--status-active-border)] bg-[var(--status-active-surface)] [color:var(--status-active-text)]",
        warning:
          "border-[color:var(--status-warning-border)] bg-[var(--status-warning-surface)] [color:var(--status-warning-text)]",
        /** The filled gold pill, such as "New". */
        brand: "border-primary bg-primary font-semibold text-primary-foreground",
        /** An outlined pill in the display face, in the colour of the text around it or the caller's. */
        brandOutline: "border-current bg-transparent font-display font-bold",
        /** The tagline pill in the header's dark band: gold, outlined, in the display face. */
        brandTagline: "border-current bg-transparent font-display font-bold tracking-normal text-primary",
        /** A gold-tinted pill for something open or on offer, such as a playable round. */
        brandTint: "border-primary bg-primary/10 font-semibold text-foreground",
        /** A dashed pill for something not here yet, such as a round still to come. */
        placeholder: "border-dashed border-border bg-transparent font-normal text-muted-foreground",
      },
    },
    defaultVariants: {
      tone: "neutral",
    },
  },
);

export type StatusBadgeProps = Unstyled<HTMLAttributes<HTMLSpanElement>> &
  VariantProps<typeof statusBadgeVariants>;

/**
 * Small pills for words that are not an enum's; an enum status is an `EnumBadge`.
 *
 * - Which one: `Chip` for a sentence-case pill: `tone="brand"` is the gold one, `tone="brandTint"`
 *   something open or on offer, `tone="placeholder"` something not here yet, and `asChild` puts it
 *   on a `Link`. `StatusBadge` for a small-caps one, and `tone="brandOutline"` for the outlined
 *   uppercase tagline pill.
 * - `size="compact"` on a `Chip`: a figure or a short status inside a table's row, never pressable.
 */
export function StatusBadge({ tone, ...props }: StatusBadgeProps) {
  return (
    <span className={cn(statusBadgeVariants({ tone }))} {...props} />
  );
}

export type ChipProps = StatusBadgeProps & {
  /** Draw the pill on the one child instead, such as a router `Link` when the pill goes somewhere. */
  asChild?: boolean;
  /** `compact` is tighter and never folds: a figure inside a table's row. */
  size?: "compact" | "normal";
};

export function Chip({ asChild = false, size = "normal", tone, ...props }: ChipProps) {
  const Component = asChild ? Slot : "span";
  return (
    <Component
      className={cn(
        statusBadgeVariants({
          className: cn("normal-case tracking-normal", size === "compact" ? "whitespace-nowrap px-2 py-0.5" : null),
          tone,
        }),
      )}
      {...props}
    />
  );
}
