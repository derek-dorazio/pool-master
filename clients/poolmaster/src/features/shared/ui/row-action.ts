import type { ApiWriteThatAsks, WriteRequest } from "@/lib/api-writes";
import { createElement, type ReactNode } from "react";
import { AskedQuestion } from "./modal-templates";
import { useAskedWrite, type ButtonAction } from "./use-asked-write";

/**
 * A row's run as the menu sees it, whatever the write's own types: its press, where its write
 * stands (busy with its own run, or held by another piece's run of the same group), and its
 * question drawn.
 */
export type RowRun = { asksFirst: boolean; canPress: () => boolean; isBusy: boolean; isHeld: boolean; press: () => void; question: ReactNode };

/**
 * The write a row runs, as `writingRow` made it: the row's own hook, with the write's types kept
 * inside. Opaque to a page, which cannot put one together itself.
 */
export class RowWrite {
  readonly #useRun: (options: { onRunEnd: () => void; testId: string | undefined }) => RowRun;

  constructor(useRun: (options: { onRunEnd: () => void; testId: string | undefined }) => RowRun) {
    this.#useRun = useRun;
  }

  /** For `RowActionsMenu` alone: everything around the row's press. */
  useRun(options: { onRunEnd: () => void; testId: string | undefined }): RowRun {
    return this.#useRun(options);
  }
}

type RowLine = {
  label: string;
  testId?: string;
  /** `danger` for a choice that removes or ends something; it asks before it acts. */
  tone?: "default" | "danger";
};

/** One quick action: something done or opened from the list without leaving it first. */
export type RowAction = RowLine & (
  | { onSelect: () => void; to?: never; runs?: never }
  | { to: string; onSelect?: never; runs?: never }
  /** Made with `writingRow`. */
  | { runs: RowWrite; onSelect?: never; to?: never }
);

/**
 * A `RowActionsMenu` row that runs a write: the same `action` a `Button` takes, and the row then
 * owns everything around the press exactly as the button does. A write that asks closes the menu
 * and opens its question, and the keyboard's place goes back to the "⋯" when the question
 * closes. A write that does not ask keeps the menu open with the row busy until the API answers,
 * then closes it; how it went shows in the app-level message.
 *
 * A `danger` row (Delete, Remove, Cancel invite) takes only a write that asks, by type.
 */
export function writingRow<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
  row:
    | (RowLine & { tone: "danger"; action: ButtonAction<TAnswer, TRequest, TShown> & { write: ApiWriteThatAsks<TAnswer, TRequest, TShown> } })
    | (RowLine & { tone?: "default"; action: ButtonAction<TAnswer, TRequest, TShown> }),
): RowAction {
  const { action, ...line } = row;
  return {
    ...line,
    runs: new RowWrite(function useRowRun(options) {
      const { question, ...run } = useAskedWrite(action, options);
      return { ...run, question: question === null ? null : createElement(AskedQuestion<TRequest, TShown>, question) };
    }),
  };
}
