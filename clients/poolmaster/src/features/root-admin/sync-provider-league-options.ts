import { displayString } from '@poolmaster/contract/display-strings';
import type { SyncableProviderLeagueDto } from '@/lib/api';

/** The provider leagues a sport league may sync from, as a form's choices: each by its provider, then its own name for the league. */
export function syncProviderLeagueOptions(leagues: readonly SyncableProviderLeagueDto[]) {
  return leagues.map(({ providerLeagueId, providerLeagueName, providerName }) => ({
    value: providerLeagueId,
    label: displayString('page.rootAdmin.syncProviderLeague', { provider: providerName, league: providerLeagueName }),
  }));
}
