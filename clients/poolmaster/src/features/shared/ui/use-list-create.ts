import { useState, type ReactNode } from "react";
import type { ActionData } from "./action-data";
import { actionOf } from "./action-of";

/** The list's one Create button: to a page, or opening a form dialog. */
export type ListCreate = { label: string; unavailable?: string } & (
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
  const { dialog, label, to, unavailable } = create;
  const place = to === undefined ? { opens: () => setIsOpen(true) } : { to };
  return {
    actions: [actionOf.create({ label, testId: `${testId}-create`, unavailable, ...place })],
    dialog: dialog && isOpen ? dialog(() => setIsOpen(false)) : null,
  };
}
