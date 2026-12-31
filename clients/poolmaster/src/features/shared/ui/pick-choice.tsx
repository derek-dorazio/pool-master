import { Check } from "lucide-react";
import { createContext, useContext, useId, useMemo, type KeyboardEvent, type ReactNode } from "react";
import { useSavedInPlaceOf, type ApiSaveOnPress, type WriteRequest } from "@/lib/api-writes";
import { BusySpinner } from "./button";
import { buttonVariants } from "./button-variants";
import { cn } from "./class-names";
import { hasQueuedPresses, isChoiceQueued, queuePress } from "./pick-queue";
import { SavedLine } from "./saved-line";
import { Text } from "./text";
import { usePickSave, type PickAction } from "./use-pick-save";

export type { PickAction } from "./use-pick-save";

/** How many of a set's choices can be chosen: `one` (each press replaces the last) or `several` (each press adds or takes away). */
type Selects = "one" | "several";

type PickChoiceSetState = {
  selects: Selects;
  /** The set's own name among the presses of its group that have not landed yet. */
  id: string;
};

const PickChoiceSetContext = createContext<PickChoiceSetState | null>(null);

const ARROW_STEPS: Partial<Record<string, number>> = { ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1 };

/** Arrow keys move between a set's choices without choosing: a choice is a save, so only a press (Space, Enter, a tap) makes one. */
function moveBetweenChoices(event: KeyboardEvent<HTMLElement>) {
  const step = ARROW_STEPS[event.key];
  if (step === undefined) return;
  const choices = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-pick-choice]"));
  const at = choices.findIndex((choice) => choice === document.activeElement);
  if (at < 0) return;
  event.preventDefault();
  choices.at((at + step + choices.length) % choices.length)?.focus();
}

/**
 * The choices one answer is made from: a game's two sides, a week's teams in a survivor pool, a
 * tier's golfers. It says how many can be chosen, which is a rule of the contest from the API's
 * answer, and names the set for a screen reader. Every `PickChoice` stands in one.
 *
 * `one`: a radio group. From the moment another choice is pressed until that press lands, the
 * one chosen before shows as no longer chosen; the set does that, never the page. `several`: a
 * group of pressed buttons.
 */
export function PickChoiceSet({ children, label, selects, testId }: {
  children: ReactNode;
  /** What is being chosen, such as "Bills at Chiefs". */
  label: string;
  selects: Selects;
  testId?: string;
}) {
  const id = useId();
  const state = useMemo(() => ({ id, selects }), [id, selects]);
  return (
    <div aria-label={label} data-testid={testId} onKeyDown={moveBetweenChoices} role={selects === "one" ? "radiogroup" : "group"}>
      <PickChoiceSetContext.Provider value={state}>{children}</PickChoiceSetContext.Provider>
    </div>
  );
}

function useSet(): PickChoiceSetState {
  const set = useContext(PickChoiceSetContext);
  if (set === null) throw new Error("A PickChoice stands inside a PickChoiceSet, which says how many of its choices can be chosen");
  return set;
}

type PickChoiceLook = {
  /** What is inside the choice: the drawing's own content (a team's name and spread, a golfer's line). */
  children: ReactNode;
  /** Whether it is the entry's choice, as the API last said. The choice itself shows where a press is going while it saves. */
  isChosen: boolean;
  /**
   * Why it cannot be pressed, in the words shown at its end ("Used · Week 11", "Tier full"): a
   * fact on the choice from the API, never one worked out from what else is chosen.
   */
  unavailable?: string;
  testId?: string;
};

export type PickChoiceProps<TAnswer = never, TRequest = never> = PickChoiceLook & (
  | { pick: PickAction<TAnswer, TRequest>; trial?: undefined }
  /** A choice that saves nothing: the commissioner's trial of a pick screen before the contest exists. `isHeld` while the trial's own read is on its way. */
  | { pick?: undefined; trial: { choose: () => void; isHeld: boolean } }
);

/**
 * The pick choice: one choice among an entry's picks that saves the moment it is pressed. It is
 * the one pressable surface of every pick screen; a drawing (a game's side, a player's row, a
 * board's box, a bracket game's team) supplies only what is inside it. Give it `pick` and it owns
 * everything around the press:
 *
 * - It shows where it is going at once, with a spinner, and keeps the keyboard's place. A second
 *   press on it before it lands is ignored.
 * - One save of its group is on its way at a time. A press on another choice meanwhile is taken,
 *   shows where it is going at once and is sent when the ones ahead have landed, in the order
 *   pressed: the picks of an entry depend on each other, so they are never saved side by side.
 *   The Submit named in the same group waits until every press has landed.
 * - While any other write of the group is on its way (the Submit, a save from the card), every
 *   choice is held and takes no press.
 * - Saved, the group's one `PicksSavedLine` says "Saved" once the last press has landed, until
 *   the next press. No toast, unless the write's `toastWhen` answers one.
 * - Refused, it goes back and says its name and why in the app-level message, which stays until
 *   dismissed or until the next run of any write in the group (another press, the Submit). The
 *   presses waiting behind it go back with it and say nothing: they were made on a state that
 *   did not happen.
 * - `unavailable`: it cannot be pressed, and says why at its end.
 *
 * Use it for: a choice that is the person's answer in a contest and saves on the press.
 *
 * Do not use it for: a value saved with a form (a radio or checkbox field); a setting that is on
 * or off (`Switch`); something that happens once (`Button` given its action); what the page
 * shows (`ViewFilter`, `FilterPicker`); a choice that can no longer change (`LockedChoice`).
 */
