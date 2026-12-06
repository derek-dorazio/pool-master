import { ContestEntryStatus, PickEmMode, ContestType, formatSpread } from '@poolmaster/shared/domain';
import type { GamePicksResponse, SaveGamePicksRequest } from '@/lib/api';
import { displayString } from '@poolmaster/shared/display-strings';
import { billedPickSides } from '@/lib/match-sides';

/**
 * A pick'em week as its screen reads it (#718): which games the entry can still pick, what is
 * left before it can submit, and the picks a confidence change saves. A survivor week (#719) is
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
  'againstTheSpread' | 'gameCount' | 'mode' | 'ownEntry' | 'contestType' | 'slate' | 'survivor' | 'tiebreakerMatchId' | 'tiebreaker' | 'tiebreakerValue'
> & { games: PickEmGame[] };
type GamePickWrite = SaveGamePicksRequest['picks'][number];

/**
 * The game's two teams the entry picks between, as a schedule lists them: the side playing away
 * first ("Bills at Chiefs"), or side 1 first at a neutral site.
 */
export function gameTeams(game: Pick<PickEmGame, 'sides'>): [PickEmTeam | null, PickEmTeam | null] {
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

/** The week's first kickoff: a draft week still unsubmitted then scores nothing. Null for a week with no games. */
export function firstKickoff(games: readonly PickEmGame[]): string | null {
  return games.reduce<string | null>(
    (first, game) => (first === null || Date.parse(game.kickoff) < Date.parse(first) ? game.kickoff : first),
    null,
  );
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

/**
 * Whether the entry's own week can still change. A submitted week takes changes on every game
 * that hasn't kicked off; a week still in draft at its first kickoff missed it, and is locked. A
 * survivor entry that is out changes nothing.
 */
export function canChangeWeek(gamePicks: Pick<GamePicksResponse, 'games' | 'ownEntry' | 'contestType' | 'status' | 'survivor'>): boolean {
  if (!gamePicks.ownEntry || isEliminated(gamePicks) || !gamePicks.games.some((game) => !game.locked)) {
    return false;
  }
  // A survivor week's one pick, once its game kicks off, is the week's: no other pick replaces it.
  if (isSurvivorWeek(gamePicks) && gamePicks.games.some((game) => game.locked && game.pick !== null)) {
    return false;
  }
  return gamePicks.status === ContestEntryStatus.SUBMITTED || !gamePicks.games.some((game) => game.locked);
}

/** Whether the week is a survivor week (#719): one pick, of a team not used before. */
export function isSurvivorWeek(gamePicks: Pick<GamePicksResponse, 'contestType'>): boolean {
  return gamePicks.contestType === ContestType.SURVIVOR;
}

/** A survivor entry that is out: it picks no later week. */
export function isEliminated(gamePicks: Pick<GamePicksResponse, 'survivor'>): boolean {
  return (gamePicks.survivor?.eliminatedInSlotId ?? null) !== null;
}

/** The week, named as the API names it, the survivor entry picked the team in, in another week it submitted (#1757, #2634); null for a team it has not used. */
export function teamUsedInWeek(gamePicks: Pick<GamePicksResponse, 'survivor'>, team: PickEmTeam): SlotWeek | null {
  const used = gamePicks.survivor?.usedTeams?.find((each) => each.participantId === team.participantId);
  return used === undefined ? null : seasonWeekOf(gamePicks, used.contestSeasonSlotId);
}

/** One of the season's weeks, by its covered slot, as the API names it (#2634); null for a slot it does not list. */
export function seasonWeekOf(gamePicks: Pick<GamePicksResponse, 'survivor'>, contestSeasonSlotId: string | null): SlotWeek | null {
  return gamePicks.survivor?.slotWeeks.find((week) => week.contestSeasonSlotId === contestSeasonSlotId) ?? null;
}

/** The team a survivor week's pick names, or null with none shown. */
export function survivorPickTeam(gamePicks: Pick<GamePicksResponse, 'games'>): PickEmTeam | null {
  for (const game of gamePicks.games) {
    const pickedId = game.pick?.sportEventParticipantId;
    const team = gameTeams(game).find((candidate) => candidate !== null && candidate.sportEventParticipantId === pickedId);
    if (team) {
      return team;
    }
  }
  return null;
}

/** The entry's own week, still in draft after its first kickoff: it scores nothing. */
export function missedWeek(gamePicks: Pick<GamePicksResponse, 'games' | 'ownEntry' | 'status'>): boolean {
  return gamePicks.ownEntry
    && gamePicks.status === ContestEntryStatus.DRAFT
    && gamePicks.games.some((game) => game.locked);
}

/** A pick of the team, keeping the game's confidence value in a confidence pool. */
export function teamPick(game: PickEmGame, team: PickEmTeam, mode: GamePicksResponse['mode']): GamePickWrite {
  return {
    sportEventRoundMatchId: game.sportEventRoundMatchId,
    sportEventParticipantId: team.sportEventParticipantId,
    ...(mode === PickEmMode.CONFIDENCE ? { confidence: game.pick?.confidence ?? null } : {}),
  };
}

/**
 * The picks that give a game a confidence value. A value is used once, so when another game the
 * entry can still change holds it, the two swap in one save: that game takes this one's old value,
 * or none. A game that has kicked off keeps its value, and the repeat is the entry's to fix.
 */
export function confidencePicks(games: readonly PickEmGame[], game: PickEmGame, value: number | null): GamePickWrite[] {
  if (!game.pick) {
    return [];
  }
  const picks: GamePickWrite[] = [{
    sportEventRoundMatchId: game.sportEventRoundMatchId,
    sportEventParticipantId: game.pick.sportEventParticipantId,
    confidence: value,
  }];
  const holder = value === null
    ? undefined
    : games.find((other) => other.sportEventRoundMatchId !== game.sportEventRoundMatchId && !other.locked && other.pick?.confidence === value);
  if (holder?.pick) {
    picks.push({
      sportEventRoundMatchId: holder.sportEventRoundMatchId,
      sportEventParticipantId: holder.pick.sportEventParticipantId,
      confidence: game.pick.confidence,
    });
  }
  return picks;
}

/**
 * The confidence values a game's pick may take: 1 to the week's game count, largest first, leaving out the values held
 * by games that have kicked off, since those picks can no longer give their value up.
 */
export function confidenceOptions(gamePicks: Pick<PickEmWeek, 'gameCount' | 'games'>, game: PickEmGame): number[] {
  const { gameCount, games } = gamePicks;
  const held = new Set(games.flatMap((other) => (
    other.sportEventRoundMatchId !== game.sportEventRoundMatchId && other.locked && other.pick?.confidence != null
      ? [other.pick.confidence]
      : []
  )));
  return Array.from({ length: gameCount }, (_, index) => gameCount - index).filter((value) => !held.has(value));
}

/** What still keeps a confidence week from submitting: picks with no value, and values used twice. */
function confidenceHint(gamePicks: GamePicksResponse): string | null {
  const values = gamePicks.games.flatMap((game) => (game.pick ? [game.pick.confidence] : []));
  const missing = values.filter((value) => value === null).length;
  if (missing > 0) {
    return displayString('page.contests.weekRankEvery', { total: gamePicks.gameCount, missing });
  }
  if (new Set(values).size < values.length) {
    return displayString('page.contests.weekUseOnce', { total: gamePicks.gameCount });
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
export function seasonWeeks(gamePicks: Pick<GamePicksResponse, 'survivor'>): SlotWeek[] {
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


