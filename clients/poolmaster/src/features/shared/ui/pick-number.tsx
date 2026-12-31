import { displayString } from "@poolmaster/contract/display-strings";
import { useState } from "react";
import type { WriteRequest } from "@/lib/api-writes";
import { cn } from "./class-names";
import { usePickSave, type PickAction } from "./use-pick-save";

/** A number saved with a pick, as the API sends it: its value and the values it may take. */
export type PickNumberLook = {
  /** What the number is, for a screen reader: "Confidence". */
  label: string;
  /** The saved value; null while none is given, which the control marks. */
  value: number | null;
  /**
   * The values it may take, from the API, in its order. `note` is what choosing one also does, in
   * words ("swaps with Packers"); most have none.
   */
  options: readonly { value: number; note?: string }[];
  testId?: string;
};

/** The number of a pick that saves: a change is a run of the pick's own write. */
export type PickNumber<TRequest> = PickNumberLook & {
  /** The request that saves the pick with this value; null clears it. */
  requestFor: (value: number | null) => TRequest;
};

/** The number of a trial pick, which saves nothing. */
export type TrialPickNumber = PickNumberLook & { choose: (value: number | null) => void };

/** The number of a pick that saves. It is held while anything of the pick's group is on its way: the API may exchange it with another pick's, so it is changed on saved picks only. */
export function SavingPickNumber<TAnswer, TRequest extends WriteRequest, TShown = undefined>({ isHeld, number, pick }: { isHeld: boolean; number: PickNumber<TRequest>; pick: Omit<PickAction<TAnswer, TRequest, TShown>, "request"> }) {
  const save = usePickSave(pick);
  // The value on its way, shown until its save lands or is refused.
  const [going, setGoing] = useState<{ value: number | null } | null>(null);
  const change = async (value: number | null) => {
    setGoing({ value });
    await save.sendWhenIdle(number.requestFor(value));
    // The answer reaches the page's read in the next tick; until then the old value would flash.
    setTimeout(() => setGoing(null));
  };
  return (
    <PickNumberSelect
      isBusy={going !== null}
      isHeld={isHeld || (save.isGroupBusy && going === null)}
      number={going === null ? number : { ...number, value: going.value }}
      onChange={(value) => void change(value)}
    />
  );
}

/** The control as drawn: a compact select the height of the choice beside it. Internal to `PickChoice`. */
export function PickNumberSelect({ isBusy = false, isHeld, number, onChange }: {
  /** Its own change is on its way: it keeps the keyboard's place and takes no other. */
  isBusy?: boolean;
  isHeld: boolean;
  number: PickNumberLook;
  onChange: (value: number | null) => void;
}) {
  const { label, options, testId, value } = number;
  const isListed = value === null || options.some((option) => option.value === value);
  return (
    <select
      aria-busy={isBusy || undefined}
      aria-label={label}
      className={cn(
        // The height of the choice beside it; 16px text on a phone, where Safari zooms a smaller field.
        "w-20 shrink-0 rounded-md border px-2 text-sm font-semibold tabular-nums text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 max-sm:text-base",
        // No value yet: the week cannot be submitted until there is one.
        value === null ? "border-[var(--status-warning-border)] bg-[var(--status-warning-surface)]" : "border-border bg-background",
        isBusy && "opacity-60",
      )}
      data-testid={testId}
      disabled={isHeld}
      onChange={(event) => {
        if (!isBusy) onChange(event.target.value === "" ? null : Number(event.target.value));
      }}
      value={value === null ? "" : String(value)}
    >
      <option value="">{displayString("page.shared.pickNumberNone")}</option>
      {isListed ? null : <option value={value}>{value}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.note === undefined || option.value === value ? option.value : displayString("page.shared.pickNumberOption", { value: option.value, note: option.note })}
        </option>
      ))}
    </select>
  );
}
