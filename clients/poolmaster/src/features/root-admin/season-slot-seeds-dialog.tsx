import { slotLabel } from '@poolmaster/contract/display-strings';
import { QueryState } from '@/features/shared/ui';
import type { SportLeagueSeasonCompetitionSlotDto } from '@/lib/api';
import { SeasonSlotSeatsDialog } from './season-slot-seats-dialog';
import { eventWriteKeys, useSeasonSlotBracketSeatsQuery } from './use-sport-event';

/**
 * A Season slot's seeds from the Structure tab (#2053): its seats read when opened, then set in the
 * seats dialog, whether or not an event plays the slot yet. A league whose feed sends no seeds sets
 * its first round here, so the sync can place its games and make the postseason's event.
 */
export function SeasonSlotSeedsDialog({ onClose, slot }: { onClose: () => void; slot: SportLeagueSeasonCompetitionSlotDto }) {
  const seats = useSeasonSlotBracketSeatsQuery(slot.id);
  return (
    <QueryState error="We could not load the seeds." query={seats} testId="root-admin-season-slot-seeds">
      {(data) => (
        <SeasonSlotSeatsDialog
          invalidates={slot.sportEventId === null ? [] : eventWriteKeys(slot.sportEventId)}
          onClose={onClose}
          seats={data}
          slotName={slotLabel(slot)}
        />
      )}
    </QueryState>
  );
}
