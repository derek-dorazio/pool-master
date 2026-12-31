import { cva } from "class-variance-authority";
import type { ReactNode } from "react";

const plainListVariants = cva("text-sm", {
  variants: {
    dense: { true: "space-y-1", false: "space-y-2" },
    marker: {
      bullet: "list-disc pl-5",
      number: "list-decimal pl-5",
      none: "list-none",
    },
  },
});

type PlainListProps = {
  /** Lines 4px apart instead of 8px, for short lines in a card. */
  dense?: boolean;
  /** The lines, in order. A line may carry emphasis or a text link, never a button or a control. */
  items: readonly ReactNode[];
  /** `number` when the order matters, `none` for a list of names. */
  marker?: "bullet" | "none" | "number";
  testId?: string;
};

/**
 * Two to about eight plain lines: rules, what a change will do, findings in a dialog. It takes the
 * colour of the text around it, so it reads right in a `Notice` or on a navy panel, and draws
 * nothing when there are no lines. Lines with a label and a value are a `FactList`, met or not met
 * a `CheckList`, a page's own steps `NumberedSteps`, lines that open or act `SectionRows`, and
 * records that can grow without limit a `SimpleTable` or a `DataGrid`.
 *
 * - Use when: two to about eight lines: rules, what a change will do, findings in a dialog.
 * - Don't use when: each line has a label and a value (`FactList`), is met or not met
 *   (`CheckList`), or opens or acts (`SectionRows`); the steps are what the page is about
 *   (`NumberedSteps`); the lines are records that can grow without limit (`SimpleTable`,
 *   `DataGrid`); or there is one line (`Text`).
 * - Props that matter: `items`, one line each, never holding a button; `marker` (`bullet`,
 *   `number`, `none`); `dense` for lines 4px apart instead of 8px. No lines draws nothing.
 */
export function PlainList({ dense = false, items, marker = "bullet", testId }: PlainListProps) {
  if (items.length === 0) {
    return null;
  }
  const Tag = marker === "number" ? "ol" : "ul";
  return (
    // Safari's VoiceOver stops calling an unmarked list a list unless its role is written out.
    <Tag className={plainListVariants({ dense, marker })} data-testid={testId} role={marker === "none" ? "list" : undefined}>
      {items.map((item, index) => <li key={index}>{item}</li>)}
    </Tag>
  );
}
