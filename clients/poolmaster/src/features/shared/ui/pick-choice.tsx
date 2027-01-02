import { Check } from "lucide-react";
import { createContext, useContext, useId, useMemo, type KeyboardEvent, type ReactNode } from "react";
import { useSavedInPlaceOf, type ApiSaveOnPress, type WriteRequest } from "@/lib/api-writes";
import { BusySpinner } from "./button";
import { buttonVariants } from "./button-variants";
import { cn } from "./class-names";
import { PickNumberSelect, SavingPickNumber, type PickNumber, type TrialPickNumber } from "./pick-number";
import type { StatedRefusal } from "./refusal";
import { SavedLine } from "./saved-line";
import { Text } from "./text";
import { usePickSave, type PickAction } from "./use-pick-save";

export type { PickAction } from "./use-pick-save";
export type { PickNumber, TrialPickNumber } from "./pick-number";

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
  // A choice a list has hidden (a name search that does not match it) is not on the arrows' path.
  const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-pick-choice]")).filter((choice) => choice.closest("[hidden]") === null);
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
 * `one`: a radio group. From the moment another choice is pressed until that press lands, the
 * one chosen before shows as no longer chosen; the set does that, never the page. A press in it
 * only ever chooses, so each choice's request is the one that chooses it. `several`: a group of
 * pressed buttons, where a press adds a choice or takes it away.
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
   * Why the API says it cannot be picked now, in the words shown at its end ("Used · Week 11"):
   * null for a choice that can be, and for one the entry holds and may give back.
   */
  refusal?: StatedRefusal | null;
  /**
   * How the surface is drawn. `button`, the default: a small bordered button with a tick at its
   * end (a game's side). `row`: one line of a list the person picks from, with a check box at its
   * start, a tint when chosen and no edge of its own, since the list rules its rows (a player's row).
   * `line`: a bracket game's team. The drawing inside is the whole line, edge included, so the
   * surface adds only the edge of the chosen one and, while it saves, the spinner over its end.
   */
  look?: "button" | "row" | "line";
  testId?: string;
};