export function PickChoice<TAnswer = never, TRequest extends WriteRequest = never>(props: PickChoiceProps<TAnswer, TRequest>) {
  const { children, isChosen, pick, testId, trial, unavailable } = props;
  if (pick !== undefined) return <SavingPickChoice isChosen={isChosen} pick={pick} testId={testId} unavailable={unavailable}>{children}</SavingPickChoice>;
  return <PickChoiceSurface isChosen={isChosen} isHeld={trial.isHeld} onPress={trial.choose} testId={testId} unavailable={unavailable}>{children}</PickChoiceSurface>;
}

function SavingPickChoice<TAnswer, TRequest extends WriteRequest>({ children, isChosen, pick, testId, unavailable }: PickChoiceLook & { pick: PickAction<TAnswer, TRequest> }) {
  const set = useSet();
  const id = useId();
  const save = usePickSave(pick);
  const { group, queued } = save;

  // Where this choice is going: its own press not yet landed, or, in a set that takes one, the
  // last press on another choice of the set, which this one gives way to at once.
  const own = queued.find((press) => press.choice === id);
  const lastInSet = queued.filter((press) => press.set === set.id).at(-1);
  const givesWay = set.selects === "one" && lastInSet !== undefined && lastInSet.choice !== id;
  const shownChosen = givesWay ? false : own === undefined ? isChosen : own.toChosen;

  // A write of the group that is no press of a choice is on its way (the Submit, a save from the
  // card, a refused pick reading the picks again): the choices wait for it, as a Submit waits for them.
  const isHeld = save.isGroupBusy && queued.length === 0;

  const press = () => {
    // A press on a choice already waiting is ignored. With presses on their way this one joins them; with none, it waits for any other write of the group.
    if (isChoiceQueued(group, id) || !save.isReady()) return;
    if (!hasQueuedPresses(group) && save.isAnyRunning()) return;
    save.clearRefusal();
    // The request and the name are the pressed choice's own, held until it is sent.
    const send = save.sendAs(pick);
    const { request } = pick;
    queuePress(group, { choice: id, set: set.id, toChosen: !shownChosen, send: () => send(request) });
  };

  return (
    <PickChoiceSurface
      isBusy={own !== undefined}
      isChosen={shownChosen}
      isHeld={isHeld}
      onPress={press}
      testId={testId}
      unavailable={unavailable}
    >
      {children}
    </PickChoiceSurface>
  );
}

/** The surface as drawn. Busy, held or unavailable, it ignores a press by `aria-disabled`, never the native `disabled`, so the keyboard keeps its place on it. */
function PickChoiceSurface({ children, isBusy = false, isChosen, isHeld = false, onPress, testId, unavailable }: PickChoiceLook & { isBusy?: boolean; isHeld?: boolean; onPress: () => void }) {
  const { selects } = useSet();
  const reasonId = useId();
  const isUnavailable = unavailable !== undefined;
  const showsReason = isUnavailable && !isChosen;
  const ignoresPress = isBusy || isHeld || isUnavailable || (selects === "one" && isChosen);
  return (
    <button
      aria-busy={isBusy || undefined}
      aria-checked={selects === "one" ? isChosen : undefined}
      aria-describedby={showsReason ? reasonId : undefined}
      // A chosen radio is not dimmed: pressing it again simply does nothing, as on any radio.
      aria-disabled={isBusy || isHeld || isUnavailable || undefined}
      aria-pressed={selects === "several" ? isChosen : undefined}
      className={cn(
        buttonVariants({ layout: "row", size: "sm", variant: isChosen ? "subtle" : "secondary" }),
        // On a phone a press lands within 44px (`rules/ux-rules.md` §3).
        "max-sm:min-h-11",
      )}
      data-held={isHeld || undefined}
      data-pick-choice=""
      data-testid={testId}
      data-unavailable={isUnavailable || undefined}
      onClick={ignoresPress ? undefined : onPress}
      role={selects === "one" ? "radio" : undefined}
      type="button"
    >
      <span className="min-w-0 flex-1">{children}</span>
      {isBusy ? <BusySpinner testId="pick-choice-busy-spinner" /> : isChosen ? <Check aria-hidden="true" data-testid="pick-choice-chosen-mark" size={16} /> : null}
      {showsReason ? <Text id={reasonId} tone="muted" variant="caption">{unavailable}</Text> : null}
    </button>
  );
}

/**
 * The one quiet "Saved" of a group of pick choices: give it any write of the group and put it
 * beside the choices (a section card's `trailing`). It shows after the last pick saved, from
 * whichever choice, clears when the next press starts and never follows a refusal.
 */
export function PicksSavedLine<TAnswer, TRequest extends WriteRequest>({ testId, write }: { testId?: string; write: ApiSaveOnPress<TAnswer, TRequest> }) {
  return <SavedLine savedInPlace={useSavedInPlaceOf(write)} testId={testId} />;
}
