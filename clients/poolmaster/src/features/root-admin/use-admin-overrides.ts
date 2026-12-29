import { useQuery, type QueryKey } from '@tanstack/react-query';
import { AdminOverrideSubject, assertNever, ProviderSyncFindingAction } from '@poolmaster/contract';
import {
  acknowledgeAdminOverrideReplaced,
  getAdminOverrideOptions,
  getAdminOverrideQueryKey,
  getEventScheduleQueryKey,
  getGameResultQueryKey,
  getEventQueryKey,
  getSportLeagueSeasonScheduleStateQueryKey,
  listSportLeagueSeasonsQueryKey,
  listEventBracketTeamsQueryKey,
  listEventFieldTeamsQueryKey,
  listEventParticipantsQueryKey,
  keepAdminOverride,
  putBackAdminOverrideValue,
  removeAdminOverride,
  type AdminOverrideActionResponse,
  type AdminOverrideConsequenceDto,
  type AdminOverrideWhereDto,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { syncFindingReads } from './sync-finding-reads';
import { sportLeagueOverviewReads } from './use-sport-league-overviews';
import { upcomingStartReads } from './use-upcoming-starts';
import { leagueParticipantOverviewReads } from './use-sport-league-page';

/** An action a root admin takes on an override, by the code the API names it with. */
export type AdminOverrideAction = AdminOverrideConsequenceDto['action'];

/** One root admin override (#3281) with what each action it offers now would do, read when its confirm or control opens. */
export function useAdminOverrideQuery(overrideId: string, enabled: boolean) {
  return useQuery({
    ...getAdminOverrideOptions({ path: { overrideId } }),
    select: (answer) => answer.adminOverride,
    enabled,
    retry: false,
  });
}

/**
 * Takes one action on an override. Keep and Put back carry the admin's note. The override, the
 * findings about it, Upcoming starts and the place it is on (its event's games, or its Season's
 * stated schedule) are read again.
 */
export function useAdminOverrideAction(overrideId: string, action: AdminOverrideAction, options: { onSuccess?: (answer: AdminOverrideActionResponse) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (note: string): Promise<AdminOverrideActionResponse> => {
      const path = { overrideId };
      switch (action) {
        case ProviderSyncFindingAction.REMOVE_OVERRIDE: return (await removeAdminOverride({ path })).data;
        case ProviderSyncFindingAction.KEEP_OVERRIDE: return (await keepAdminOverride({ path, body: { note } })).data;
        case ProviderSyncFindingAction.PUT_VALUE_BACK: return (await putBackAdminOverrideValue({ path, body: { note } })).data;
        case ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL: return (await acknowledgeAdminOverrideReplaced({ path })).data;
        default: return assertNever(action);
      }
    },
    invalidates: (answer) => [
      getAdminOverrideQueryKey({ path: { overrideId } }),
      ...syncFindingReads(),
      ...sportLeagueOverviewReads(),
      ...upcomingStartReads(),
      ...placeReadsOf(answer.where),
    ],
    onSuccess: options.onSuccess,
  });
}

/**
 * The reads that show the value an action changed: the event's games (and its tiers and prices), the Season's stated
 * schedule, the Season's slots, or a participant's league list and every event field, where its name shows, or the
 * event whose own name or venue it is.
 */
function placeReadsOf(where: AdminOverrideWhereDto): QueryKey[] {
  switch (where.subject) {
    case AdminOverrideSubject.GAME:
    case AdminOverrideSubject.GAME_SIDE:
    case AdminOverrideSubject.GAME_PLAYER_STAT:
    case AdminOverrideSubject.FIELD_ROW:
    case AdminOverrideSubject.SLOT_VALUATION:
      return [readsOf(getEventScheduleQueryKey, { path: { eventId: where.sportEventId } }), readsOf(getGameResultQueryKey, { path: { eventId: where.sportEventId } })];
    case AdminOverrideSubject.SEASON:
      return [readsOf(getSportLeagueSeasonScheduleStateQueryKey, { path: { sportLeagueId: where.sportLeagueId, sportLeagueSeasonId: where.sportLeagueSeasonId } })];
    case AdminOverrideSubject.SEASON_SLOT:
      return [readsOf(listSportLeagueSeasonsQueryKey, { path: { sportLeagueId: where.sportLeagueId } })];
    case AdminOverrideSubject.PARTICIPANT:
      return [...leagueParticipantOverviewReads(where.sportLeagueId), readsOf(listEventParticipantsQueryKey), readsOf(listEventFieldTeamsQueryKey), readsOf(listEventBracketTeamsQueryKey)];
    case AdminOverrideSubject.EVENT:
      return [readsOf(getEventQueryKey, { path: { eventId: where.sportEventId } })];
    default:
      return assertNever(where);
  }
}
