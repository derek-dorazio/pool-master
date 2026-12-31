import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { PickEmMode } from '@poolmaster/contract';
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
  type SubmitContestEntryRequest,
} from '@/lib/api';
import type { PickAction } from '@/features/shared/ui';
import { apiSaveOnPress, apiWrite, useIsWaitedOn, useLatestRunOf, useWrite, writesThatWait } from '@/lib/api-writes';
import type { ToastMessage } from '@/lib/toast-store';
import { CONTEST_POLL_INTERVAL_MS, shouldPollContestEntries } from './contest-status';
import { leaderboardReads } from './use-contest-leaderboard';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { contestEntryReads, contestEntryWriteReads } from './use-contest-entries';
import { useContestLeagueCode } from './use-contest-league';
import { gamePickErrorValues } from './contest-sport';
import type { BracketGame, BracketTeam } from './bracket-layout';
import type { GameSidePress } from './game-card';
import { confidenceOptions, teamPick, type PickEmGame, type PickEmTeam } from './pick-em-week';
import { useEntryName } from './use-entry-name';

/** The toast for a save that sent a submitted entry back to draft, as the API says it did; null for any other. */
function backInDraft(answer: SaveGamePicksResponse): ToastMessage | null {
  return answer.returnedToDraft
    ? { title: displayString('page.contests.picksBackInDraft'), description: displayString('page.contests.picksBackInDraftSubmitAgain') }
    : null;
}

/**
 * The save a press on a pick is. It sends picks alone, never the entry's name (#4313). Its answer
 * is the whole set of picks, which replaces the read: a changed bracket pick may have cleared
 * later ones. The entry list carries each event's status, which a save can send back to draft. A
 * refused save reads the picks again, since the ones on screen are then not the server's.
 *
 * It says "Saved" beside the picks. It shows a toast only when the API says the save sent a
 * submitted entry back to draft.
 */
export const saveGamePicksWrite = apiSaveOnPress(saveGamePicksMutation, {
  log: { feature: 'game-picks', action: 'gamePicks.save' },
  caches: (answer, request, fill) => [fill(getGamePicksOptions({ path: request.path }), answer)],
  invalidates: (_answer, request) => contestEntryReads(request.path.contestId),
  rereadsWhenRefused: (request) => [getGamePicksQueryKey({ path: request.path })],
  toastWhen: backInDraft,
});

/**
 * The Save button's press on a submitted entry: its name, its tiebreaker or both, in the one save
 * of game picks with no pick (#4313). A name shows on the contest's page and in the viewer's
 * entries too.
 */
const saveGameEntryDetailsWrite = apiWrite(saveGamePicksMutation, {
  log: { feature: 'game-picks', action: 'gamePicks.saveDetails' },
  caches: (answer, request, fill) => [fill(getGamePicksOptions({ path: request.path }), answer)],
  invalidates: (_answer, request) => contestEntryWriteReads(request.path.contestId),
  saved: (answer, { body }) => backInDraft(answer) ?? { title: detailsSavedTitle(body), tone: 'success' },
});

/** What a Save changed, named when it is one thing. */
function detailsSavedTitle({ entryName, tiebreakerValue }: SaveGamePicksRequest): string {
  if (tiebreakerValue === undefined) return displayString('page.contests.entryNameSaved');
  return displayString(entryName === undefined ? 'page.contests.tiebreakerSaved' : 'page.shared.writeSaved');
}

/**
 * The submit, with the name and tiebreaker that changed (#4313). Its answer replaces the picks read, and it changes the contest's entries, the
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
writesThatWait(saveGamePicksWrite, submitGamePicksWrite, saveGameEntryDetailsWrite);

/** A pick of a game, as a `PickChoice` takes it: the one save every game pick screen makes. */
export type GamePickAction = PickAction<SaveGamePicksResponse, Parameters<typeof saveGamePicksWrite.effects.invalidates>[1]>;

/**
 * The pick a press on a bracket line saves, for the line's `PickChoice`: the team, or the seat a
 * play-in feeds, to win its game. A refusal names the team, in the sport's own words for a game.
 */
