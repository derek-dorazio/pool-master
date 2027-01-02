import { displayString } from '@poolmaster/contract/display-strings';
import { zCreateSportLeagueSeasonRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { getNextSportLeagueSeasonProposalOptions } from '@/lib/api';
import { addNextSeasonWrite } from './season-writes';

/** The latest Season's own value, beside a box it never fills: the next one's is entered from the league's schedule. */
function latestText(value: string | null): string | undefined {
  return value === null ? undefined : displayString('page.rootAdmin.nextSeasonLatest', { value });
}

/**
 * Adds the league's next Season (#1995). The admin enters its real-world facts, checked against
 * the league's published schedule; the API's proposal fills the year and dates, and its latest
 * name and provider id are shown for reference only. Everything else the API copies from the
 * league's definitions. Dates are typed in the league's time zone.
 */
export function NextSeasonForm({ onClose, sportLeagueId, timeZone }: { onClose: () => void; sportLeagueId: string; timeZone: string }) {
  return (
    <FormDialog
      creates={displayString('page.rootAdmin.nextSeasonAdd')}
      fields={(field, { previousName, previousProviderSeasonId }) => [
        field.text('name', {
          label: displayString('page.rootAdmin.leagueSeasonsSeason'),
          help: displayString('page.rootAdmin.nextSeasonNameHelp'),
          helperText: latestText(previousName),
        }),
        field.number('championshipYear', { label: displayString('page.rootAdmin.leagueSeasonsYear') }),
        field.dateTime('startsAt', { label: displayString('page.rootAdmin.nextSeasonStarts'), timeZone }),
        field.dateTime('endsAt', { label: displayString('page.rootAdmin.nextSeasonEnds'), timeZone }),
        field.text('providerSeasonId', {
          label: displayString('page.rootAdmin.leagueSeasonProviderId'),
          helperText: latestText(previousProviderSeasonId),
        }),
      ]}
      onClose={onClose}
      open
      reads={getNextSportLeagueSeasonProposalOptions({ path: { sportLeagueId } })}
      request={(body) => ({ path: { sportLeagueId }, body })}
      schema={zCreateSportLeagueSeasonRequest}
      testId="root-admin-next-season"
      title={displayString('page.rootAdmin.nextSeasonAdd')}
      values={({ championshipYear, endsAt, startsAt }) => ({ name: '', championshipYear: championshipYear ?? '', startsAt: startsAt ?? '', endsAt: endsAt ?? '', providerSeasonId: '' })}
      write={addNextSeasonWrite}
    />
  );
}
