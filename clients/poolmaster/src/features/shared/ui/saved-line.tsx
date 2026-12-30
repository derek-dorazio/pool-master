import { displayString } from "@poolmaster/contract/display-strings";
import type { SavedInPlace } from "@/lib/api-writes";
import { Text } from "./text";

/**
 * The quiet "Saved" beside choices that save on a press (`rules/ux-rules.md` §3 *Save, Submit and
 * Cancel*). It takes only the `savedInPlace` that `useWrite` answers for an `apiSaveOnPress`
 * write, so it shows after a saved press, clears when the next one starts and never follows a
 * refusal. The element stays mounted while empty, so a screen reader hears the word arrive.
 */
export function SavedLine({ savedInPlace, testId }: { savedInPlace: SavedInPlace; testId?: string }) {
  return (
    <Text aria-live="polite" data-testid={testId} role="status" variant="caption">
      {savedInPlace.isShown ? displayString('word.saved') : ""}
    </Text>
  );
}
