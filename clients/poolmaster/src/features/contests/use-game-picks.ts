import { useQueries, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import {
  getGamePicks,
  saveGamePicks,
  submitGamePicks,
  type ContestDto,
  type GamePicksResponse,
  type SaveGamePicksRequest,
} from '@/lib/api';
import { ApiError, throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { CONTEST_POLL_INTERVAL_MS, shouldPollContestEntries } from './contest-status';
import { entryWriteKeys } from './use-contest-entries';

/** What each page's picks are called in its log and error lines, by its log actions' prefix. */
const PICKS_NAMES = {
  bracket: 'Bracket',
  pickEm: 'Pick\'em',
} as const;

/**
 * One entry's picks on one entry slot's games (#2016): a bracket, or a pick'em or survivor week,
 * its own covered slot (18.A0). Polled while the contest is live, since once the games are under
 * way each pick's mark moves with the results. The pick pages and the leaderboard's bracket
 * dialog (#1753) share it. An empty slot id reads nothing.
 */
export function gamePicksQueryOptions(contest: Pick<ContestDto, 'id' | 'status'>, entryId: string, contestSeasonSlotId: string) {
  const contestId = contest.id;
  return {
    queryKey: QueryKeys.gamePicks.detail(contestId, entryId, contestSeasonSlotId),
    queryFn: async (): Promise<GamePicksResponse> => {
      const response = await getGamePicks({ path: { contestId, entryId, contestSeasonSlotId } });
      if (!response.data) {
        throwApiError(response.error, 'Game picks response is missing data.');
      }
      return response.data;
    },
    enabled: Boolean(entryId && contestSeasonSlotId),
    retry: false,
    refetchInterval: shouldPollContestEntries(contest.status) ? CONTEST_POLL_INTERVAL_MS : false,
  } as const;
}

/**
 * One entry's game picks for one event, as a bracket or a pick'em week reads and writes them: the
 * picks, the save that takes a pick or the tiebreaker, the submit, and the tiebreaker being typed.
 *
 * A save or submit answers with the whole set of picks, which replaces the cache: a changed
 * bracket pick may have cleared later picks. A refused save reads the picks again, since the ones
 * on screen are then not the server's. The entry list carries each event's status, which a save
 * can send back to draft.
 */
export function useGamePicks({
  action,
  contest,
  entryId,
  feature,
  contestSeasonSlotId,
  submitInvalidates = [],
}: {
  /** The log actions' prefix, such as `bracket` for `bracket.save.failed`. */
  action: keyof typeof PICKS_NAMES;
  contest: ContestDto;
  entryId: string;
  /** The logger's feature, the page's name. */
  feature: string;
  /** The entry slot read and written: the contest's one, or the week's own (18.A0). */
  contestSeasonSlotId: string;
  /** Reads a submit changes besides the entry's own, such as the leaderboards that show it. */
  submitInvalidates?: readonly QueryKey[];
}) {
  const logger = getLogger().child({ feature });
  const picksName = PICKS_NAMES[action];
  const queryClient = useQueryClient();
  const contestId = contest.id;
  const gamePicksKey = QueryKeys.gamePicks.detail(contestId, entryId, contestSeasonSlotId);
  // Null until the member types: the field shows the saved tiebreaker until then, so a refetch
  // never overwrites what is being typed (rules/react-ui-rules.md §5 Server Data Form-State Hazard).
  const [tiebreakerDraft, setTiebreakerDraft] = useState<string | null>(null);

  const gamePicksQuery = useQuery(gamePicksQueryOptions(contest, entryId, contestSeasonSlotId));

  const logRefusal = (refusedAction: string, error: Error) => {
    const payload = { action: refusedAction, data: { contestId, entryId, contestSeasonSlotId }, err: error };
    if (error instanceof ApiError) {
      logger.warn(payload, `${picksName} write was rejected`);
    } else {
      logger.error(payload, `${picksName} write failed unexpectedly`);
    }
  };

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (body: SaveGamePicksRequest) => {
      const response = await saveGamePicks({ path: { contestId, entryId, contestSeasonSlotId }, body });
      if (!response.data) {
        throwApiError(response.error, `${picksName} save response is missing data.`);
      }
      return response.data;
    },
    onSuccess: (saved) => {
      queryClient.setQueryData<GamePicksResponse>(gamePicksKey, saved);
      setTiebreakerDraft(null);
    },
    invalidates: [QueryKeys.contestEntries.byContest(contestId)],
    onError: (error) => {
      logRefusal(`${action}.save.failed`, error);
      void queryClient.invalidateQueries({ queryKey: gamePicksKey });
    },
  });

  const submitMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await submitGamePicks({ path: { contestId, entryId, contestSeasonSlotId } });
      if (!response.data) {
        throwApiError(response.error, `${picksName} submit response is missing data.`);
      }
      return response.data;
    },
    onSuccess: (submitted) => {
      logger.info({ action: `${action}.submit.succeeded`, data: { contestId, entryId, contestSeasonSlotId } }, `Submitted ${picksName.toLowerCase()} picks`);
      queryClient.setQueryData<GamePicksResponse>(gamePicksKey, submitted);
    },
    invalidates: [...entryWriteKeys(contestId), ...submitInvalidates],
    onError: (error) => logRefusal(`${action}.submit.failed`, error),
  });

  return { gamePicksQuery, saveMutation, setTiebreakerDraft, submitMutation, tiebreakerDraft };
}

/** One entry's picks on one of the contest's game slots: the shared read. */
export function useGamePicksQuery(contest: Pick<ContestDto, 'id' | 'status'>, entryId: string, contestSeasonSlotId: string) {
  return useQuery(gamePicksQueryOptions(contest, entryId, contestSeasonSlotId));
}

/** Several entries' picks on one game slot, in `entryIds` order: the shared read for each. */
export function useGamePicksQueries(contest: Pick<ContestDto, 'id' | 'status'>, entryIds: readonly string[], contestSeasonSlotId: string) {
  return useQueries({ queries: entryIds.map((entryId) => gamePicksQueryOptions(contest, entryId, contestSeasonSlotId)) });
}
