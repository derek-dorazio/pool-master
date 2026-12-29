import { updateSportLeague, type UpdateSportLeagueData } from '@/lib/api';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { seasonReads } from '@/features/contests/use-sport-league-seasons';
import { sportLeagueReads } from '@/features/contests/use-bracket-round-label';
import { sportLeagueAdminReads } from './use-sport-league-page';
import { syncFindingReads } from './sync-finding-reads';
import { pricingProfileReads, tierProfileReads } from './use-profiles';

const logger = getLogger().child({ feature: 'root-admin-sport-league' });

/**
 * What a write to one sport league makes stale: the sport's league lists, that league's own read
 * (the contest pages and the settings dialog share it) and its Seasons (a new current year moves
 * the next Season proposed), the list of every sport league the Profiles dialogs read, and each
 * profile's "Used by" count, which a league naming another profile changes (#1849), and the findings,
 * some of which resolve when a league leaves a provider.
 */
export function sportLeagueWriteReads(sportLeagueId: string) {
  return [
    ...sportLeagueReads(sportLeagueId),
    ...seasonReads(sportLeagueId),
    ...sportLeagueAdminReads(sportLeagueId),
    ...tierProfileReads(),
    ...pricingProfileReads(),
    ...syncFindingReads(),
  ];
}

/**
 * A change to one sport league (its details, whether it is active, its current year): `toBody`
 * says what to change from what the save is given. The league lists and profile counts are read again on success; a refusal is logged as
 * `failedAction` with `refusedMessage`.
 */
export function useUpdateSportLeague<Variables = void>({
  failedAction,
  onSuccess,
  refusedMessage,
  sportLeagueId,
  toBody,
}: {
  failedAction: string;
  onSuccess?: () => void;
  refusedMessage: string;
  sportLeagueId: string;
  toBody: (variables: Variables) => UpdateSportLeagueData['body'];
}) {
  return useInvalidatingMutation({
    mutationFn: async (variables: Variables) => {
      const response = await updateSportLeague({ path: { sportLeagueId }, body: toBody(variables) });
      return response.data.sportLeague;
    },
    invalidates: sportLeagueWriteReads(sportLeagueId),
    onSuccess,
    onError: (error) => {
      logger.warn({ action: failedAction, data: { sportLeagueId }, err: error }, refusedMessage);
    },
  });
}
