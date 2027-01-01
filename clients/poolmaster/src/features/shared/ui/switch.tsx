import { useId, useState } from "react";
import { useSharedSaveOnPress, type ApiSaveOnPress, type WriteRequest } from "@/lib/api-writes";
import { BusySpinner } from "./button";
import { cn } from "./class-names";
import type { StatedRefusal } from "./refusal";
import { SavedLine } from "./saved-line";
import { Text } from "./text";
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
  /** What it turns on, such as "Contest updates": its name for a screen reader, and in the message when a flip is refused. */
  label: string;
  testId?: string;
};

export type SwitchProps<TAnswer, TRequest> = SwitchLook & { action: SwitchAction<TAnswer, TRequest>; /** Why the API says it cannot be flipped now: said under the switch, which is off and stays in the tab order. */ refusal?: StatedRefusal | null };

/**
 * The switch (a toggle): one setting that is on or off and takes effect the moment it is flipped.
 * Give it `action` and it owns everything around the flip:
 *
 * - It shows where it is going at once, with a spinner in its knob, and cannot be flipped again
 *   until the save has landed. It keeps the keyboard's place throughout.
 * - Saved, it says a quiet "Saved" beside itself, until the next flip in its group.
 * - Refused, it goes back and says its name and why in the app-level message, which stays until dismissed.
 * - Every switch given the same write is held while one of them saves.
 * - `refusal`: the API says it cannot be flipped now, and the switch says why under itself.
 *
 * Use it for: one on or off setting that applies at once, with no Save (an email notification).
 * It sits at the end of its `SectionRow` with `layout="setting"`.
 *
 * Do not use it for: a choice saved with a form (`Checkbox`); a filter or a view of what is on
 * the page (a list's `views`, or a grid's `onlyMine`); one of several choices (`FilterPicker`); an action, or anything that
 * should ask first (`Button`, with the question in the write's `asks`); a value the person can
 * see and not change (`StatusBadge`).
 *
 * - Props that matter: `checked` (what the API last said), `label` for a screen reader, and
 *   `action`: an `apiSaveOnPress` write and the request for the value flipped to.
 * - Don't: call `useWrite` beside it, hold the flipped value on the page, or draw its "Saved" or
 *   its refusal.
 */
export function Switch<TAnswer, TRequest extends WriteRequest>({ action, checked, label, refusal, testId }: SwitchProps<TAnswer, TRequest>) {
  const write = useSharedSaveOnPress(action.write);
  const refusalMessage = useRefusalMessage();
  const reasonId = useId();
  // Where this switch's last flip was going; shown only while it saves.
  const [flippedTo, setFlippedTo] = useState<boolean | null>(null);

  const flip = async () => {
    if (write.isAnyRunning()) return;
    const next = !checked;
    refusalMessage.clear();
    setFlippedTo(next);
    const outcome = await write.run(action.request(next));
    if (outcome.saved) return;
    // Back at once, though the write may still be reading again what the refusal made stale.
    setFlippedTo(null);
    refusalMessage.show(outcome.refusal, label);
  };

  const row = (
    <span className="inline-flex items-center gap-2">
      {!write.isLatest ? null : <SavedLine savedInPlace={write.savedInPlace} testId={testId ? `${testId}-saved` : undefined} />}
      <SwitchTrack
        checked={write.isPending && flippedTo !== null ? flippedTo : checked}
        isBusy={write.isPending}
        describedBy={refusal ? reasonId : undefined}
        isHeld={write.isHeld || Boolean(refusal)}
        label={label}
        onPress={() => void flip()}
        testId={testId}
      />
    </span>
  );
  if (!refusal) return row;
  return (
    <span className="inline-flex max-w-56 flex-col items-end gap-1 text-right sm:max-w-80">
      {row}
      <Text as="span" id={reasonId} tone="muted" variant="caption">{refusal.words}</Text>
    </span>
  );
}

/** The track and its knob. Busy or held, it ignores a press by `aria-disabled`, never the native `disabled`, so the keyboard keeps its place on it. */
export function SwitchTrack({ checked, describedBy, isBusy = false, isHeld = false, label, onPress, testId }: SwitchLook & { describedBy?: string; isBusy?: boolean; isHeld?: boolean; onPress: () => void }) {
  const isWaiting = isBusy || isHeld;
  return (
    <button
      aria-busy={isBusy || undefined}
      aria-checked={checked}
      aria-describedby={describedBy}
      aria-disabled={isWaiting || undefined}
      aria-label={label}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
        // On a phone a press lands within 44px, though the track stays 24px tall and the row does not move (`rules/ux-rules.md` §3).
        "max-sm:before:absolute max-sm:before:-inset-x-0.5 max-sm:before:-inset-y-3 max-sm:before:content-['']",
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
