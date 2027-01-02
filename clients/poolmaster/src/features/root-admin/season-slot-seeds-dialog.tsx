import { slotLabel } from '@poolmaster/contract/display-strings';
import type { SportLeagueSeasonCompetitionSlotDto } from '@/lib/api';
import { SeasonSlotSeatsDialog } from './season-slot-seats-dialog';
import { eventWriteKeys, useSeasonSlotBracketSeatsQuery } from './use-sport-event';

/**
 * A Season slot's seeds from the Season tab (#2053): its seats read once the seats dialog
 * opens, then set there, whether or not an event plays the slot yet. A league whose feed sends no seeds sets
 * its first round here, so the sync can place its games and make the postseason's event.
 */
export function SeasonSlotSeedsDialog({ onClose, slot }: { onClose: () => void; slot: SportLeagueSeasonCompetitionSlotDto }) {
  const seats = useSeasonSlotBracketSeatsQuery(slot.id);
  return (
    <SeasonSlotSeatsDialog
      invalidates={slot.sportEventId === null ? [] : eventWriteKeys(slot.sportEventId)}
      onClose={onClose}
      query={seats}
      seasonSlotId={slot.id}
      slotName={slotLabel(slot)}
    />
  );
}
