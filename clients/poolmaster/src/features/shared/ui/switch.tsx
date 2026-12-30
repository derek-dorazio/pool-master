import { useMutationState, useQueryClient, type Mutation } from "@tanstack/react-query";
import { useState } from "react";
import { useWrite, type ApiSaveOnPress, type WriteRequest } from "@/lib/api-writes";
import { BusySpinner } from "./button";
import { cn } from "./class-names";
import { SavedLine } from "./saved-line";
import { useRefusalMessage } from "./use-refusal-message";

/**
 * What a flip sends: the write's definition, and the request for the value it is flipped to.
 * Switches given the same definition are one group: while one saves, the others wait.
 */
export type SwitchAction<TAnswer, TRequest> = {
  /** An `apiSaveOnPress` definition, so a flip says "Saved" beside itself and never in a toast. */
  write: ApiSaveOnPress<TAnswer, TRequest>;
  request: (next: boolean) => TRequest;
};

type SwitchLook = {
  /** Whether the setting is on, as the API last said. The switch itself shows where a flip is going while it saves. */
  checked: boolean;
  /** What it turns on, for a screen reader, such as "Contest updates". */
  label: string;
  testId?: string;
};

export type SwitchProps<TAnswer = never, TRequest = never> = SwitchLook & (
  | { action: SwitchAction<TAnswer, TRequest>; onCheckedChange?: undefined }
  /** In transition (#4254): a switch that saves nothing. Its one user, the leaderboard's My entries, becomes a `ViewFilter`; new code gives the switch its `action`. */
  | { action?: undefined; onCheckedChange: (checked: boolean) => void }
);

/**
 * The switch (a toggle): one setting that is on or off and takes effect the moment it is flipped.
 * Give it `action` and it owns everything around the flip:
 *
 * - It shows where it is going at once, with a spinner in its knob, and cannot be flipped again
 *   until the save has landed. It keeps the keyboard's place throughout.
 * - Saved, it says a quiet "Saved" beside itself, until the next flip in its group.
 * - Refused, it goes back and says why in the app-level message, which stays until dismissed.
 * - Every switch given the same write is held while one of them saves.
 *
 * Use it for: one on or off setting that applies at once, with no Save (an email notification).
 * It sits at the end of its `SectionRow` with `layout="setting"`.
 *
 * Do not use it for: a choice saved with a form (`Checkbox`); a filter or a view of what is on
 * the page (`ViewFilter`); one of several choices (`ChoiceChips`); an action, or anything that
 * should ask first (`Button`, with the question in the write's `asks`); a value the person can
 * see and not change (`StatusBadge`).
 */
export function Switch<TAnswer = never, TRequest extends WriteRequest = never>(props: SwitchProps<TAnswer, TRequest>) {
  const { action, checked, label, onCheckedChange, testId } = props;
  if (action !== undefined) return <SavingSwitch action={action} checked={checked} label={label} testId={testId} />;
  return <SwitchTrack checked={checked} label={label} onPress={() => onCheckedChange(!checked)} testId={testId} />;
}

function SavingSwitch<TAnswer, TRequest extends WriteRequest>({ action, checked, label, testId }: SwitchLook & { action: SwitchAction<TAnswer, TRequest> }) {
  const queryClient = useQueryClient();
  const write = useWrite(action.write);
  const refusalMessage = useRefusalMessage();
  // This switch's last flip: the value it went to, and which of the group's saves it was.
  const [flip, setFlip] = useState<{ to: boolean; saveId: number | undefined } | null>(null);

  // The saves of this write's definition, from every switch given it, oldest first.
  const ofThisWrite = { predicate: (mutation: Mutation) => mutation.meta?.["write"] === action.write };
  const groupSaves = useMutationState({ filters: ofThisWrite, select: ({ mutationId, state }) => ({ mutationId, isPending: state.status === "pending" }) });
  const isHeld = !write.isPending && groupSaves.some((save) => save.isPending);
  // Once a neighbour is flipped, what this one last said is over: one "Saved" shows in a group.
  const isLatestFlip = flip !== null && flip.saveId === groupSaves.at(-1)?.mutationId;

  const press = async () => {
    // Asked of the cache itself, since a second press can come before the first has rendered.
    if (queryClient.isMutating(ofThisWrite) > 0) return;
    const next = !checked;
    refusalMessage.clear();
    const saving = write.run(action.request(next));
    setFlip({ to: next, saveId: queryClient.getMutationCache().findAll(ofThisWrite).at(-1)?.mutationId });
    const outcome = await saving;
    if (outcome.saved) return;
    setFlip(null);
    refusalMessage.show(outcome.refusal);
  };

  return (
    <span className="inline-flex items-center gap-2">
      {!isLatestFlip ? null : <SavedLine savedInPlace={write.savedInPlace} testId={testId ? `${testId}-saved` : undefined} />}
      <SwitchTrack
        checked={write.isPending && flip !== null ? flip.to : checked}
        isBusy={write.isPending}
        isHeld={isHeld}
        label={label}
        onPress={() => void press()}
        testId={testId}
      />
    </span>
  );
}

/** The track and its knob. Busy or held, it ignores a press by `aria-disabled`, never the native `disabled`, so the keyboard keeps its place on it. */
function SwitchTrack({ checked, isBusy = false, isHeld = false, label, onPress, testId }: SwitchLook & { isBusy?: boolean; isHeld?: boolean; onPress: () => void }) {
  const isWaiting = isBusy || isHeld;
  return (
    <button
      aria-busy={isBusy || undefined}
      aria-checked={checked}
      aria-disabled={isWaiting || undefined}
      aria-label={label}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
        checked ? "bg-primary" : "bg-input",
      )}
      data-state={checked ? "checked" : "unchecked"}
      data-testid={testId}
      onClick={isWaiting ? undefined : onPress}
      role="switch"
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none flex h-5 w-5 items-center justify-center rounded-full bg-background text-foreground shadow transition-transform",
          checked ? "translate-x-5" : "translate-x-0",
        )}
      >
        {isBusy ? <BusySpinner testId="switch-busy-spinner" /> : null}
      </span>
    </button>
  );
}
