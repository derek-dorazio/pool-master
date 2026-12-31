import type { Sport } from "@poolmaster/contract";
import { displayString, enumLabel, type SharedEnums } from "@poolmaster/contract/display-strings";
import { ENUM_TONES, type TonedEnum } from "./enum-tones";
import { StatusBadge, type StatusBadgeProps } from "./status-badge";

/** The table as one lookup by enum name and value, which its own exact type cannot be for a name still open. */
const tones: { readonly [E in TonedEnum]: Readonly<Record<SharedEnums[E], StatusBadgeProps["tone"]>> } = ENUM_TONES;

export type EnumBadgeProps<E extends TonedEnum> = {
  /** The name of the enum the value belongs to: `"ContestStatus"`. */
  enum: E;
  /** The status, as the API sent it. */
  value: SharedEnums[E];
  /** Use the value's short words where it has them ("Out" for "Eliminated"), in a tight spot. */
  short?: boolean;
  /**
   * One figure the API sent that belongs to the status, drawn after its words: "Correct · 4 pts".
   * The page passes it through a shared formatter or a display string. It never changes the
   * colour, and is never something the page worked out, a second status or a sentence.
   */
  detail?: string;
  /**
   * The sport the row or page belongs to, as the API sent it: a value the sport has its own word for
   * reads in it ("Cut" in golf). A list across sports passes each row's own. It never changes the colour.
   */
  sport?: Sport | null;
  testId?: string;
};

/**
 * A status the API sent, as a small pill. The page names the enum and passes the value; the words
 * come from `enumLabel` and the colour from the one table in `enum-tones.ts`, so a status reads
 * and looks the same on every screen.
 *
 * Use it for: any enum status from the API, in a header, a row or a grid cell: a contest, entry,
 * event, match, sync, finding, user or email.
 *
 * Do not use it for: free text or a name such as a plan or "New" (`Chip` or `StatusBadge`); a
 * status that needs a sentence, a time or an action (`Notice`, or a `SectionRow` with this as its
 * value); a yes or no (`OnOffBadge`); a status the page would work out from other facts, which
 * the API must send instead.
 *
 * - Props that matter: `enum` and `value`; `short` for the value's short words; `detail` for one
 *   figure the API sent, formatted, after them ("Correct · 4 pts"), never one the page worked out,
 *   a second status or a sentence. An enum it refuses has no colours yet: add its table to
 *   `enum-tones.ts`, never a colour on a page.
 */
export function EnumBadge<E extends TonedEnum>({ detail, enum: enumName, short = false, sport, testId, value }: EnumBadgeProps<E>) {
  const words = enumLabel(enumName, value, { form: short ? "short" : "name", sport });
  return (
    <StatusBadge data-testid={testId} tone={tones[enumName][value]}>
      {detail === undefined ? words : displayString("page.shared.badgeDetail", { words, detail })}
    </StatusBadge>
  );
}
