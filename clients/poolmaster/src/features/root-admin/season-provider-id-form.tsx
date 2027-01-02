import { displayString } from '@poolmaster/contract/display-strings';
import { zAddSportLeagueSeasonProviderIdRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { listSyncableProviderLeaguesOptions, type SportLeagueSeasonDto } from '@/lib/api';
import { addSeasonProviderIdWrite } from './season-writes';
import { syncProviderLeagueOptions } from './sync-provider-league-options';

/**
 * Enters a Season's id at another provider league the league is mapped to (#2596), as that
 * provider's feed names it: a change of provider waits until it is there. The API refuses a
 * provider league the league is not mapped to, and one that already has an id for the Season.
 */
export function SeasonProviderIdForm({ onClose, season, sportLeagueId }: { onClose: () => void; season: Pick<SportLeagueSeasonDto, 'id' | 'name'>; sportLeagueId: string }) {
  return (
    <FormDialog
      creates={displayString('page.rootAdmin.leagueSeasonProviderIdAdd')}
      fields={(field, { providerLeagues }) => [
        field.select('providerLeagueId', {
          label: displayString('page.rootAdmin.leagueSeasonProviderLeague'),
          help: displayString('page.rootAdmin.leagueSeasonProviderLeagueHelp'),
          options: syncProviderLeagueOptions(providerLeagues),
        }),
        field.text('providerSeasonId', {
          label: displayString('page.rootAdmin.leagueSeasonProviderId'),
          help: displayString('page.rootAdmin.leagueSeasonProviderIdHelp'),
        }),
      ]}
      onClose={onClose}
      open
      reads={listSyncableProviderLeaguesOptions({ path: { sportLeagueId } })}
      request={(body) => ({ path: { sportLeagueId, sportLeagueSeasonId: season.id }, body })}
      schema={zAddSportLeagueSeasonProviderIdRequest}
      testId="root-admin-season-provider-id"
      title={displayString('page.rootAdmin.leagueSeasonProviderIdTitle', { season: season.name })}
      values={() => ({ providerLeagueId: '', providerSeasonId: '' })}
      write={addSeasonProviderIdWrite}
    />
  );
}
