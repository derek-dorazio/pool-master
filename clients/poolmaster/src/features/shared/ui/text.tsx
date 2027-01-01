import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { type HTMLAttributes } from "react";
import { cn } from "./class-names";
import { EYEBROW_TYPE_CLASS_NAME } from "./type-styles";

const textVariants = cva("", {
  variants: {
    variant: {
      /** Running text: a sentence, a note, a cell's words. */
      body: "",
      /** The secondary line under a name: counts, dates, a team or entry line. */
      meta: "",
      /** A small aside: a timestamp, a count beside a tab, a footnote. */
      caption: "",
      /** A column header or field caption: the muted uppercase eyebrow look. */
      label: EYEBROW_TYPE_CLASS_NAME,
      /** A number or score, its digits lined up in a column. */
      value: "tabular-nums",
      /** A name that leads its row. */
      strong: "",
      /** The brand wordmark: the display face, black italic capitals. */
      wordmark: "font-display text-xl font-black uppercase italic tracking-normal sm:text-2xl",
      /** A link in the header's dark band: display face, bold capitals spaced like a button. */
      nav: "font-display text-sm font-bold uppercase tracking-button",
      /** A small display-face caption in the header's dark band, such as "League". */
      displayLabel: "font-display text-xs font-bold uppercase tracking-label",
      /** A name set in the display face, such as the league in the header. */
      display: "font-display font-bold",
      /** A big place numeral in the display face, such as the 1 on a podium step. */
      numeral: "font-display font-black",
    },
    tone: {
      /** The colour of the text around it, such as an alert's. */
      inherit: "",
      default: "text-foreground",
      muted: "text-muted-foreground",
      danger: "text-destructive",
      /** Something that came true, such as a pick that was right. */
      done: "text-done",
      /** Gold, in the shade that reads on the surface it is on. Not for words to press: those take the text colour. */
      accent: "text-accent",
      /** Text on the header's dark band. */
      onInverse: "text-on-inverse",
      /** A caption on the dark band. */
      onInverseLabel: "text-label-on-inverse",
      /** A secondary line on a navy panel, such as a hero's note. */
      onInverseMuted: "text-on-inverse-muted",
    },
    /** The colour on hover, or on hover or focus of the enclosing `group` link. */
    hoverTone: {
      none: "",
      accent: "hover:text-accent group-hover:text-accent group-focus-visible:text-accent",
      default: "hover:text-foreground",
    },
    /** The size, from the variant unless given; `inherit` keeps the size of the text around it. */
    size: {
      inherit: "",
      xs: "text-xs",
      sm: "text-sm",
      base: "text-base",
      lg: "text-lg",
      xl: "text-xl",
      /** A figure that is its card's headline, such as a plan's price. A figure in a grid of them is a `MetricTile`. */
      headline: "text-headline",
      /** Small on a phone, `sm` from the small breakpoint: a tile's line that must fit two lines two-across on a phone. */
      xsToSm: "text-xs sm:text-sm",
    },
    /** Emphasis: names and points that stand out in a row (`semibold`) or a total (`bold`). */
    weight: {
      normal: "font-normal",
      medium: "font-medium",
      semibold: "font-semibold",
      bold: "font-bold",
    },
    /** In italics, apart from the values around it, such as a pick left out of a total. */
    setApart: {
      true: "italic",
      false: "",
    },
    /** Cuts a long line short with an ellipsis, inside a block, a flex row or a grid cell; the whole text shows on hover. */
    truncate: {
      true: "truncate",
      false: "",
    },
    /** Where the words sit across their block or cell: figures under a right-aligned head, a mirrored bracket's labels. */
    align: {
      left: "text-left",
      center: "text-center",
      right: "text-right",
    },
    /** Figures whose digits line up, as `numeric` does on a table cell. The `value` variant already has it. */
    numeric: {
      true: "tabular-nums",
      false: "",
    },
    /** The widest a paragraph runs: `reading` keeps an intro's lines short enough to read on a wide screen. */
    measure: {
      reading: "max-w-2xl",
    },
  },
  defaultVariants: {
    variant: "body",
    truncate: false,
  },
});

