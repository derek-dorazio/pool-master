import { MatchStatus } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { PickEmBoardGameDto, EventFieldTeamDto } from '@/lib/api';
import { logger } from '@/lib/logger';
import { billedPickSides, isTied, opposingSide, winningSide } from '@/lib/match-sides';

/** A pick'em week's games as an entry's opened row and page list them (#1751), apart from how they are drawn, with the teams a pick is named by. */

/** Kept on one line: a score's dash never breaks it. */
const SCORE_DASH = '–⁠';

/** A week's game as the API sends it (#3140): the board's current week, with its scores, or a week's pick screen, which has none. */
type WeekGame = Pick<PickEmBoardGameDto, 'sportEventRoundMatchId' | 'status' | 'kickoff' | 'kickoffScheduled'> & { sides: readonly WeekGameSide[] };
type BoardGameSide = PickEmBoardGameDto['sides'][number];
type WeekGameSide = Omit<BoardGameSide, 'score'> & Partial<Pick<BoardGameSide, 'score'>>;
type WeekGameTeam = NonNullable<WeekGameSide['team']>;

/** One of the week's games: its id and status (for the shared Postponed chip, #1791) as the API sends them. */
export interface PickEmBoardGame extends Pick<WeekGame, 'status'> {
  id: string;
  /** "BUF at KC", or "BUF vs KC" at a neutral site. */
  matchup: string;
  /** The result ("KC 27–20", or "KC won" in a settled week, whose scores the board leaves out), "Playing now", or the kickoff. */
  progress: string;
}

/** A team as a game row names it: by its short name where it has one, so a game fits a phone row. */
export function teamLabel(team: Pick<WeekGameTeam, 'name' | 'shortName'>): string {
  return team.shortName ?? team.name;
}

/** A side's team as a game row names it, or that it is still to be decided. */
function sideLabel(side: WeekGameSide | undefined): string {
  return side?.team ? teamLabel(side.team) : displayString('word.sideToBeDecided');
}

/**
 * The line that names a game by its teams, "BUF at KC", or "BUF vs KC" where neither side is home
 * or away (a neutral site): the one the pick screen and the contest page both print (#3459).
 */
export function matchupLine(game: { sides: readonly WeekGameSide[] }): string {
  const { first, second, isNeutralSite } = billedPickSides(game);
  const joiner = isNeutralSite ? displayString('word.matchupVs') : displayString('word.matchupAt');
  return `${sideLabel(first)} ${joiner} ${sideLabel(second)}`;
}

/**
 * The week's games an opened entry lists, in the order the API sends them (its pick screen's: by
 * kickoff), each named by its teams, with its result once played, else when it kicks off.
 */
export function pickEmBoardGames(games: readonly WeekGame[], formatKickoff: (startsAt: string) => string): PickEmBoardGame[] {
  return games.map((game) => ({ id: game.sportEventRoundMatchId, matchup: matchupLine(game), progress: gameProgress(game, formatKickoff), status: game.status }));
}

function gameProgress(game: WeekGame, formatKickoff: (startsAt: string) => string): string {
  if (game.status === MatchStatus.COMPLETED) {
    const winner = winningSide(game);
    if (winner) {
      const loser = opposingSide(game, winner.sideNumber);
      return winner.score != null && loser?.score != null
        ? `${sideLabel(winner)} ${String(winner.score)}${SCORE_DASH}${String(loser.score)}`
        : displayString('page.contests.pickEmBoardWon', { team: sideLabel(winner) });
    }
    const { first, second } = billedPickSides(game);
    if (isTied(game)) {
      return displayString('page.contests.pickEmBoardTie', { score: first?.score != null && second?.score != null ? ` ${String(second.score)}${SCORE_DASH}${String(first.score)}` : '' });
    }
  }
  if (game.status === MatchStatus.IN_PROGRESS) {
    return displayString('page.contests.pickEmBoardPlayingNow');
  }
  return game.kickoffScheduled ? formatKickoff(game.kickoff) : displayString('page.contests.pickEmBoardTimeToBeSet');
}

/** The week's teams by field row, as its game rows name them: what a pick, which names a field row, is shown as. */
export function teamNamesOfGames(games: readonly WeekGame[]): ReadonlyMap<string, string> {
  return new Map(games.flatMap((game) => game.sides.flatMap((side) => (side.team ? [[side.team.sportEventParticipantId, teamLabel(side.team)] as const] : []))));
}

/** The field's teams by field row, by short name where a team has one, so a game fits a phone row. */
export function teamNamesOf(field: readonly EventFieldTeamDto[]): ReadonlyMap<string, string> {
  return new Map(field.map((row) => [row.id, row.participant.shortName ?? row.participant.name]));
}

/** What a team the field doesn't hold is called: a gap in the data, not a side to be decided. */
const UNKNOWN_TEAM = '—';

/**
 * A team's name by its field row, from `teamNamesOf`. A side not yet decided says so; a field row
 * the field doesn't hold is a gap in the data, so it shows a dash and is passed to `onMissing`.
 */
export function teamNameIn(names: ReadonlyMap<string, string>, onMissing?: (fieldRowId: string) => void) {
  return (fieldRowId: string | null): string => {
    if (fieldRowId === null) {
      return displayString('word.sideToBeDecided');
    }
    const name = names.get(fieldRowId);
    if (name === undefined) {
      onMissing?.(fieldRowId);
      return UNKNOWN_TEAM;
    }
    return name;
  };
}

/** The field rows already reported missing, by event, so a poll doesn't log the same gap again. */
const reportedMissingTeams = new Set<string>();

/** Logs, once per event and field row, a team a game or pick names that the event's field doesn't hold. */
export function reportMissingTeam(sportEventId: string) {
  return (fieldRowId: string) => {
    const key = `${sportEventId}:${fieldRowId}`;
    if (reportedMissingTeams.has(key)) {
      return;
    }
    reportedMissingTeams.add(key);
    logger.warn({ action: 'pickEm.team.missingFromField', data: { sportEventId, fieldRowId } }, 'A pick\'em game or pick names a team the event\'s field does not hold');
  };
}

/** A pick named as the board names teams. */
export function pickLabel(sportEventParticipantId: string, teamName: (fieldRowId: string | null) => string): string {
  return teamName(sportEventParticipantId);
}
