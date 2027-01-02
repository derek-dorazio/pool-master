import { displayString } from "@poolmaster/contract/display-strings";
import { Fragment } from "react";
import { ActionData, isActionData, type ActionSlotValue } from "./action-data";
import { RowActionsMenu } from "./row-actions-menu";
import { useMediaQuery } from "./use-media-query";

/**
 * Where an action slot sits, which decides how its actions are drawn. A closed set the shared
 * pieces own: each piece names its own place, and a page never passes one.
 */
const PLACES = {
  /** A section row's end. */
  row: { size: "sm", mainIsPrimary: false, foldsSecondOnPhone: true },
  /** A section's title line. */
  title: { size: "sm", mainIsPrimary: false, foldsSecondOnPhone: false },
  /** A closed tile's own row, or a card's foot. */
  tile: { size: "sm", mainIsPrimary: false, foldsSecondOnPhone: false },
  /** Under a notice's words. */
  notice: { size: "sm", mainIsPrimary: false, foldsSecondOnPhone: false },
  /** A page header's end. */
  header: { size: "sm", mainIsPrimary: true, foldsSecondOnPhone: false },
  /** A hero tile's foot. */
  hero: { size: "sm", mainIsPrimary: true, foldsSecondOnPhone: false },
  /** Under an empty, failed or status message. */
  state: { size: "md", mainIsPrimary: true, foldsSecondOnPhone: false },
} as const;

export type ActionPlace = keyof typeof PLACES;

/** Tailwind's `sm` breakpoint: below it a row has room for one button beside its name. */
const ROOMY_QUERY = "(min-width: 640px)";

type ActionSlotProps = {
  /** As `actionOf` data, in order of importance: the first is the slot's main action. A node the page drew is the old form, drawn as given. */
  actions: ActionSlotValue;
  /** What the actions are about, where the piece has its name in words ("Big Dawgs"): the "⋯" then says so to a screen reader. */
  about?: string;
  place: ActionPlace;
  testId?: string;
};

/**
 * Draws a slot's actions, for the shared pieces that have an action slot. It decides everything
 * a page used to decide: the size, from the place; the order, the main action last and a
 * destructive one first, never the main one; and the fold. An action that is refused now keeps its place but is never drawn as the main one. Up to two actions are drawn as their standard buttons. More than two keep the main one
 * as a button and fold the rest into the "⋯" menu, and so does a row's second action on a
 * phone. A folded action is the same action: it asks, runs, says why it is refused and
 * reports as its button would.
 *
 * Internal to shared UI: a page gives a slot its `actionOf` data and never draws this itself.
 */
export function ActionSlot({ about, actions, place, testId }: ActionSlotProps) {
  const isRoomy = useMediaQuery(ROOMY_QUERY);
  if (!isActionData(actions)) return actions;
  const given = actions instanceof ActionData ? [actions] : actions;
  if (given.length === 0) return null;
  // A destructive action is never the main one: it goes after the others in importance, so it is drawn first, apart
  // from where the main action sits, and is the first to fold.
  const isDanger = (action: ActionData) => ActionData.drawnOf(action).tone === "danger";
  const list = [...given.filter((action) => !isDanger(action)), ...given.filter(isDanger)];
  const { foldsSecondOnPhone, mainIsPrimary, size } = PLACES[place];
  const drawnAsButtons = list.length > 2 || (list.length === 2 && foldsSecondOnPhone && !isRoomy) ? 1 : list.length;
  const buttons = list.slice(0, drawnAsButtons).map((action, index) => ({ drawn: ActionData.drawnOf(action), isMain: index === 0 && ActionData.drawnOf(action).refusal === null }));
  const folded = list.slice(drawnAsButtons);
  return (
    <>
      {/* The main action is listed first and drawn last, where a row of buttons ends. */}
      {buttons.reverse().map(({ drawn, isMain }) => (
        <Fragment key={`${drawn.label}-${drawn.testId ?? ""}`}>{drawn.button({ isMain: isMain && mainIsPrimary, size })}</Fragment>
      ))}
      {folded.length > 0 ? (
        <RowActionsMenu actions={folded} label={about === undefined ? displayString('page.shared.actionsMore') : displayString('page.shared.actionsMoreFor', { name: about })} testId={testId ? `${testId}-more` : undefined} />
      ) : null}
    </>
  );
}
