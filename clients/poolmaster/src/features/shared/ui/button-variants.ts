import { cva } from "class-variance-authority";
import { PHONE_TAP_TARGET } from "./class-names";

/**
 * The button look, for a button `shared/ui` draws itself (a tile's face, a password field's eye):
 * feature code renders `Button` or `LinkButton`, never a bare `<button>`.
 */
export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-md text-sm font-semibold uppercase tracking-button transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground hover:opacity-90",
        /** Reads the surface it is on from the theme: a plain button on a page, the navy look on a navy panel. */
        secondary:
          "border border-[color:var(--button-secondary-border)] bg-[var(--button-secondary-surface)] [color:var(--button-secondary-text)] hover:bg-[var(--button-secondary-hover-surface)]",
        subtle:
          "border border-primary/30 bg-primary/10 text-foreground hover:border-primary/40 hover:bg-primary/15",
        ghost: "text-foreground hover:bg-muted/50",
        /** A plain action on a navy panel: a light white fill and a clear white edge, so it reads as a button. */
        inverse: "border border-inverse-border-strong bg-on-inverse-subtle text-on-inverse hover:bg-on-inverse-hover",
        danger:
          "border border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/15",
        icon: "border border-border bg-background text-muted-foreground hover:bg-muted/40",
        /** A quiet text action in blue small caps, such as Try again at the end of an error line. */
        link: "font-display text-xs font-bold [color:var(--button-link-text)] hover:underline",
        /** A count that opens what it counts, such as a standings cell, underlined so it reads apart from a plain figure; `primary` when it is the one open. */
        count: "tabular-nums text-foreground underline underline-offset-2",
        /**
         * One option in a list the person picks from, drawn as a row with its own check box:
         * `isSelected` marks it chosen. Use with `layout="row"`.
         */
        choice: "border border-border bg-background text-foreground hover:border-foreground/30 data-[selected]:border-primary data-[selected]:bg-primary/5",
      },
      size: {
        auto: "min-h-12 px-4 py-3",
        xs: "h-7 min-w-7 rounded-md px-1.5",
        sm: "h-9 px-3",
        /** `sm`, but only its icon on a phone, in a square tap target; its label hides itself there. */
        smIconOnPhone: "h-9 px-3 max-sm:h-10 max-sm:w-10 max-sm:px-0",
        /** A square `sm` icon button, such as a row's actions menu. */
        iconSm: "h-9 w-9 px-0",
        md: "h-12 px-4",
        lg: "h-14 px-5",
        icon: "h-12 w-12 p-0",
        /** Fills a small board cell, such as a squares box, which draws its own look around it. */
        cell: "size-full rounded-[inherit] p-0 text-xs",
      },
      /**
       * `row` is a button drawn as a line of content rather than a call to action: sentence
       * case, full width, left aligned, and tall enough to wrap. Colour still comes from `variant`.
       */
      layout: {
        button: "",
        row: "w-full justify-start whitespace-normal text-left normal-case tracking-normal",
      },
    },
    compoundVariants: [
      // A text action is as easy to tap on a phone as any other button (#930).
      { variant: "link", className: PHONE_TAP_TARGET },
      { layout: "row", size: "sm", className: "h-auto min-h-9 py-1.5" },
      { layout: "row", size: "md", className: "h-auto min-h-12 py-2" },
      { layout: "row", size: "lg", className: "h-auto min-h-14 py-2" },
      { variant: "choice", layout: "row", className: "h-auto gap-3 px-4 py-3" },
    ],
    defaultVariants: {
      variant: "primary",
      size: "md",
      layout: "button",
    },
  },
);
