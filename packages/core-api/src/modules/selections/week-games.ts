/**
 * A week's games as a screen shows them (#3140): each side's team, where it plays and how it came
 * out. The pick screen and the pick'em board's current week both answer from here, so a game reads
 * the same on both and no client joins the event's games, field and results itself.
 */
import {
  MatchStatus,
  matchHomeAwayOf,
  matchScheduleNaming,
  matchScoreOf,
  type HomeAway,
  type MatchSideOutcome,
  type ScheduleNaming,
  type SportLeagueParticipant,
  type SportEventParticipant,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchSchedule,
  type SportEventRoundMatchStructure,
} from '@poolmaster/shared/domain';
import { byKickoffThenPlace } from './prediction-engines/prediction-engine';

export interface GamePickTeam {
  sportEventParticipantId: string;
  participantId: string;
  name: string;
  /** The team's short name ("KC") where it has one (#3140). */
  shortName: string | null;
  /** The team's seed in the event, where the event seeds its field (#1753). */
  seedNumber: number | null;
}

/** A field row as a game names its team. */
export function gamePickTeamOf(
  row: Pick<SportEventParticipant, 'id' | 'participantId' | 'seedNumber'>,
  participant: Pick<SportLeagueParticipant, 'name' | 'shortName'> | undefined,
): GamePickTeam {
  return {
    sportEventParticipantId: row.id,
    participantId: row.participantId,
    name: participant?.name ?? '',
    shortName: participant?.shortName ?? null,
    seedNumber: row.seedNumber ?? null,
  };
}

/** The field rows a week's games seat, each once; a side still to be decided seats none. */
export function weekGameFieldRowIds(matches: readonly Pick<SportEventRoundMatchStructure, 'sides'>[]): string[] {
  return [...new Set(matches.flatMap((match) => match.sides.flatMap((side) => side.sportEventParticipantId ?? [])))];
}

/** A side's team by its field row, from `teams`: null for a side still to be decided. */
export function teamByFieldRow(teams: ReadonlyMap<string, GamePickTeam>): (fieldRowId: string | null) => GamePickTeam | null {
  return (fieldRowId) => (fieldRowId === null ? null : teams.get(fieldRowId) ?? null);
}

/** One side of a game as a week's games show it: where it plays game 1, its team, and its result. */
export interface WeekGameSide {
  sideNumber: number;
  /** Where the side plays the game's Game 1; NONE at a neutral site, or until the feed says. */
  homeAway: HomeAway;
  /** The team really on the side; null until it is decided. */
  team: GamePickTeam | null;
  outcome: MatchSideOutcome;
}

/** A side as the pick'em board's current week shows it: with its score. */
export interface ScoredWeekGameSide extends WeekGameSide {
  /** The side's score, summed from its games; null until it has one, and for a settled week, whose board shows none (#4052). */
  score: number | null;
}

/** A game's sides given its teams (`teamByFieldRow`, null for a side still to be decided), as a schedule names them (`matchScheduleNaming`). */
type WeekGameSidesByTeam<Side extends WeekGameSide> = (teamOf: (fieldRowId: string | null) => GamePickTeam | null) => ScheduleNaming<Side>;

/** A game's sides in schedule order, as the pick screen shows them: no score (#4064). */
export function weekGameSidesOf(match: Pick<SportEventRoundMatchSchedule, 'sides' | 'games'>): WeekGameSidesByTeam<WeekGameSide> {
  const { isNeutralSite, sides } = matchScheduleNaming(match);
  return (teamOf) => ({
    isNeutralSite,
    sides: sides.map((side) => ({
      sideNumber: side.sideNumber,
      homeAway: matchHomeAwayOf(match, side.sideNumber),
      team: teamOf(side.sportEventParticipantId),
      outcome: side.outcome,
    })),
  });
}

/** A game's sides, each with its score. */
function withScores({ isNeutralSite, sides }: ScheduleNaming<WeekGameSide>, scoreOf: (side: WeekGameSide) => number | null): ScheduleNaming<ScoredWeekGameSide> {
  return { isNeutralSite, sides: sides.map((side) => ({ ...side, score: scoreOf(side) })) };
}

/** A settled week's sides on the pick'em board (#4052): their score is not read, so none is shown. */
export function settledWeekGameSidesOf(match: Pick<SportEventRoundMatchSchedule, 'sides' | 'games'>): WeekGameSidesByTeam<ScoredWeekGameSide> {
  return (teamOf) => withScores(weekGameSidesOf(match)(teamOf), () => null);
}

/** A live week's sides on the pick'em board in schedule order, each with its score. */
export function scoredWeekGameSidesOf(match: Pick<SportEventRoundMatchResults, 'sides' | 'games' | 'slot'>): WeekGameSidesByTeam<ScoredWeekGameSide> {
  return (teamOf) => withScores(weekGameSidesOf(match)(teamOf), (side) => matchScoreOf(match, side.sideNumber));
}

/**
 * The games a pick'em board shows for its current week (#3140): the week's own slot's games, never
 * a cancelled one, by kickoff then place, each with its kickoff. Unlike the games an entry picks
 * (`contestPickedGames`), which in a pool that voids picks leaves out a game postponed in the week,
 * the board keeps a postponed game so it shows with its Postponed chip (#1791) while its picks are
 * voided; a game moved to another week shows in that week's slot instead.
 */
export function boardWeekGames<Match extends Pick<SportEventRoundMatchStructure, 'status' | 'slot' | 'scheduledDate' | 'matchNumber' | 'roundNumber'>>(
  matches: readonly Match[],
  seasonSlotId: string,
  eventStart: Date,
): Array<{ match: Match; kickoff: Date; kickoffScheduled: boolean }> {
  return matches
    .filter((match) => match.slot.seasonSlotId === seasonSlotId && match.status !== MatchStatus.CANCELLED)
    .map((match) => ({ match, ...weekGameKickoff(match, eventStart) }))
    .sort(byKickoffThenPlace);
}

/** When a game starts as a week's games show it: its scheduled time, else its event's start. */
export function weekGameKickoff(match: Pick<SportEventRoundMatchStructure, 'scheduledDate'>, eventStart: Date): { kickoff: Date; kickoffScheduled: boolean } {
  return { kickoff: match.scheduledDate ?? eventStart, kickoffScheduled: match.scheduledDate !== null };
}