/** Each variant's own colour, which `tone` overrides. */
const DEFAULT_TONES = {
  body: "inherit",
  caption: "muted",
  label: "muted",
  meta: "muted",
  numeral: "inherit",
  strong: "default",
  value: "default",
  wordmark: "onInverse",
  nav: "onInverse",
  displayLabel: "onInverseLabel",
  display: "inherit",
} as const;

type TextVariant = keyof typeof DEFAULT_TONES;

/** Each variant's own size, which `size` overrides. */
const DEFAULT_SIZES = {
  body: "sm",
  caption: "xs",
  label: "inherit",
  meta: "sm",
  numeral: "xl",
  strong: "sm",
  value: "sm",
  wordmark: "inherit",
  nav: "inherit",
  displayLabel: "inherit",
  display: "inherit",
} as const;

/** The variants that carry a weight of their own, which `weight` overrides. */
const DEFAULT_WEIGHTS: Partial<Record<TextVariant, "medium">> = {
  strong: "medium",
  value: "medium",
};

export type TextProps = Omit<HTMLAttributes<HTMLElement>, "className" | "style"> &
  Omit<VariantProps<typeof textVariants>, "variant"> & {
    /** The element: a `span` inside a line, a `p` for a paragraph, a `div` for words on a line of their own. */
    as?: "div" | "p" | "span";
    /** Styles its one child instead, such as a `dt`, so it keeps the look. Words that open a page are a `TextLink`. */
    asChild?: boolean;
    variant?: TextVariant;
  };

/**
 * Every piece of text that is not a title (`Heading`) or the line over one (`Eyebrow`): body,
 * meta and caption lines, column labels, numbers and leading names, and the brand's display
 * type in the header. Pages pick a variant and, at most, the named options; the font, size,
 * weight, case and colour live here. It takes no `className` and no `style`, and it is words only:
 * the space around it is its parent's (`Stack`, `Row`, `InlinePair`), never its own.
 *
 * - Props that matter: `variant` (`body`, `meta`, `caption`, `label`, `value`, `strong`, `numeral`
 *   for a big place figure in the display face); `tone`, `weight`, `size` (`size="inherit"` for a
 *   name inside a larger line, `size="headline"` with `variant="display"` for the one big figure a
 *   card leads with, such as a price); `truncate`, with the whole text on hover; `align`; `numeric` for
 *   figures that line up; `measure="reading"` for an intro paragraph; `as` (`span` by default,
 *   `p`, `div`); `asChild` styles a `dt` in place. The header's brand type is a `Text` too:
 *   `wordmark`, `nav`, `displayLabel`, `display`, with the dark band's tones `onInverse` and
 *   `onInverseLabel`; `hoverTone` sets a link's hover colour.
 * - Don't: type font size, weight, case or text colour classes on a page
 *   (`rules:check:text-styles`). It takes no `className` or `style`, and it is words only: the
 *   space around it is a `Stack`'s, a `Row`'s or an `InlinePair`'s. Words that open a page are a
 *   `TextLink`.
 */
export function Text({
  align,
  as = "span",
  asChild = false,
  children,
  hoverTone,
  measure,
  numeric,
  setApart,
  size,
  title,
  tone,
  truncate,
  variant = "body",
  weight,
  ...props
}: TextProps) {
  const Element = asChild ? Slot : as;
  return (
    <Element
      data-tone={tone ?? undefined}
      className={cn(
        textVariants({
          align,
          hoverTone,
          measure,
          numeric,
          setApart,
          size: size ?? DEFAULT_SIZES[variant],
          tone: tone ?? DEFAULT_TONES[variant],
          truncate,
          variant,
          weight: weight ?? DEFAULT_WEIGHTS[variant],
        }),
      )}
      title={title ?? (truncate && typeof children === "string" ? children : undefined)}
      {...props}
    >
      {children}
    </Element>
  );
}
