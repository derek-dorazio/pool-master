import { displayString } from "@poolmaster/contract/display-strings";
import type { SavedInPlace } from "@/lib/api-writes";
import { Text } from "./text";

/**
 * The quiet "Saved" beside choices that save on a press (`rules/ux-rules.md` §3 *Save, Submit and
 * Cancel*). It takes only the `savedInPlace` that `useWrite` answers for an `apiSaveOnPress`
 * write, so it shows after a saved press, clears when the next one starts and never follows a
 * refusal. The element stays mounted while empty, so a screen reader hears the word arrive.
 *
 * - Where it goes: the write is an `apiSaveOnPress` (`rules/react-ui-rules.md` §4 *Writes*); put
 *   it in the section's `trailing` slot.
 * - Props that matter: `savedInPlace`, which only `useWrite` gives, for that kind of write alone.
 * - Don't: show a toast for each press, or build the value from a page's own state.
 */
export function SavedLine({ savedInPlace, testId }: { savedInPlace: SavedInPlace; testId?: string }) {
  return (
    <Text aria-live="polite" data-testid={testId} role="status" variant="caption">
      {savedInPlace.isShown ? displayString('word.saved') : ""}
    </Text>
  );
}
