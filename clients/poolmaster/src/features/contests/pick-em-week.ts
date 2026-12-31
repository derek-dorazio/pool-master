import { PickEmMode, ContestType, formatSpread } from '@poolmaster/contract';
import type { GamePicksResponse, SaveGamePicksRequest } from '@/lib/api';
import { displayString } from '@poolmaster/contract/display-strings';
import { billedPickSides } from '@/lib/match-sides';
import { teamLabel } from './pick-em-board';

/**
 * A pick'em week as its screen reads it (#718): which games the entry can still pick, what is
 * left before it can submit, and the values a confidence pick may take. A survivor week (#719) is
 * read on the same screen: one pick, of a team the entry has not used. The server decides every
 * rule; these only shape its answer for the screen.
 */

type EntryGame = GamePicksResponse['games'][number];
type SlotWeek = NonNullable<GamePicksResponse['survivor']>['slotWeeks'][number];

/**
 * A game as the pick screens read it: an entry's, or a setup's before it is saved (#1612), whose
 * trial pick has no pick time and is not scored yet.
 */
export type PickEmGame = Omit<EntryGame, 'pick'> & { pick: Omit<NonNullable<EntryGame['pick']>, 'pickedAt'> | null };
export type PickEmSide = PickEmGame['sides'][number];
export type PickEmTeam = NonNullable<PickEmSide['team']>;

/**
 * A week as its pick screen draws it: an entry's (`GamePicksResponse`), or a setup's before it is
 * saved (#1612), which is the commissioner's own trial, with no tiebreaker or earlier weeks yet.
 */
export type PickEmWeek = Pick<
  GamePicksResponse,
  'againstTheSpread' | 'confidenceCount' | 'confidenceValues' | 'gameCount' | 'mode' | 'ownEntry' | 'contestType' | 'slate' | 'survivor' | 'tiebreakerMatchId' | 'tiebreaker' | 'tiebreakerValue'
> & { games: PickEmGame[] };
type GamePickWrite = SaveGamePicksRequest['picks'][number];

/**
 * The game's two teams the entry picks between, as a schedule lists them: the side playing away
 * first ("Bills at Chiefs"), or side 1 first at a neutral site.
 */
function gameTeams(game: Pick<PickEmGame, 'sides'>): [PickEmTeam | null, PickEmTeam | null] {
  const { first, second } = billedPickSides(game);
  return [first?.predictedTeam ?? null, second?.predictedTeam ?? null];
}

/** "Bills at Chiefs", or "Bills vs Chiefs" where neither side is home or away (a neutral site). */
export function describeMatchup(game: Pick<PickEmGame, 'sides'>): string {
  const { isNeutralSite } = billedPickSides(game);
  const [first, second] = gameTeams(game);
  const undecided = displayString('word.sideToBeDecided');
  const joiner = isNeutralSite ? displayString('word.matchupVs') : displayString('word.matchupAt');
  return `${first?.name ?? undecided} ${joiner} ${second?.name ?? undecided}`;
}

/**
 * The spread a team plays the game at (#720), as shown beside it when the pool is scored against
 * the spread: the spread of the side that carries it (side 1) for the team really on that side, its opposite
 * for the other. Null when
 * the pool is not against the spread or the game has no spread yet.
 */
export function teamSpread(
  gamePicks: Pick<GamePicksResponse, 'againstTheSpread'>,
  game: Pick<PickEmGame, 'sides'>,
  team: PickEmTeam,
): string | null {
  const spreadSide = game.sides.find((side) => side.spread !== null);
  if (!gamePicks.againstTheSpread || spreadSide?.spread == null) {
    return null;
  }
  const onSpreadSide = team.sportEventParticipantId === spreadSide.team?.sportEventParticipantId;
  return formatSpread(onSpreadSide ? spreadSide.spread : -spreadSide.spread);
}

/**
 * A team's rank in its week's poll in a ranked pick'em (#2165), as the API gives it on the side it
 * really plays on; null when unranked, or in any other pool.
 */
export function teamPollRank(game: Pick<PickEmGame, 'sides'>, team: PickEmTeam): number | null {
  return game.sides.find((side) => side.team?.sportEventParticipantId === team.sportEventParticipantId)?.pollRank ?? null;
}

/**
 * The tiebreaker field's label, naming its game (#1769): "Tiebreaker · total points, Seahawks at
 * 49ers", or null while the week has no tiebreaker game.
 */
export function tiebreakerLabel(gamePicks: Pick<PickEmWeek, 'games' | 'tiebreakerMatchId' | 'tiebreaker'>, scoreUnit: string): string | null {
  // A contest with no tiebreaker asks for no guess (#2018).
  const game = gamePicks.tiebreaker === null ? null : tiebreakerGame(gamePicks);
  return game ? displayString('page.contests.weekTiebreakerLabel', { unit: scoreUnit, matchup: describeMatchup(game) }) : null;
}

/** The game whose total points the week's tiebreaker guesses, or null while the week has none. */
export function tiebreakerGame(gamePicks: Pick<PickEmWeek, 'games' | 'tiebreakerMatchId'>): PickEmGame | null {
  return gamePicks.games.find((game) => game.sportEventRoundMatchId === gamePicks.tiebreakerMatchId) ?? null;
}

