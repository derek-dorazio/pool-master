import { displayString } from "@poolmaster/contract/display-strings";
import { StatusBadge } from "./status-badge";

export type OnOffBadgeProps = {
  /** The yes or no, as the API sent it. */
  on: boolean;
  /** Other words for the pair, both from display strings. "On" and "Off" unless given. */
  words?: { on: string; off: string };
  testId?: string;
};

/**
 * A yes or no the API sent, as a small pill: On in the active colour, Off in grey.
 *
 * Use it for: showing whether something is on where it cannot be changed, such as a grid cell or
 * a page header.
 *
 * Do not use it for: a setting the person can flip here (`Switch`); a status with more than two
 * values (`EnumBadge`).
 *
 * - Props that matter: `on`; `words` for another pair of display strings.
 */
export function OnOffBadge({ on, testId, words }: OnOffBadgeProps) {
  const { on: onWords, off: offWords } = words ?? {
    on: displayString("page.shared.badgeOn"),
    off: displayString("page.shared.badgeOff"),
  };
  return (
    <StatusBadge data-testid={testId} tone={on ? "active" : "neutral"}>
      {on ? onWords : offWords}
    </StatusBadge>
  );
}
