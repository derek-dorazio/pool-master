import { useQuery, type QueryKey } from '@tanstack/react-query';
import { ProviderSyncKind, type StartWatchHorizon } from '@poolmaster/contract';
import { enterGameKickoff, enterSeasonSlotStart, listUpcomingStartsOptions, listUpcomingStartsQueryKey, previewSeasonSlotStartOptions, submitEventSync, syncLeagueEvents } from '@/lib/api';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { leagueSyncReads } from './use-sport-league-page';
import { syncFindingReads } from './sync-finding-reads';

/** Starting soon at every horizon: what a sync, a kickoff or a finding's change makes stale. */
export function upcomingStartReads(): QueryKey[] {
  // Asked with nothing, the key is a part every horizon's key holds.
  return [listUpcomingStartsQueryKey()];
}

/** How often the page reads the watch again, so a start passing with no change shows within a minute. */
const UPCOMING_STARTS_REFRESH_MS = 60_000;

/** Starting soon (#3067, #3308): every synced slot and Game starting within the horizon, read whole and again each minute. */
export function useUpcomingStartsQuery(horizon: StartWatchHorizon) {
  return useQuery({
    ...listUpcomingStartsOptions({ query: { horizon } }),
    refetchInterval: UPCOMING_STARTS_REFRESH_MS,
    retry: false,
  });
}

/** Sync scores: queues the event's live scores sync now, which reads each Game's status from the feed. */
export function useSyncEventScores(options: { onSuccess?: () => void; onError?: (error: Error) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (eventId: string): Promise<void> => {
      await submitEventSync({ path: { eventId }, body: { kinds: [ProviderSyncKind.SCORES] } });
    },
    invalidates: upcomingStartReads(),
    onSuccess: options.onSuccess,
    onError: options.onError,
  });
}

/** Sync schedule: queues the sport league's events sync now, which reads every start from the feed. */
export function useSyncLeagueSchedule(options: { onSuccess?: () => void; onError?: (error: Error) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (sportLeagueId: string): Promise<void> => {
      await syncLeagueEvents({ path: { sportLeagueId }, body: {} });
    },
    invalidates: (_data, sportLeagueId) => [...upcomingStartReads(), ...leagueSyncReads(sportLeagueId)],
    onSuccess: options.onSuccess,
    onError: options.onError,
  });
}

/** What entering a kickoff names: the Game, its event, the kickoff as an instant, and why it is entered. */
export interface KickoffEntry {
  eventId: string;
  gameId: string;
  kickoff: string;
  note: string;
}

/**
 * Enter kickoff (#3066): writes a Game's kickoff where the feed sent none or its day only. The sync
 * keeps it until the feed sends a timed one, which replaces it.
 */
export function useEnterGameKickoff(options: { onSuccess?: () => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async ({ eventId, gameId, kickoff, note }: KickoffEntry): Promise<void> => {
      await enterGameKickoff({ path: { eventId, gameId }, body: { kickoff, note } });
    },
    invalidates: [...upcomingStartReads(), ...syncFindingReads()],
    onSuccess: options.onSuccess,
  });
}

/** What entering a Season slot's start names: the slot, the start as an instant, and why it is entered. */
export interface SlotStartEntry {
  seasonSlotId: string;
  startsAt: string;
  note: string;
}

/**
 * What entering this start for the slot would do (#3498): the contests on its event and when the
 * slot then locks, as the API answers it, for the confirm.
 */
export function useSeasonSlotStartPreviewQuery(seasonSlotId: string, startsAt: string) {
  return useQuery({ ...previewSeasonSlotStartOptions({ path: { seasonSlotId }, query: { startsAt } }), retry: false });
}

/**
 * Enter start (#3498): writes a Season slot's start where its feed sent none or its day only and no
 * Game is placed to carry a kickoff. The sync keeps it until the feed sends a timed one, or a Game's
 * timed kickoff arrives, which replaces it.
 */
export function useEnterSeasonSlotStart(options: { onSuccess?: () => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async ({ seasonSlotId, startsAt, note }: SlotStartEntry): Promise<void> => {
      await enterSeasonSlotStart({ path: { seasonSlotId }, body: { startsAt, note } });
    },
    invalidates: [...upcomingStartReads(), ...syncFindingReads()],
    onSuccess: options.onSuccess,
  });
}
