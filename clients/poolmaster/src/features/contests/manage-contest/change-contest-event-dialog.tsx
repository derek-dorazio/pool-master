import { zSetContestCoverageRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { listContestStartsOptions } from '@/lib/api';
import { FormDialog, formatDateDisplay, useDisplayPreferences, type StatedRefusal } from '@/features/shared/ui';
import { changeContestStartWrite } from '../contest-setup-writes';

/** The one value the form asks for: the slot the contest starts at, always sent. */
const zContestStart = zSetContestCoverageRequest.pick({ startingSlotId: true }).required();

/**
 * "Change event": moves a contest still in Set up to another start of its contest type in its
 * Season (#2014, #2634), for a commissioner who built it on the wrong event or the wrong week of
 * one. It reads the API's starts for the contest when it opens (#3960), each an event and the slot
 * it starts at, and offers them in the order given, opening on the one the contest has now. The
 * server resolves what the contest covers again from its template, as at create.
 */
export function ChangeContestEventDialog({ contestId, eventName, leagueId, onClose, open, refusal }: {
  contestId: string;
  /** The event the contest covers now, which the dialog names. */
  eventName: string;
  leagueId: string;
  onClose: () => void;
  open: boolean;
  /** Why the league takes no change now, the API's. */
  refusal: StatedRefusal | null;
}) {
  const displayPreferences = useDisplayPreferences();
  const path = { id: leagueId, contestId };
  return (
    <FormDialog
      description={displayString('page.contests.changeEventDescription', { event: eventName })}
      fields={(field, { starts }) => [
        field.select('startingSlotId', {
          label: displayString('page.contests.changeEventLabel'),
          helperText: displayString('page.contests.changeEventHelp'),
          options: starts.map(({ label, startingSlotId, startsAt }) => ({
            value: startingSlotId,
            label: startsAt === null ? label : `${label} · ${formatDateDisplay(startsAt, displayPreferences)}`,
          })),
        }),
      ]}
      loading={displayString('page.contests.changeEventLoading')}
      onClose={onClose}
      open={open}
      reads={listContestStartsOptions({ path })}
      refusal={refusal}
      request={({ startingSlotId }, { starts }) => ({
        path,
        // The event each start is played on comes with it.
        body: { sportEventIds: starts.flatMap((start) => (start.startingSlotId === startingSlotId ? [start.sportEventId] : [])), startingSlotId },
      })}
      schema={zContestStart}
      testId="contest-change-event"
      title={displayString('page.contests.changeEvent')}
      values={({ starts }) => ({ startingSlotId: starts.find(({ isCurrent }) => isCurrent)?.startingSlotId ?? '' })}
      write={changeContestStartWrite}
    />
  );
}
