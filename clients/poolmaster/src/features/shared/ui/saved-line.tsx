import { displayString } from "@poolmaster/contract/display-strings";
import type { SavedInPlace } from "@/lib/api-writes";
import { Text } from "./text";

/**
 * The quiet "Saved" beside choices that save on a press (`rules/ux-rules.md` §3 *Save, Submit and
 * Cancel*). It takes only the `savedInPlace` that `useWrite` answers for an `apiSaveOnPress`
 * write, so it shows after a saved press, clears when the next one starts and never follows a
 * refusal. A choice that is two operations (claim and clear) hands over both writes' values, and
 * the line shows the state of the one that ran last. The element stays mounted while empty, so a
 * screen reader hears the word arrive.
 */
export function SavedLine({ savedInPlace, testId }: { savedInPlace: SavedInPlace | readonly [SavedInPlace, SavedInPlace]; testId?: string }) {
  const last = 'isShown' in savedInPlace ? savedInPlace : savedInPlace[0].startedAt > savedInPlace[1].startedAt ? savedInPlace[0] : savedInPlace[1];
  return (
    <Text aria-live="polite" data-testid={testId} role="status" variant="caption">
      {last.isShown ? displayString('word.saved') : ""}
    </Text>
  );
}
