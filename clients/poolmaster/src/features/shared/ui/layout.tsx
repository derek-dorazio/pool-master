import { cva } from "class-variance-authority";
import type { ReactNode } from "react";

/**
 * The layout pieces (#4237): the space between things, by name. A page picks a gap and never
 * types a spacing, flex or grid class, and none of the four takes a `className` or a `style`.
 */

const stackVariants = cva("", {
  variants: {
    gap: {
      tight: "space-y-2",
      normal: "space-y-4",
      section: "space-y-6",
    },
  },
});

type StackProps = {
  /** The element: `ul` or `ol` when the children are list items, `section` for a part of a page. */
  as?: "div" | "ol" | "section" | "ul";
  children: ReactNode;
  /** 8px between lines that belong together, 16px between blocks, 24px between a page's sections. */
  gap?: "normal" | "section" | "tight";
  testId?: string;
};

/**
 * Things one under another with an even gap: a page's sections, or the blocks inside a dialog or
 * a tile. Inside a `SectionCard` use `SectionRows` or `SectionStack`, whose blocks are divided by
 * a line; a form lays out its own fields.
 *
 * - Use when: spacing a page's sections, or the blocks inside a dialog or a tile.
 * - Don't use when: you are inside a `SectionCard` (`SectionRows` or `SectionStack`, whose blocks
 *   are divided by a line), or spacing a form's fields (the form lays them out).
 * - Props that matter: `gap` (`tight` 8px, `normal` 16px and the default, `section` 24px); `as`
 *   (`section`, or `ul` / `ol` when the children are list items).
 */
export function Stack({ as: Tag = "div", children, gap = "normal", testId }: StackProps) {
  return <Tag className={stackVariants({ gap })} data-testid={testId}>{children}</Tag>;
}

const rowVariants = cva("flex flex-wrap", {
  variants: {
    align: {
      start: "items-start",
      center: "items-center",
      end: "items-end",
      baseline: "items-baseline",
    },
    gap: {
      tight: "gap-2",
      normal: "gap-3",
    },
    justify: {
      start: "",
      end: "justify-end",
      between: "justify-between",
    },
    onPhone: {
      wrap: "",
      stack: "max-sm:flex-col max-sm:items-stretch",
    },
  },
});

type RowProps = {
  /** How the children line up with each other, top to bottom. */
  align?: "baseline" | "center" | "end" | "start";
  children: ReactNode;
  /** 8px for chips and buttons, 12px for larger pieces. */
  gap?: "normal" | "tight";
  /** Where the children sit along the row: at its start, at its end, or pushed apart. */
  justify?: "between" | "end" | "start";
  /** On a phone, wrap onto the next line, or `stack` with each child the full width. */
  onPhone?: "stack" | "wrap";
  testId?: string;
};

/**
 * Things side by side that wrap when they run out of room: chips, or a card's actions. A dialog's
 * or form's Save and Cancel are placed by its frame, a field's button by the form, and a label
 * beside its value is a `FactList` or a `SectionRow`.
 *
 * - Use when: a line of chips, or a card's actions.
 * - Don't use when: it is a dialog's or form's Save and Cancel (the frame places them), a field
 *   beside its button (a field is full width, so the button drops under it: inside a form the form
 *   lays them out, and anywhere else raise it as a piece of its own), or a label beside its value
 *   (`FactList`, `SectionRow`).
 * - Props that matter: `gap` (`tight` 8px and the default, `normal` 12px); `align`; `justify`
 *   (`between` pushes the two ends apart); `onPhone="stack"` puts each child on its own full-width
 *   line on a phone.
 */
export function Row({ align = "center", children, gap = "tight", justify = "start", onPhone = "wrap", testId }: RowProps) {
  return <div className={rowVariants({ align, gap, justify, onPhone })} data-testid={testId}>{children}</div>;
}

const gridVariants = cva("grid grid-cols-1", {
  variants: {
    columns: {
      2: "sm:grid-cols-2",
      3: "sm:grid-cols-2 lg:grid-cols-3",
    },
    gap: {
      tight: "gap-2",
      normal: "gap-4",
    },
  },
});

type GridProps = {
  children: ReactNode;
  /** `2` is one column on a phone and two above it; `3` is one, then two, then three on a laptop. */
  columns?: 2 | 3;
  /** 8px between small tiles, 16px between cards. */
  gap?: "normal" | "tight";
  testId?: string;
};

/**
 * Tiles or cards of equal weight in equal columns that collapse on a phone. A page's headline
 * numbers are a `MetricGrid`, and a table of data is a `SimpleTable` or a `DataGrid`.
 *
 * - Use when: tiles or cards of equal weight.
 * - Don't use when: they are headline numbers (`MetricGrid`, which keeps its own columns) or a
 *   table of data (`SimpleTable`, `DataGrid`). Unequal columns, such as a side panel, are the page
 *   frame's: raise it.
 * - Props that matter: `columns` (`2`, or `3`, which passes through two); `gap` (`tight` 8px,
 *   `normal` 16px and the default).
 */
export function Grid({ children, columns = 2, gap = "normal", testId }: GridProps) {
  return <div className={gridVariants({ columns, gap })} data-testid={testId}>{children}</div>;
}

type InlinePairProps = {
  children: ReactNode;
  testId?: string;
};

/**
 * A small thing beside the words it belongs to, never parted by a line break: an icon and its
 * words, a value and its marker, a name and its (?). It sits inside a line, a cell or a title. A
 * run of things that may wrap is a `Row`. Its 6px is the pair's own space, not a fourth gap.
 *
 * - Use when: an icon and its words, a value and its marker, or a name and its (?), inside a line,
 *   a cell or a title.
 * - Don't use when: the things may wrap apart (`Row`), or the badge belongs to a row, a header or
 *   a section title, which have a place for it (`nameAddon`, `status`, `trailing`).
 */
export function InlinePair({ children, testId }: InlinePairProps) {
  return <span className="inline-flex items-center gap-1.5" data-testid={testId}>{children}</span>;
}
