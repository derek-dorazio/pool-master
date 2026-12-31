import { zUpdateLeagueDetailsRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { updateLeagueDetailsMutation, type LeagueDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { FormDialog } from '@/features/shared/ui';
import { leagueReads } from './league-cache';
import { LEAGUE_ICON_OPTIONS } from './league-icon-catalog';
import { LeagueIcon } from './league-icon';

const editLeagueWrite = apiWrite(updateLeagueDetailsMutation, {
  // The answer is the league alone, which is neither read's whole answer, so each is read again.
  invalidates: (answer) => leagueReads(answer.league),
  saved: () => ({ title: displayString('page.leagues.editLeagueSaved'), tone: 'success' }),
  refused: { fallback: displayString('page.leagues.editLeagueWeCouldNot') },
  log: { feature: 'edit-league-dialog', action: 'league.details.save' },
});

/**
 * League settings › General's Edit: name, description and icon in one dialog with one Save
 * (rules/ux-rules.md §12 item 4: three simple fields, so a dialog, not a page). One request
 * carries all three, so a save never lands half-applied.
 */
export function EditLeagueDialog({ league, onClose, open }: { league: LeagueDto; onClose: () => void; open: boolean }) {
  return (
    <FormDialog
      fields={(field) => [
        field.text('name', { label: displayString('page.leagues.createLeagueLeagueName') }),
        field.longText('description', { label: displayString('page.leagues.createLeagueDescription') }),
        field.icon('iconKey', {
          label: displayString('page.leagues.editLeagueLeagueIcon'),
          options: LEAGUE_ICON_OPTIONS,
          drawIcon: (iconKey) => <LeagueIcon iconKey={iconKey} size="md" />,
          iconTone: 'primary',
        }),
      ]}
      onClose={onClose}
      open={open}
      request={(values) => ({ path: { id: league.id }, body: values })}
      schema={zUpdateLeagueDetailsRequest}
      size="lg"
      testId="edit-league"
      title={displayString('page.leagues.editLeagueEditLeague')}
      values={{ name: league.name, description: league.description ?? '', iconKey: league.iconKey }}
      write={editLeagueWrite}
    />
  );
}
