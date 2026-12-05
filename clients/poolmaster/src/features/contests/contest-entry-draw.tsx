import { displayString } from '@poolmaster/shared/display-strings';
import { formatParticipantCount, type SportNoun } from '@poolmaster/shared/domain';
import type { SelectionStateResponse } from '@/lib/api';
import { Notice, formatDateTimeDisplay, Text, Tile, useDisplayPreferences } from '@/features/shared/ui';
import { selectionParticipantLabel } from './contest-sport';
import { ParticipantLine } from './participant-line';
import type { SelectionGroup } from './contest-entry-selection';

/** What the draw's panels read from the room: when it ran, how many it deals, and the field. */
export type DrawState = Pick<SelectionStateResponse, 'drawnAt' | 'rosterSize' | 'selectionGroups'>;

/**
 * The entry page for a random-draw contest (a sweepstake). Nobody picks: the commissioner's draw
 * deals every entry its golfers, submits it and closes entries. Before the draw the page says so;
 * after it, it shows what the entry was dealt.
 */

/** The golfers an entry was dealt: the field's selected members, in the field's order. */
function getDealtGolfers(selectionGroups: SelectionGroup[]) {
  return selectionGroups.flatMap((group) => group.participants.filter((participant) => participant.isSelected));
}

/**
 * The lineup panel. Before the draw: what will happen and that there is nothing to pick. After
 * it: the dealt golfers, read-only.
 */
export function DrawLineup({ noun, selectionState }: { noun: SportNoun; selectionState: DrawState }) {
  const displayPreferences = useDisplayPreferences();
  const { drawnAt, rosterSize } = selectionState;
  const dealtGolfers = getDealtGolfers(selectionState.selectionGroups ?? []);

  if (!drawnAt) {
    return (
      <Notice data-testid="contest-entry-draw-pending" title={displayString('page.contests.drawWaiting')}>
        {displayString('page.contests.drawNothingToPick', { picks: formatParticipantCount(rosterSize, noun) })}
      </Notice>
    );
  }

  return (
    <div className="space-y-3">
      <Text as="p" data-testid="contest-entry-draw-done" variant="meta">
        {displayString('page.contests.drawDealtOn', { when: formatDateTimeDisplay(drawnAt, displayPreferences) })}
      </Text>
      <Tile padding="none">
        <ul aria-label={displayString('page.contests.drawDealt', { participants: noun.many })} className="divide-y divide-border">
          {dealtGolfers.map((golfer) => (
            <li className="px-4 py-3" key={golfer.sportEventParticipantId}>
              <ParticipantLine
                density="compact"
                name={selectionParticipantLabel(golfer)}
              />
            </li>
          ))}
        </ul>
      </Tile>
    </div>
  );
}
