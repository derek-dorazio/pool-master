import { useQuery } from '@tanstack/react-query';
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
} from '@/lib/api';
import type { PickAction } from '@/features/shared/ui';
import { apiSaveOnPress, apiWrite, writesThatWait } from '@/lib/api-writes';
import { timedRead } from '@/lib/timed-read';
import type { ToastMessage } from '@/lib/toast-store';
import { leaderboardReads } from './use-contest-leaderboard';
import { contestEntryReads, contestEntryWriteReads } from './use-contest-entries';
import { gamePickErrorValues } from './contest-sport';
import type { BracketTeam, GameSidePress } from './components';
import { confidenceOptions, teamPick, type PickEmGame, type PickEmTeam, type PickHolder } from './pick-em-week';

/**
 * What a pick's refusal words need that its request does not carry: the contest's sport, for its
 * word for a game, and the screen the press is on, since a bracket words some refusals its own way
 * (a team that can no longer reach a game, where a week's list says the team is not playing in it).
 */
type GamePickWords = { sport: ContestDetailDto['sport']; screen: 'pickEm' | 'bracketEntry' };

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
  // A refusal code's own sentence is worded for the screen pressed on, with the sport's word for a game; each press hands both over.
  refused: (_request, shown: GamePickWords) => ({ context: [shown.screen, 'gamePicks'], values: gamePickErrorValues(shown.sport) }),
  caches: (answer, request, fill) => [fill(getGamePicksOptions({ path: request.path }), answer)],
  invalidates: (_answer, request) => contestEntryReads(request.path.contestId),
  rereadsWhenRefused: (request) => [getGamePicksQueryKey({ path: request.path })],
  toastWhen: backInDraft,
});

/**
 * The Name and submit section's Save on a submitted entry: its name, its tiebreaker or both, in the one save
 * of game picks with no pick (#4313). A name shows on the contest's page and in the viewer's
 * entries too.
 */
export const saveGameEntryDetailsWrite = apiWrite(saveGamePicksMutation, {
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
export const submitGamePicksWrite = apiWrite(submitGamePicksMutation, {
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
export type GamePickAction = PickAction<SaveGamePicksResponse, Parameters<typeof saveGamePicksWrite.effects.invalidates>[1], GamePickWords>;

/**
 * The pick a press on a bracket line saves, for the line's `PickChoice`: the team, or the seat a
 * play-in feeds, to win its game. A refusal names the team, in the sport's own words for a game.
 */
export function bracketLinePick(
  contest: Pick<ContestDetailDto, 'id' | 'sport'>,
  entry: { entryId: string; contestSeasonSlotId: string },
  game: Pick<PickEmGame, 'sportEventRoundMatchId'>,
  team: BracketTeam,
): GamePickAction {
  return {
    write: saveGamePicksWrite,
    request: {
      path: { contestId: contest.id, entryId: entry.entryId, contestSeasonSlotId: entry.contestSeasonSlotId },
      body: { picks: [{ sportEventRoundMatchId: game.sportEventRoundMatchId, holder: team.holder }] },
    },
    label: team.name,
    shown: { sport: contest.sport, screen: 'bracketEntry' },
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
  holder: PickHolder,
): GameSidePress<SaveGamePicksResponse, SaveGamePicksRun, GamePickWords> {
  const pick = teamPick(game, holder);
  const requestOf = (body: SaveGamePicksRequest): SaveGamePicksRun => ({
    path: { contestId: contest.id, entryId: entry.entryId, contestSeasonSlotId: entry.contestSeasonSlotId },
    body,
  });
  return {
    pick: {
      write: saveGamePicksWrite,
      request: requestOf({ picks: [pick] }),
      label: team.name,
      shown: { sport: contest.sport, screen: 'pickEm' },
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
 * its own covered slot (18.A0). Read again when the API says to: as a game locks, and while results
 * move each pick's mark. An empty slot id reads nothing.
 */
export function gamePicksQueryOptions({ id: contestId }: Pick<ContestDetailDto, 'id'>, entryId: string, contestSeasonSlotId: string) {
  return {
    ...timedRead(getGamePicksOptions({ path: { contestId, entryId, contestSeasonSlotId } })),
    enabled: Boolean(entryId && contestSeasonSlotId),
  };
}

/** One entry's picks on one of the contest's game slots: the shared read. */
export function useGamePicksQuery(contest: Pick<ContestDetailDto, 'id'>, entryId: string, contestSeasonSlotId: string) {
  return useQuery(gamePicksQueryOptions(contest, entryId, contestSeasonSlotId));
}
