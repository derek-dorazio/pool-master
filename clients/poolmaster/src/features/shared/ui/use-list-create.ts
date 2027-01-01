import { useState, type ReactNode } from "react";
import type { ActionData } from "./action-data";
import { actionOf } from "./action-of";
import type { StatedRefusal } from "./refusal";

/** The list's one Create button: to a page, or opening a form dialog. */
export type ListCreate = { label: string; /** Why the API says nothing can be created now. */ refusal?: StatedRefusal | null } & (
  | { to: string; dialog?: never }
  | { dialog: (close: () => void) => ReactNode; to?: never }
);

/**
 * A list's Create as the action its header or title bar draws, first because it is what the list is
 * for, and the form dialog it opens. For `ListPage` and `ListSection` only.
 */
export function useListCreate(create: ListCreate | undefined, testId: string): { actions: ActionData[]; dialog: ReactNode } {
  const [isOpen, setIsOpen] = useState(false);
  if (create === undefined) return { actions: [], dialog: null };
  const { dialog, label, refusal, to } = create;
  const place = to === undefined ? { opens: () => setIsOpen(true) } : { to };
  return {
    actions: [actionOf.create({ label, testId: `${testId}-create`, refusal, ...place })],
    dialog: dialog && isOpen ? dialog(() => setIsOpen(false)) : null,
  };
}
