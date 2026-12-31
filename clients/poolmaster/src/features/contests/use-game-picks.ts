import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ContestEntryStatus, PickEmMode } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import {
  getGamePicksOptions,
  getGamePicksQueryKey,
  saveGamePicksMutation,
  submitGamePicksMutation,
  type ContestDetailDto,
  type GamePicksResponse,
  type SaveGamePicksRequest,
  type SaveGamePicksResponse,
} from '@/lib/api';
import { apiSaveOnPress, apiWrite, useIsWaitedOn, useLatestRunOf, useWrite, writesThatWait } from '@/lib/api-writes';
import { CONTEST_POLL_INTERVAL_MS, shouldPollContestEntries } from './contest-status';
import { leaderboardReads } from './use-contest-leaderboard';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { contestEntryReads, contestEntryWriteReads } from './use-contest-entries';
import { useContestLeagueCode } from './use-contest-league';
import { gamePickErrorValues } from './contest-sport';
import type { GameSidePress } from './game-card';
import { confidenceOptions, teamPick, type PickEmGame, type PickEmTeam } from './pick-em-week';
import { renameEntryWrite, useEntryName } from './use-entry-name';

/**
 * The save a press on a pick is, and the tiebreaker's from the Name and submit card (a save with
 * no picks). Its answer is the whole set of picks, which replaces the read: a changed bracket
 * pick may have cleared later ones. The entry list carries each event's status, which a save can
 * send back to draft. A refused save reads the picks again, since the ones on screen are then
 * not the server's.
 *
 * It says "Saved" beside the picks. It shows a toast only when the API says the save sent a
 * submitted entry back to draft, and for a tiebreaker saved on an entry that stays submitted,
 * which is a Save button's press with no Submit after it.
 */
export const saveGamePicksWrite = apiSaveOnPress(saveGamePicksMutation, {
  log: { feature: 'game-picks', action: 'gamePicks.save' },
  caches: (answer, request, fill) => [fill(getGamePicksOptions({ path: request.path }), answer)],
  invalidates: (_answer, request) => contestEntryReads(request.path.contestId),
  rereadsWhenRefused: (request) => [getGamePicksQueryKey({ path: request.path })],
  toastWhen: (answer, request) => {
    if (answer.returnedToDraft) {
      return { title: displayString('page.contests.picksBackInDraft'), description: displayString('page.contests.picksBackInDraftSubmitAgain') };
    }
    if (request.body.picks.length === 0 && answer.status === ContestEntryStatus.SUBMITTED) {
      return { title: displayString('page.contests.tiebreakerSaved'), tone: 'success' };
    }
    return null;
  },
});

/**
 * The submit. Its answer replaces the picks read, and it changes the contest's entries, the
 * contest's counts, the viewer's entries and the leaderboards that show a submitted entry.
 */
const submitGamePicksWrite = apiWrite(submitGamePicksMutation, {
  log: { feature: 'game-picks', action: 'gamePicks.submit' },
  caches: (answer, request, fill) => [fill(getGamePicksOptions({ path: request.path }), answer)],
  invalidates: (_answer, request) => [...contestEntryWriteReads(request.path.contestId), ...leaderboardReads(request.path.contestId)],
  saved: () => ({ title: displayString('page.contests.picksSubmitted'), tone: 'success' }),
});

/**
 * A game pick screen's writes wait for each other: picks are saved one at a time in the order
 * pressed, a pick takes no press while the card's save or the submit is on its way, and the
 * submit never passes a pick still being saved or waiting its turn.
 */
writesThatWait(saveGamePicksWrite, submitGamePicksWrite, renameEntryWrite);

/**
 * What a press on a team does in a pick'em or survivor week, for its side of the `GameCard`: it
 * saves the team as its game's pick. In a confidence pool the pick's number saves by the same
 * write, and the API exchanges it with the pick that holds the value chosen. A refusal names the
 * team, in the sport's own words for a game.
 */
export function gameSidePick(
  contest: Pick<ContestDetailDto, 'id' | 'sport'>,
  entry: { entryId: string; contestSeasonSlotId: string },
  gamePicks: GamePicksResponse,
  game: PickEmGame,
  team: PickEmTeam,
): GameSidePress<SaveGamePicksResponse, SaveGamePicksRun> {
  const pick = teamPick(game, team);
  const requestOf = (body: SaveGamePicksRequest): SaveGamePicksRun => ({
    path: { contestId: contest.id, entryId: entry.entryId, contestSeasonSlotId: entry.contestSeasonSlotId },
    body,
  });
  return {
    pick: {
      write: saveGamePicksWrite,
      request: requestOf({ picks: [pick] }),
      label: team.name,
      refused: { context: ['pickEm', 'gamePicks'], values: gamePickErrorValues(contest.sport) },
    },
    number: gamePicks.mode === PickEmMode.CONFIDENCE ? {
      label: displayString('page.contests.gamesConfidence', { team: team.name }),
      value: game.pick?.confidence ?? null,
      options: confidenceOptions(gamePicks, game),
      requestFor: (confidence) => requestOf({ picks: [{ ...pick, confidence }] }),
    } : undefined,
  };
}

/** One run of the pick save: the entry's slot, and the picks. */
type SaveGamePicksRun = Parameters<typeof saveGamePicksWrite.effects.invalidates>[1];

