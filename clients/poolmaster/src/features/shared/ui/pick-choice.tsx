import { Check } from "lucide-react";
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { refusalWordsOf, useLatestRunOf, useSavedInPlaceOf, useSharedSaveOnPress, waitsWith, type ApiSaveOnPress, type WriteRefused, type WriteRequest } from "@/lib/api-writes";
import { BusySpinner } from "./button";
import { buttonVariants } from "./button-variants";
import { cn } from "./class-names";
import { SavedLine } from "./saved-line";
import { Text } from "./text";
import { useRefusalMessage } from "./use-refusal-message";

/**
 * What a press on a choice sends: the write's definition, the request for the state the choice
 * is going to, and the choice's name. Shaped like `Button`'s `action`.
 */
export type PickAction<TAnswer, TRequest> = {
  /** An `apiSaveOnPress` definition. Choices whose definitions wait for each other (`writesThatWait`) are one group. */
  write: ApiSaveOnPress<TAnswer, TRequest>;
  request: TRequest;
  /** The choice's name ("Chiefs", "Scottie Scheffler", "Box B4"): in the message when the press is refused. */
  label: string;
  /**
   * The words a refusal code's own sentence needs that only the screen's sport gives (its word
   * for a game), and the screen's wording of a code. Display values only.
   */
  refused?: WriteRefused;
};

/** How many of a set's choices can be chosen: `one` (each press replaces the last) or `several` (each press adds or takes away). */
type Selects = "one" | "several";

type PickChoiceSetState = {
  selects: Selects;
  /** The choice of this set whose press is on its way, and whether it is going to chosen. Null once that run is over, saved or refused: what the choices then show is what the API says. */
  going: { id: string; toChosen: boolean } | null;
  setGoing: (going: { id: string; toChosen: boolean } | null) => void;
};

const PickChoiceSetContext = createContext<PickChoiceSetState | null>(null);

const ARROW_STEPS: Partial<Record<string, number>> = { ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1 };

/** Arrow keys move between a set's choices without choosing: a choice is a save, so only a press (Space, Enter, a tap) makes one. */
function moveBetweenChoices(event: KeyboardEvent<HTMLElement>) {
  const step = ARROW_STEPS[event.key];
  if (step === undefined) return;
  const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-pick-choice]"));
  // On a board, up and down keep to the cell's own column; left and right run through every cell.
  const column = event.key === "ArrowUp" || event.key === "ArrowDown" ? all.find((choice) => choice === document.activeElement)?.dataset["column"] : undefined;
  const choices = column === undefined ? all : all.filter((choice) => choice.dataset["column"] === column);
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
 * `one`: a radio group. While a newly pressed choice saves, the one chosen before shows as no
 * longer chosen; the set does that, never the page. `several`: a group of pressed buttons.
 */
