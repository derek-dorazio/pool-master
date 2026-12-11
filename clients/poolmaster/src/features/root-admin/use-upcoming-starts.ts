import { useQuery } from '@tanstack/react-query';
import { ProviderSyncKind } from '@poolmaster/shared/domain';
import { enterGameKickoff, listUpcomingStarts, submitEventSync, syncLeagueEvents, type UpcomingStartsResponse } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';

/** How often the page reads the watch again, so a start passing with no change shows within a minute. */
const UPCOMING_STARTS_REFRESH_MS = 60_000;

/** Upcoming starts (#3067): every synced slot and Game starting soon, read whole and again each minute. */
export function useUpcomingStartsQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.upcomingStarts,
    queryFn: async (): Promise<UpcomingStartsResponse> => {
      const response = await listUpcomingStarts();
      if (!response.data?.slots) throwApiError(response.error, 'Upcoming starts response is missing data.');
      return response.data;
    },
    refetchInterval: UPCOMING_STARTS_REFRESH_MS,
    retry: false,
  });
}

/** Sync scores: queues the event's live scores sync now, which reads each Game's status from the feed. */
export function useSyncEventScores(options: { onSuccess?: () => void; onError?: (error: Error) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (eventId: string): Promise<void> => {
      const response = await submitEventSync({ path: { eventId }, body: { kinds: [ProviderSyncKind.SCORES] } });
      if (!response.data) throwApiError(response.error, 'Live scores sync response is missing data.');
    },
    invalidates: [QueryKeys.rootAdmin.upcomingStarts],
    onSuccess: options.onSuccess,
    onError: options.onError,
  });
}

/** Sync schedule: queues the sport league's events sync now, which reads every start from the feed. */
export function useSyncLeagueSchedule(options: { onSuccess?: () => void; onError?: (error: Error) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (sportLeagueId: string): Promise<void> => {
      const response = await syncLeagueEvents({ path: { sportLeagueId }, body: {} });
      if (!response.data?.job) throwApiError(response.error, 'Sync now response is missing data.');
    },
    invalidates: (_data, sportLeagueId) => [QueryKeys.rootAdmin.upcomingStarts, QueryKeys.rootAdmin.manageSport.leagueSyncs(sportLeagueId)],
    onSuccess: options.onSuccess,
    onError: options.onError,
  });
}

/** What entering a kickoff names: the Game, its event, and the kickoff as an instant. */
export interface KickoffEntry {
  eventId: string;
  gameId: string;
  kickoff: string;
}

/**
 * Enter kickoff (#3066): writes a Game's kickoff where the feed sent none or its day only. The sync
 * keeps it until the feed sends a timed one, which replaces it.
 */
export function useEnterGameKickoff(options: { onSuccess?: () => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async ({ eventId, gameId, kickoff }: KickoffEntry): Promise<void> => {
      const response = await enterGameKickoff({ path: { eventId, gameId }, body: { kickoff } });
      if (!response.data) throwApiError(response.error, 'Enter kickoff response is missing data.');
    },
    invalidates: [QueryKeys.rootAdmin.upcomingStarts, QueryKeys.rootAdmin.syncFindings],
    onSuccess: options.onSuccess,
  });
}
