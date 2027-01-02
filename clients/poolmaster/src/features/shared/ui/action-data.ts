import type { ReactElement, ReactNode } from "react";
import type { LinkProps } from "react-router";
import type { ApiAction } from "@/lib/api-action";
import type { StatedRefusal } from "./refusal";

/** How the piece that draws an action as a button wants it: the size its place gives, and whether it is drawn as the place's main action. */
export type ActionLook = { isMain: boolean; size: "sm" | "md" };

/** A writing action's press, and where its write stands, as its run hands them to the menu that holds it. */
export type ActionRun = { asksFirst: boolean; canPress: () => boolean; isBusy: boolean; isHeld: boolean; press: () => void };

/** How a folded action behaves as a menu's row: a link, a press, or a write the menu's runner holds. */
export type ActionInMenu =
  | { to: LinkProps["to"]; state?: unknown }
  | { onSelect: () => void }
  /**
   * Everything around the press of a row that runs a write, with its question drawn: a hook the
   * menu's one runner component per row calls, so the write's own types stay inside it.
   */
  | { useRun: (options: { onRunEnd: () => void }) => ActionRun & { question: ReactNode } };

/** One action as the pieces that draw it see it, whatever its write's own types. */
export type DrawnAction = {
  /** What it is called: a menu row's words, and its button's unless `words` is given. */
  label: string;
  /** Its button's words, where those on the button are fewer than `label`: "+ Create" for "Create a Survivor contest". */
  words?: string;
  /** For what opens in place: whether it is open now, which its button says. */
  isOpen?: boolean;
  testId: string | undefined;
  /** Drawn as `data-action`, on its button and on its row in a menu. */
  apiAction: ApiAction | undefined;
  tone: "default" | "danger";
  /** Why it cannot be pressed now, or null; the piece shows the reason, as a button or as a menu's row. */
  refusal: StatedRefusal | null;
  /** The action as its standard button. */
  button: (look: ActionLook) => ReactElement;
  menu: ActionInMenu;
};

/**
 * One action a shared piece draws in a slot: a section row's `actions`, a page header's, a
 * notice's, a "⋯" row menu's. Made only by `actionOf`, which names the standard button each one
 * is, so a page says what the action is and where it goes, and never a look, a size or a
 * handler that writes. Opaque to a page.
 */
export class ActionData {
  readonly #drawn: DrawnAction;

  constructor(drawn: DrawnAction) {
    this.#drawn = drawn;
  }

  /** For the shared pieces that draw an action (`ActionSlot`, `RowActionsMenu`) alone. */
  static drawnOf(action: ActionData): DrawnAction {
    return action.#drawn;
  }
}

/** What an action slot takes while its old form stands: a node the page drew, or actions as data. */
export type ActionSlotValue = ReactNode | ActionData | readonly ActionData[];

/** The same for a slot that holds one action. */
export type OneActionSlotValue = ReactNode | ActionData;

/** Whether a slot was given actions as data, not something the page drew. An empty list counts: it draws nothing either way. */
export function isActionData(value: unknown): value is ActionData | readonly ActionData[] {
  if (value instanceof ActionData) return true;
  return Array.isArray(value) && value.every((item) => item instanceof ActionData);
}

/** Whether a slot has anything to draw, in either form. */
export function hasActions(value: ActionSlotValue): boolean {
  return Boolean(value) && !(Array.isArray(value) && value.length === 0);
}