export function PickChoiceSet({ children, label, selects, testId }: {
  children: ReactNode;
  /** What is being chosen, such as "Bills at Chiefs". */
  label: string;
  selects: Selects;
  testId?: string;
}) {
  const [going, setGoing] = useState<PickChoiceSetState["going"]>(null);
  const state = useMemo(() => ({ going, selects, setGoing }), [going, selects]);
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

/**
 * A choice that is one small cell of a board (a squares box): it fills the cell, which draws its
 * own look around it, and its spinner takes the place of its content while it saves. It has no
 * room for words, so it is spoken by `name`, and it takes no `unavailable`: a cell that cannot be
 * pressed is not a choice.
 */
type PickChoiceCell = {
  /** What it is and what a press does, in full ("Row 5, column 8: empty. Tap to claim."). */
  name: string;
  /** Its column on the board, which up and down arrows keep to. */
  column: number;
  /** What the cell shows of itself, as marks (`data-mine`) for whatever finds it on the page. */
  isLinked: boolean;
  isMine: boolean;
  isNow: boolean;
  isWon: boolean;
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
 *   press on it is ignored.
 * - While it saves, every other choice whose write waits with its own is held, and so is the
 *   Submit named in the same group.
 * - Saved, the group's one `PicksSavedLine` says "Saved" until the next press. No toast, unless
 *   the write's `toastWhen` answers one.
 * - Refused, it goes back and says its name and why in the app-level message, which stays until
 *   dismissed or until the next run of any write in the group (another press, the Submit).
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

/** A board's cell as a pick choice. For `BoardCell` alone, so it is not exported from the shared layer: a page gives `BoardCell` a `pick`. */
export function CellPickChoice<TAnswer, TRequest extends WriteRequest>({ cell, children, isChosen, pick, testId }: {
  cell: PickChoiceCell;
  children: ReactNode;
  isChosen: boolean;
  pick: PickAction<TAnswer, TRequest>;
  testId: string;
}) {
  return <SavingPickChoice cell={cell} isChosen={isChosen} pick={pick} testId={testId}>{children}</SavingPickChoice>;
}

function SavingPickChoice<TAnswer, TRequest extends WriteRequest>({ cell, children, isChosen, pick, testId, unavailable }: PickChoiceLook & { cell?: PickChoiceCell; pick: PickAction<TAnswer, TRequest> }) {
  const set = useSet();
  const id = useId();
  const write = useSharedSaveOnPress(pick.write);
  const refusalMessage = useRefusalMessage(waitsWith(pick.write));

  const press = async () => {
    if (write.isAnyRunning() || !write.isFor(pick.write)) return;
    refusalMessage.clear();
    set.setGoing({ id, toChosen: !isChosen });
    // The name is the pressed choice's own, held for the run: a refusal's re-read may have taken the row away.
    const { label, refused } = pick;
    const outcome = await write.run(pick.request);
    if (outcome.saved) return;
    // Back at once, though the write may still be reading again what the refusal made stale.
    set.setGoing(null);
    refusalMessage.show(refused === undefined ? outcome.refusal : refusalWordsOf(pick.write, outcome.error, refused), label, latestRunSeen.current);
  };

  // The next run of any write in the group takes the last refusal away: another choice's press,
  // the Submit, a save from elsewhere on the page. The message is kept with the run it is about,
  // so a choice first drawn while that run is still reading again leaves it standing.
  const latestRun = useLatestRunOf(pick.write);
  const latestRunSeen = useRef(latestRun);
  useEffect(() => {
    latestRunSeen.current = latestRun;
    refusalMessage.clearOlderThan(latestRun);
  }, [latestRun, refusalMessage]);

  // The set shows where a press is going only while that press's own run is on its way. Once it
  // has landed the set forgets it, so a pick a later read changes is never hidden by an old press
  // while something else in the group saves.
  const { going, setGoing } = set;
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !write.isPending && going?.id === id) setGoing(null);
    wasPending.current = write.isPending;
  }, [going, id, setGoing, write.isPending]);

  const isGoing = write.isPending && set.going?.id === id;
  // In a set that takes one, the choice made before gives way as soon as another is pressed.
  const givesWay = set.selects === "one" && write.isHeld && set.going !== null && set.going.id !== id;
  return (
    <PickChoiceSurface
      cell={cell}
      isBusy={write.isPending}
      isChosen={isGoing ? set.going?.toChosen === true : isChosen && !givesWay}
      isHeld={write.isHeld}
      onPress={() => void press()}
      testId={testId}
      unavailable={unavailable}
    >
      {children}
    </PickChoiceSurface>
  );
}

/** The surface as drawn. Busy, held or unavailable, it ignores a press by `aria-disabled`, never the native `disabled`, so the keyboard keeps its place on it. */
function PickChoiceSurface({ cell, children, isBusy = false, isChosen, isHeld = false, onPress, testId, unavailable }: PickChoiceLook & { cell?: PickChoiceCell; isBusy?: boolean; isHeld?: boolean; onPress: () => void }) {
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
      aria-label={cell?.name}
      className={cell === undefined
        // On a phone a press lands within 44px (`rules/ux-rules.md` §3).
        ? cn(buttonVariants({ layout: "row", size: "sm", variant: isChosen ? "subtle" : "secondary" }), "max-sm:min-h-11")
        // A board fits a phone whole, so its cells are smaller than that. A cell being claimed is shaded as the viewer's own will be.
        : cn(buttonVariants({ size: "cell", variant: "ghost" }), isBusy && isChosen && "bg-selected/15")}
      data-column={cell?.column}
      data-held={isHeld || undefined}
      data-linked={cell?.isLinked || undefined}
      data-mine={cell?.isMine || undefined}
      data-now={cell?.isNow || undefined}
      data-pick-choice=""
      data-testid={testId}
      data-unavailable={isUnavailable || undefined}
      data-winner={cell?.isWon || undefined}
      onClick={ignoresPress ? undefined : onPress}
      role={selects === "one" ? "radio" : undefined}
      type="button"
    >
      {cell === undefined ? <span className="min-w-0 flex-1">{children}</span> : isBusy ? null : children}
      {isBusy ? <BusySpinner testId="pick-choice-busy-spinner" /> : isChosen && cell === undefined ? <Check aria-hidden="true" data-testid="pick-choice-chosen-mark" size={16} /> : null}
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