/**
 * One entry's picks on one entry slot's games (#2016): a bracket, or a pick'em or survivor week,
 * its own covered slot (18.A0). Polled while the contest is live, since once the games are under
 * way each pick's mark moves with the results. An empty slot
 * id reads nothing.
 */
export function gamePicksQueryOptions(contest: Pick<ContestDetailDto, 'id' | 'status'>, entryId: string, contestSeasonSlotId: string) {
  const contestId = contest.id;
  return {
    ...getGamePicksOptions({ path: { contestId, entryId, contestSeasonSlotId } }),
    enabled: Boolean(entryId && contestSeasonSlotId),
    retry: false,
    refetchInterval: shouldPollContestEntries(contest.status) ? CONTEST_POLL_INTERVAL_MS : false,
  } as const;
}

/**
 * One entry's game picks for one event, as a bracket or a pick'em week reads and writes them: the
 * picks, the save a press on a pick is, and the Name and submit card's steps (the tiebreaker
 * being typed and its save, the entry's name, the submit, and the return to the contest's page a
 * submit ends with, #1739). The pick's save and the tiebreaker's are the same write run apart, so
 * each shows its own refusal: a pick's by the games, the tiebreaker's on the card.
 */
export function useGamePicks({
  contest,
  entryId,
  contestSeasonSlotId,
}: {
  contest: Pick<ContestDetailDto, 'id' | 'status'>;
  entryId: string;
  /** The entry slot read and written: the contest's one, or the week's own (18.A0). */
  contestSeasonSlotId: string;
}) {
  const path = { contestId: contest.id, entryId, contestSeasonSlotId };
  // Null until the member types: the field shows the saved tiebreaker until then, so a refetch
  // never overwrites what is being typed (rules/react-ui-rules.md §5 Server Data Form-State Hazard).
  const [tiebreakerDraft, setTiebreakerDraft] = useState<string | null>(null);

  const gamePicksQuery = useQuery(gamePicksQueryOptions(contest, entryId, contestSeasonSlotId));
  const pickSave = useWrite(saveGamePicksWrite);
  const tiebreakerSave = useWrite(saveGamePicksWrite);
  const submitWrite = useWrite(submitGamePicksWrite);
  const name = useEntryName({ contest, entryId, savedName: gamePicksQuery.data?.entryName ?? '' });
  const leagueCode = useContestLeagueCode();
  const navigate = useNavigate();

  // Any write of the screen on its way: a pick from a choice, the hook's own saves, the name, the submit.
  const isWaitedOn = useIsWaitedOn(saveGamePicksWrite);

  // The next run of any write of the screen takes this hook's last pick refusal away, as it does
  // a choice's: a refused pick's notice does not stand beside the "Saved" of one made after
  // it. The refusal is kept with the run it came from and shows while that run is the last one.
  const latestRun = useLatestRunOf(saveGamePicksWrite);
  const [pickRefusal, setPickRefusal] = useState<{ error: Error; run: number } | null>(null);
  if (pickSave.error !== null && pickRefusal?.error !== pickSave.error) setPickRefusal({ error: pickSave.error, run: latestRun });
  const pickError = pickSave.error !== null && pickRefusal?.error === pickSave.error && pickRefusal.run === latestRun ? pickSave.error : null;

  const submit = {
    error: submitWrite.error,
    isPending: submitWrite.isPending,
    reset: submitWrite.reset,
    /** Submits the picks; answers whether it landed. */
    run: async () => (await submitWrite.run({ path })).saved,
  };
  const tiebreaker = {
    draft: tiebreakerDraft,
    error: tiebreakerSave.error,
    isPending: tiebreakerSave.isPending,
    reset: tiebreakerSave.reset,
    /** Saves the typed tiebreaker; answers whether it landed, and the field then shows the saved one. */
    save: async (tiebreakerValue: number) => {
      const outcome = await tiebreakerSave.run({ path, body: { picks: [], tiebreakerValue } });
      if (outcome.saved) setTiebreakerDraft(null);
      return outcome.saved;
    },
    setDraft: setTiebreakerDraft,
  };

  return {
    /** What the card's one button runs, for `gameEntryFinish`. */
    finishSteps: {
      /** A pick is still being saved, so the card's button waits: a submit must not pass a save on its way. */
      isPickSaving: isWaitedOn,
      name,
      onSubmitted: () => void navigate(buildLeagueContestPath(leagueCode, contest.id)),
      submit,
      tiebreaker,
    },
    gamePicksQuery,
    name,
    picks: {
      error: pickError,
      /**
       * The picks this hook saves (a bracket's) take no press: one is being
       * saved, or one of the card's steps is running (the tiebreaker's save, the name's save, the
       * submit). A pick pressed during a step could still be on its way when the submit goes.
       */
      isBusy: isWaitedOn,
      /** Saves the picks a press made. A refusal shows by the games, from `error`. */
      save: (body: SaveGamePicksRequest) => void pickSave.run({ path, body }),
      savedInPlace: pickSave.savedInPlace,
    },
    tiebreaker,
  };
}

/** One entry's picks on one of the contest's game slots: the shared read. */
export function useGamePicksQuery(contest: Pick<ContestDetailDto, 'id' | 'status'>, entryId: string, contestSeasonSlotId: string) {
  return useQuery(gamePicksQueryOptions(contest, entryId, contestSeasonSlotId));
}
