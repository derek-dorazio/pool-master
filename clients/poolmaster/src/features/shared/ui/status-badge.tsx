import { displayString } from "@poolmaster/contract/display-strings";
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
          "border-[color:var(--badge-active-border)] bg-[var(--badge-active-surface)] [color:var(--badge-active-text)]",
        completed:
          "border-[color:var(--badge-completed-border)] bg-[var(--badge-completed-surface)] [color:var(--badge-completed-text)]",
        danger:
          "border-[color:var(--badge-danger-border)] bg-[var(--badge-danger-surface)] [color:var(--badge-danger-text)]",
        failed:
          "border-[color:var(--badge-danger-border)] bg-[var(--badge-danger-surface)] [color:var(--badge-danger-text)]",
        inactive:
          "border-[color:var(--badge-neutral-border)] bg-[var(--badge-neutral-surface)] [color:var(--badge-neutral-text)]",
        final:
          "border-[color:var(--status-final-border)] bg-[var(--status-final-surface)] [color:var(--status-final-text)]",
        info: "border-[color:var(--badge-info-border)] bg-[var(--badge-info-surface)] [color:var(--badge-info-text)]",
        live: "border-[color:var(--badge-danger-border)] bg-[var(--badge-danger-surface)] [color:var(--badge-danger-text)] shadow-[var(--shadow-red-pulse)]",
        locked:
          "border-[color:var(--badge-neutral-border)] bg-[var(--badge-neutral-surface)] [color:var(--badge-completed-text)]",
        neutral:
          "border-[color:var(--badge-neutral-border)] bg-[var(--badge-neutral-surface)] [color:var(--badge-neutral-text)]",
        success:
          "border-[color:var(--badge-active-border)] bg-[var(--badge-active-surface)] [color:var(--badge-active-text)]",
        warning:
          "border-[color:var(--badge-warning-border)] bg-[var(--badge-warning-surface)] [color:var(--badge-warning-text)]",
        /** The filled gold pill, such as "New". */
        brand: "border-primary bg-primary font-semibold text-primary-foreground",
        /** An outlined pill in the display face, in the colour of the text around it or the caller's. */
        brandOutline: "border-current bg-transparent font-display font-bold",
        /** The tagline pill in the header's dark band: gold, outlined, in the display face. */
        brandTagline: "border-current bg-transparent font-display font-bold tracking-normal text-primary",
        /** A gold-tinted pill for something open or on offer, such as a playable round. */
        brandTint: "border-primary bg-primary/10 font-semibold [color:var(--badge-active-text)]",
        /** A dashed pill for something not here yet, such as a round still to come. */
        placeholder: "border-dashed border-[color:var(--badge-placeholder-border)] bg-transparent font-normal [color:var(--badge-neutral-text)]",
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
 * - A `StatusBadge` stays on one line: a narrow column widens for it rather than splitting its words.
 */
export function StatusBadge({ tone, ...props }: StatusBadgeProps) {
  return (
    <span className={cn(statusBadgeVariants({ className: "whitespace-nowrap", tone }))} data-tone={tone ?? "neutral"} {...props} />
  );
}

/**
 * What `EnumBadge` and `OnOffBadge` both draw: the status's words, then the one detail the API sent.
 * The words are never split. A long detail ("Conference Championship") goes to a second line where
 * the column has no room, rather than running over what stands beside the badge.
 */
export function BadgeWithDetail({ detail, testId, tone, words }: {
  detail: string | undefined;
  testId: string | undefined;
  tone: StatusBadgeProps["tone"];
  words: string;
}) {
  if (detail === undefined) return <StatusBadge data-testid={testId} tone={tone}>{words}</StatusBadge>;
  return (
    <span className={cn(statusBadgeVariants({ tone }))} data-testid={testId} data-tone={tone ?? "neutral"}>
      {displayString("page.shared.badgeDetail", { words: words.replaceAll(" ", "\u00a0"), detail })}
    </span>
  );
}

export type ChipProps = StatusBadgeProps & {
  /** Draw the pill on the one child instead, such as a router `Link` when the pill goes somewhere. */
  asChild?: boolean;
};

export function Chip({ asChild = false, tone, ...props }: ChipProps) {
  const Component = asChild ? Slot : "span";
  return (
    <Component
      className={cn(
        statusBadgeVariants({
          className: "normal-case tracking-normal",
          tone,
        }),
      )}
      data-tone={tone ?? "neutral"}
      {...props}
    />
  );
}
