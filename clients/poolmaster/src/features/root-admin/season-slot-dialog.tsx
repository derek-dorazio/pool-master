import { explicitOrderValues, SlotWindowStatus, SlotWindowStatusOrder } from '@poolmaster/contract';
import { displayString, enumLabel, testSlotName } from '@poolmaster/contract/display-strings';
import { zSetSeasonSlotWindowRequest } from '@poolmaster/contract/sdk/schemas';
import { seasonReads } from '@/features/contests/use-sport-league-seasons';
import { FormDialog } from '@/features/shared/ui';
import { setSeasonSlotWindowMutation, type SportLeagueSeasonCompetitionSlotDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';

const saveWindowWrite = apiWrite(setSeasonSlotWindowMutation, {
  invalidates: () => seasonReads(),
  refused: { fallback: displayString('page.rootAdmin.seasonSlotWindowNotSaved') },
  log: { feature: 'root-admin-season-slots', action: 'season.slot.window.set' },
});

const WINDOW_STATUSES = explicitOrderValues(SlotWindowStatusOrder).map((status) => ({ value: status, label: enumLabel('SlotWindowStatus', status) }));

/**
 * Sets a Season slot's date window (#2149): from, to and whether it is the published dates, read
 * off the league's published schedule and typed in its time zone. The next events sync places the
 * slot's games by it. For a slot its league's provider places by date window.
 */
export function SeasonSlotDialog({ onClose, slot, timeZone }: {
  onClose: () => void;
  slot: Pick<SportLeagueSeasonCompetitionSlotDto, 'id' | 'name' | 'slotKind' | 'weekNumber' | 'label' | 'window'>;
  /** The league's. */
  timeZone: string;
}) {
  const { id, window } = slot;
  return (
    <FormDialog
      fields={(field) => [
        field.dateTime('startsAt', { label: displayString('page.rootAdmin.seasonSlotWindowFrom'), help: displayString('page.rootAdmin.seasonSlotWindowFromHelp'), timeZone }),
        field.dateTime('endsAt', { label: displayString('page.rootAdmin.seasonSlotWindowTo'), help: displayString('page.rootAdmin.seasonSlotWindowToHelp'), timeZone }),
        field.select('status', { label: displayString('page.rootAdmin.seasonSlotWindowStatus'), help: displayString('page.rootAdmin.seasonSlotWindowStatusHelp'), options: WINDOW_STATUSES }),
      ]}
      onClose={onClose}
      open
      request={(body) => ({ path: { seasonSlotId: id }, body })}
      schema={zSetSeasonSlotWindowRequest}
      testId="root-admin-season-slot"
      title={displayString('page.rootAdmin.seasonSlotWindowTitle', { slot: testSlotName(slot) })}
      values={window ?? { startsAt: '', endsAt: '', status: SlotWindowStatus.CONFIRMED }}
      write={saveWindowWrite}
    />
  );
}