/** Whether the week is a survivor week (#719): one pick, of a team not used before. */
export function isSurvivorWeek(gamePicks: Pick<GamePicksResponse, 'contestType'>): boolean {
  return gamePicks.contestType === ContestType.SURVIVOR;
}

/** The team a survivor week's pick names, or null with none shown. */
export function survivorPickTeam(gamePicks: Pick<GamePicksResponse, 'games'>): PickEmTeam | null {
  for (const game of gamePicks.games) {
    const team = pickedTeam(game);
    if (team) {
      return team;
    }
  }
  return null;
}

/** The team the game's pick names, or null with none shown. */
function pickedTeam(game: Pick<PickEmGame, 'pick' | 'sides'>): PickEmTeam | null {
  return gameTeams(game).find((team) => team !== null && team.sportEventParticipantId === game.pick?.sportEventParticipantId) ?? null;
}

/** The pick a press on a team saves. It names no confidence value: the API keeps the one the game's pick holds. */
export function teamPick(game: Pick<PickEmGame, 'sportEventRoundMatchId'>, team: Pick<PickEmTeam, 'sportEventParticipantId'>): GamePickWrite {
  return { sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventParticipantId: team.sportEventParticipantId };
}

/**
 * The values a confidence pick may take, as the API gives them (#2629), each held by another pick
 * noted with that pick's team: the save exchanges the two.
 */
export function confidenceOptions(gamePicks: Pick<PickEmWeek, 'confidenceValues' | 'games'>, game: Pick<PickEmGame, 'sportEventRoundMatchId'>): { value: number; note?: string }[] {
  const holders = new Map(gamePicks.games.flatMap((other) => {
    const team = other.sportEventRoundMatchId === game.sportEventRoundMatchId ? null : pickedTeam(other);
    return team !== null && other.pick?.confidence != null ? [[other.pick.confidence, team] as const] : [];
  }));
  return gamePicks.confidenceValues.map((value) => {
    const holder = holders.get(value);
    return holder === undefined ? { value } : { value, note: displayString('page.contests.gamesSwapsWith', { team: teamLabel(holder) }) };
  });
}

/** What still keeps a confidence week from submitting: picks with no value, and values used twice. */
function confidenceHint(gamePicks: GamePicksResponse): string | null {
  const values = gamePicks.games.flatMap((game) => (game.pick ? [game.pick.confidence] : []));
  const missing = values.filter((value) => value === null).length;
  if (missing > 0) {
    return displayString('page.contests.weekRankEvery', { total: gamePicks.confidenceCount ?? gamePicks.gameCount, missing });
  }
  if (new Set(values).size < values.length) {
    return displayString('page.contests.weekUseOnce', { total: gamePicks.confidenceCount ?? gamePicks.gameCount });
  }
  return null;
}

/** Why the week cannot be submitted yet, in the order the entry would fix it, or null. */
export function weekSubmitHint(
  gamePicks: GamePicksResponse,
  /** False once the tiebreaker's game has started: there is no field left to enter it in. */
  { tiebreakerOpen = true }: { tiebreakerOpen?: boolean } = {},
): string | null {
  if (isSurvivorWeek(gamePicks)) {
    return gamePicks.pickedCount === 0 ? displayString('page.contests.weekPickOne') : null;
  }
  const stillToPick = gamePicks.gameCount - gamePicks.pickedCount;
  if (stillToPick > 0) {
    return displayString('page.contests.weekPickEvery', { n: stillToPick });
  }
  if (gamePicks.mode === PickEmMode.CONFIDENCE) {
    const hint = confidenceHint(gamePicks);
    if (hint) {
      return hint;
    }
  }
  if (gamePicks.tiebreaker !== null && gamePicks.tiebreakerValue === null && tiebreakerOpen) {
    return displayString('page.contests.weekEnterTiebreaker');
  }
  return null;
}

/**
 * The survivor season's weeks, in play order, as the API names and numbers them (#2016, 18.A0):
 * each covered slot, a playoff's rounds included. Empty outside a survivor pool.
 */
function seasonWeeks(gamePicks: Pick<GamePicksResponse, 'survivor'>): SlotWeek[] {
  return gamePicks.survivor?.slotWeeks ?? [];
}

/** The week on screen: the one whose covered slot the picks were read on. Null outside a survivor pool. */
export function shownSeasonWeek(gamePicks: Pick<GamePicksResponse, 'survivor' | 'contestSeasonSlotId'>): SlotWeek | null {
  return seasonWeeks(gamePicks).find((week) => week.contestSeasonSlotId === gamePicks.contestSeasonSlotId) ?? null;
}

/** Whether the week on screen is a survivor pool's playoff round (#785): one of several weeks of its event, as the API flags it. */
export function isPlayoffSurvivor(gamePicks: Pick<GamePicksResponse, 'contestType' | 'survivor' | 'contestSeasonSlotId'>): boolean {
  return isSurvivorWeek(gamePicks) && (shownSeasonWeek(gamePicks)?.roundOfEvent ?? false);
}