/**
 * A choice that is one small cell of a board (a squares box): it fills the cell, which draws its
 * own look around it, and its spinner takes the place of its content while it saves. It has no
 * room for words, so it is spoken by `name`, and it takes no `refusal`: a cell that cannot be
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

export type PickChoiceProps<TAnswer = never, TRequest = never, TShown = undefined> = PickChoiceLook & (
  | {
    pick: PickAction<TAnswer, TRequest, TShown>;
    trial?: undefined;
    /** A number saved with the pick (a confidence pool's), drawn beside the choice while it is the one chosen. */
    number?: PickNumber<TRequest>;
  }
  /** A choice that saves nothing: the commissioner's trial of a pick screen before the contest exists. `isHeld` while the trial's own read is on its way. */
  | { pick?: undefined; trial: { choose: () => void; isHeld: boolean }; number?: TrialPickNumber }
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
 *   presses waiting behind it go back with it, since they were made on a state that did not
 *   happen, and the one message says how many were not saved either.
 * - `refusal`: the API says it cannot be picked now, and the choice says why at its end.
 * - `number`: a value saved with the pick stands beside the choice while it shows as chosen, so it
 *   moves with the pick. Changing it is a run of the same write, with the same refusal message,
 *   and it is held, never queued, while anything of the group is on its way. On a refused
 *   choice it shows and takes no change, since saving it would send the refused pick again.
 *
 * Use it for: a choice that is the person's answer in a contest and saves on the press.
 *
 * Do not use it for: a value saved with a form (a radio or checkbox field); a setting that is on
 * or off (`Switch`); something that happens once (`Button` given its action); what the page
 * shows (a list's `views`, `FilterPicker`); a choice that can no longer change (`LockedChoice`).
 *
 * - The request: in a set that takes `one` a press only ever chooses, so each choice's `request`
 *   is always the one that chooses it, also while it is the saved pick (the person may press
 *   another and come back before either lands). In a set that takes `several` it adds the choice
 *   or takes it away.
 * - The group: choices given the same write wait for each other. Writes that must also wait (a
 *   pick and its unpick, the Submit, the card's save) are named once, at module level, with
 *   `writesThatWait` in `lib/api-writes.ts`.
 * - Props that matter: `isChosen` and `refusal` (why it cannot be picked, shown at its end),
 *   both facts from the API's answer; `pick`. `trial` is for the setup preview alone, which saves
 *   nothing.
 * - Don't: call `useWrite` beside it, hold "which one is saving" or the chosen value on the page,
 *   draw its refusal, work out a reason from what else is chosen, or give a drawing a press
 *   of its own. A new drawing is a review question.
 */
export function PickChoice<TAnswer = never, TRequest extends WriteRequest = never, TShown = undefined>(props: PickChoiceProps<TAnswer, TRequest, TShown>) {
  const { children, isChosen, look, refusal, testId } = props;
  if (props.trial === undefined) return <SavingPickChoice isChosen={isChosen} look={look} number={props.number} pick={props.pick} refusal={refusal} testId={testId}>{children}</SavingPickChoice>;
  const { number, trial } = props;
  return (
    <WithNumber number={number && isChosen ? <PickNumberSelect isHeld={trial.isHeld || Boolean(refusal)} number={number} onChange={number.choose} /> : null} takesNumber={number !== undefined}>
      <PickChoiceSurface isChosen={isChosen} isHeld={trial.isHeld} look={look} onPress={trial.choose} refusal={refusal} testId={testId}>{children}</PickChoiceSurface>
    </WithNumber>
  );
}

/** The choice with its number beside it, the choice taking the rest of the row. The row is there before the number is, so the button keeps the keyboard's place when it becomes the chosen one. */
function WithNumber({ children, number, takesNumber }: { children: ReactNode; number: ReactNode; takesNumber: boolean }) {
  return takesNumber ? <div className="flex min-w-0 items-stretch gap-2">{children}{number}</div> : children;
}

/** A board's cell as a pick choice. For `BoardCell` alone, so it is not exported from the shared layer: a page gives `BoardCell` a `pick`. */
export function CellPickChoice<TAnswer, TRequest extends WriteRequest, TShown = undefined>({ cell, children, isChosen, pick, testId }: {
  cell: PickChoiceCell;
  children: ReactNode;
  isChosen: boolean;
  pick: PickAction<TAnswer, TRequest, TShown>;
  testId: string;
}) {
  return <SavingPickChoice cell={cell} isChosen={isChosen} pick={pick} testId={testId}>{children}</SavingPickChoice>;
}

function SavingPickChoice<TAnswer, TRequest extends WriteRequest, TShown>({ cell, children, isChosen, look, number, pick, refusal, testId }: PickChoiceLook & { cell?: PickChoiceCell; number?: PickNumber<TRequest>; pick: PickAction<TAnswer, TRequest, TShown> }) {
  const set = useSet();
  const save = usePickSave(pick);
  const { piece, queued } = save;

  // Where this choice is going: its own last press not yet landed, or, in a set that takes one,
  // the last press on another choice of the set, which this one gives way to at once.
  const own = queued.filter((press) => press.choice === piece).at(-1);
  const lastInSet = queued.filter((press) => press.set === set.id).at(-1);
  const givesWay = set.selects === "one" && lastInSet !== undefined && lastInSet.choice !== piece;
  const shownChosen = givesWay ? false : own === undefined ? isChosen : own.toChosen;

  // A write of the group that is no press of a choice is on its way (the Submit, a save from the
  // card, a refused pick reading the picks again): the choices wait for it, as a Submit waits for them.
  const isHeld = save.isGroupBusy && queued.length === 0;

  return (
    <WithNumber number={number && shownChosen ? <SavingPickNumber isHeld={Boolean(refusal)} number={number} pick={pick} /> : null} takesNumber={number !== undefined}>
      <PickChoiceSurface
        cell={cell}
        isBusy={own !== undefined && !givesWay}
        isChosen={shownChosen}
        isHeld={isHeld}
        look={look}
        // In a set that takes one a press only ever chooses; in one that takes several it goes to the other state.
        onPress={() => save.press(pick.request, { set, toChosen: set.selects === "one" ? true : !shownChosen })}
        refusal={refusal}
        testId={testId}
      >
        {children}
      </PickChoiceSurface>
    </WithNumber>
  );
}

/** What a board's cell holds: its own marks, or the spinner in their place while it is being claimed. */
function CellMarks({ children, isBusy }: { children: ReactNode; isBusy: boolean }) {
  return isBusy ? <BusySpinner testId="pick-choice-busy-spinner" /> : children;
}

/** The surface as drawn. Busy, held or refused, it ignores a press by `aria-disabled`, never the native `disabled`, so the keyboard keeps its place on it. */
function PickChoiceSurface({ cell, children, isBusy = false, isChosen, isHeld = false, look = "button", onPress, refusal, testId }: PickChoiceLook & { cell?: PickChoiceCell; isBusy?: boolean; isHeld?: boolean; onPress: () => void }) {
  const { selects } = useSet();
  const reasonId = useId();
  const isRefused = Boolean(refusal);
  const ignoresPress = isBusy || isHeld || isRefused || (selects === "one" && isChosen);
  return (
    <button
      aria-busy={isBusy || undefined}
      aria-checked={selects === "one" ? isChosen : undefined}
      aria-describedby={isRefused ? reasonId : undefined}
      // A chosen radio is not dimmed: pressing it again simply does nothing, as on any radio.
      aria-disabled={isBusy || isHeld || isRefused || undefined}
      aria-pressed={selects === "several" ? isChosen : undefined}
      aria-label={cell?.name}
      className={cell !== undefined
        // A board fits a phone whole, so its cells are smaller than a 44px press. A cell being claimed is shaded as the viewer's own will be.
        ? cn(buttonVariants({ size: "cell", variant: "ghost" }), isBusy && isChosen && "bg-selected/15")
        : look === "line"
          // A bracket line is as high as the line drawn inside it: short on a computer, so a whole region fits a screen, and a full tap target on a phone.
          ? cn(buttonVariants({ size: "xs", variant: "ghost" }), "relative h-auto w-full whitespace-normal p-0 text-left font-normal normal-case tracking-normal",
              // The chosen edge is drawn over the line, inside its own box, so a box that scrolls its bracket never cuts it.
              isChosen && "font-semibold after:pointer-events-none after:absolute after:inset-0 after:rounded-md after:border-2 after:border-selected after:content-['']",
              // A refused line says why inside itself, in muted text, so it is not dimmed: the words stay readable.
              isRefused && "aria-disabled:opacity-100")
        : look === "row"
          // 48px: ten rows to a phone screen, each still a full tap target.
          ? cn(buttonVariants({ layout: "row", size: "md", variant: "ghost" }), "gap-3 rounded-none px-3 font-medium focus-ring-inset", isChosen && "bg-primary/10 hover:bg-primary/15")
          // On a phone a press lands within 44px (`rules/ux-rules.md` §3).
          : cn(buttonVariants({ layout: "row", size: "sm", variant: isChosen ? "subtle" : "secondary" }), "max-sm:min-h-11")}
      data-column={cell?.column}
      data-held={isHeld || undefined}
      data-linked={cell?.isLinked || undefined}
      data-mine={cell?.isMine || undefined}
      data-now={cell?.isNow || undefined}
      data-pick-choice=""
      data-testid={testId}
      data-refused={isRefused || undefined}
      data-winner={cell?.isWon || undefined}
      onClick={ignoresPress ? undefined : onPress}
      role={selects === "one" ? "radio" : undefined}
      type="button"
    >
      {cell !== undefined ? <CellMarks isBusy={isBusy}>{children}</CellMarks> : (
        <>
          {look === "row" ? (
            // The row's check box: a drawing of the button's own pressed state, with the spinner in its place while it saves.
            <span aria-hidden="true" data-testid="pick-choice-box" className={cn("flex size-5 flex-none items-center justify-center rounded border", isBusy ? "border-transparent" : isChosen ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background")}>
              {isBusy ? <BusySpinner testId="pick-choice-busy-spinner" /> : isChosen ? <Check data-testid="pick-choice-chosen-mark" size={14} /> : null}
            </span>
          ) : null}
          <span className="min-w-0 flex-1">{children}</span>
          {look === "line"
            // The line has no room beside it in a bracket's column, so its spinner stands over its end; its ring is its chosen mark.
            ? isBusy ? <span className="absolute inset-y-0 end-1 flex items-center rounded bg-card px-0.5"><BusySpinner testId="pick-choice-busy-spinner" /></span> : null
            : look === "row" ? null : isBusy ? <BusySpinner testId="pick-choice-busy-spinner" /> : isChosen ? <Check aria-hidden="true" data-testid="pick-choice-chosen-mark" size={16} /> : null}
        </>
      )}
      {/* A row has no room at its end, which its facts take: the drawing shows the reason in its own line, and here it is only spoken. */}
      {refusal ? look !== "button" ? <span className="sr-only" id={reasonId}>{refusal.words}</span> : <Text id={reasonId} tone="muted" variant="caption">{refusal.words}</Text> : null}
    </button>
  );
}

/**
 * The one quiet "Saved" of a group of pick choices: give it any write of the group and put it
 * beside the choices (a section card's `trailing`). It shows after the last pick saved, from
 * whichever choice, clears when the next press starts and never follows a refusal.
 */
export function PicksSavedLine<TAnswer, TRequest extends WriteRequest, TShown = undefined>({ testId, write }: { testId?: string; write: ApiSaveOnPress<TAnswer, TRequest, TShown> }) {
  return <SavedLine savedInPlace={useSavedInPlaceOf(write)} testId={testId} />;
}
