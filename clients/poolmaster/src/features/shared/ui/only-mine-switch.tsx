import { displayString } from "@poolmaster/contract/display-strings";
import { SwitchTrack } from "./switch";
import { Text } from "./text";

export type OnlyMineSwitchProps = {
  /** Whether only the viewer's entries are asked for. The page keeps it, and gives it to its read. */
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  testId?: string;
};

/**
 * The "My entries" switch over a list: on, the list holds only the viewer's entries, each at its
 * real place; off, everyone's, with theirs marked where they fall. It narrows nothing itself: the
 * page gives the choice to its read, and the API answers the rows.
 *
 * Use it for: a list of entries that is not a `DataGrid`, while it holds one of the viewer's.
 *
 * Do not use it for: a `DataGrid`, whose `onlyMine` draws it; another way of looking at a list
 * (its `views`); a setting (`Switch`).
 */
export function OnlyMineSwitch({ isOn, onChange, testId }: OnlyMineSwitchProps) {
  const label = displayString("page.shared.onlyMineEntries");
  return (
    <span className="flex items-center gap-2">
      <SwitchTrack checked={isOn} label={label} onPress={() => onChange(!isOn)} testId={testId} />
      <Text aria-hidden as="span" size="xs" variant="label">{label}</Text>
    </span>
  );
}