export function bracketLinePick(
  contest: Pick<ContestDetailDto, 'id' | 'sport'>,
  entry: { entryId: string; contestSeasonSlotId: string },
  game: Pick<BracketGame, 'sportEventRoundMatchId'>,
  team: BracketTeam,
): GamePickAction {
  return {
    write: saveGamePicksWrite,
    request: {
      path: { contestId: contest.id, entryId: entry.entryId, contestSeasonSlotId: entry.contestSeasonSlotId },
      body: { picks: [{ sportEventRoundMatchId: game.sportEventRoundMatchId, ...team.write }] },
    },
    label: team.name,
    refused: { context: ['bracketEntry', 'gamePicks'], values: gamePickErrorValues(contest.sport) },
  };
}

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
 * picks, the save a press on a pick is, and what the Name and submit card holds: the name and the
 * tiebreaker being typed, the submit that takes them with it, which ends on the contest's page
 * (#1739), and the save of them on a submitted entry. A pick's refusal shows by the games and the
 * card's on the card.
 */
export function useGamePicks({
  contest,
  entryId,
  contestSeasonSlotId,
}: {
  contest: Pick<ContestDetailDto, 'id' | 'status' | 'entriesOpen'>;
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
  const detailsSave = useWrite(saveGameEntryDetailsWrite);
  const submitWrite = useWrite(submitGamePicksWrite);
  const name = useEntryName({ editable: contest.entriesOpen, savedName: gamePicksQuery.data?.entryName ?? '' });
  const leagueCode = useContestLeagueCode();
  const navigate = useNavigate();

  // Any write of the screen on its way: a pick from a choice, the hook's own saves, the submit.
  const isWaitedOn = useIsWaitedOn(saveGamePicksWrite);

  // The next run of any write of the screen takes this hook's last pick refusal away, as it does
  // a choice's: a refused pick's notice does not stand beside the "Saved" of one made after
  // it. The refusal is kept with the run it came from and shows while that run is the last one.
  const latestRun = useLatestRunOf(saveGamePicksWrite);
  const [pickRefusal, setPickRefusal] = useState<{ error: Error; run: number } | null>(null);
  if (pickSave.error !== null && pickRefusal?.error !== pickSave.error) setPickRefusal({ error: pickSave.error, run: latestRun });
  const pickError = pickSave.error !== null && pickRefusal?.error === pickSave.error && pickRefusal.run === latestRun ? pickSave.error : null;

  /** Once the card's name and tiebreaker are saved, its fields show the saved ones. */
  const clearDrafts = () => {
    name.clear();
    setTiebreakerDraft(null);
  };
  /** The Name and submit card's two presses. Each is one request, and starts with the other's refusal gone. */
  const card = {
    /** A write of the screen is on its way, a pick's among them, so the card's button and fields wait: a submit must not pass a save. */
    isBusy: isWaitedOn || detailsSave.isPending || submitWrite.isPending,
    saveError: detailsSave.error,
    submitError: submitWrite.error,
    save: async (changed: SubmitContestEntryRequest) => {
      submitWrite.reset();
      if ((await detailsSave.run({ path, body: { picks: [], ...changed } })).saved) clearDrafts();
    },
    submit: async (changed: SubmitContestEntryRequest) => {
      detailsSave.reset();
      if (!(await submitWrite.run({ path, body: changed })).saved) return;
      clearDrafts();
      void navigate(buildLeagueContestPath(leagueCode, contest.id));
    },
  };

  return {
    card,
    gamePicksQuery,
    name,
    picks: {
      error: pickError,
      /**
       * The picks this hook saves (a bracket's) take no press: one is being
       * saved, or the card's save or submit is running. A pick pressed then could still be on its
       * way when the submit goes.
       */
      isBusy: isWaitedOn,
      /** Saves the picks a press made. A refusal shows by the games, from `error`. */
      save: (body: SaveGamePicksRequest) => void pickSave.run({ path, body }),
      savedInPlace: pickSave.savedInPlace,
    },
    tiebreaker: { draft: tiebreakerDraft, setDraft: setTiebreakerDraft },
  };
}

/** One entry's picks on one of the contest's game slots: the shared read. */
export function useGamePicksQuery(contest: Pick<ContestDetailDto, 'id' | 'status'>, entryId: string, contestSeasonSlotId: string) {
  return useQuery(gamePicksQueryOptions(contest, entryId, contestSeasonSlotId));
}
