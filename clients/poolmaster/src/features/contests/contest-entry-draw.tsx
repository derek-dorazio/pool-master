import { displayString } from '@poolmaster/contract/display-strings';
import { formatParticipantCount, type SportNoun } from '@poolmaster/contract';
import { Notice } from '@/features/shared/ui';

/**
 * A random-draw entry (a sweepstake) before the draw: nobody picks, and the commissioner's draw
 * deals every entry its golfers, submits it and closes entries. What it was dealt shows on the
 * entry's result.
 */
export function DrawPending({ noun, rosterSize }: { noun: SportNoun; rosterSize: number }) {
  return (
    <Notice data-testid="contest-entry-draw-pending" title={displayString('page.contests.drawWaiting')}>
      {displayString('page.contests.drawNothingToPick', { picks: formatParticipantCount(rosterSize, noun) })}
    </Notice>
  );
}
