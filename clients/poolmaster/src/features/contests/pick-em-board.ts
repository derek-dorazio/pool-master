import { MatchStatus } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { PickEmBoardGameDto, PickEmLeaderboardResponse, EventFieldTeamDto } from '@/lib/api';
import { formatPlace, type PeekFact } from '@/features/shared/ui';
import { logger } from '@/lib/logger';
import { billedPickSides, isTied, opposingSide, winningSide } from '@/lib/match-sides';

/**
 * The pick'em season board's pieces (#1751), apart from how they are drawn: each week's cell for
 * an entry, with its medal and the peek that says how the week went, and the current week's games
 * an opened entry lists, each with the entry's pick on it.
 */

type PickEmBoard = PickEmLeaderboardResponse;
type PickEmBoardWeek = PickEmBoard['weeks'][number];
type PickEmBoardEntryWeek = PickEmBoard['entries'][number]['weeks'][number];
export type PickEmBoardPick = PickEmBoard['entries'][number]['currentWeekPicks'][number];

/** The week's top three, by place: a place shared is a medal shared. */
const MEDALS: Readonly<Record<number, string>> = { 1: '🥇', 2: '🥈', 3: '🥉' };

/** Kept on one line: a score's dash never breaks it. */
const SCORE_DASH = '–⁠';

export interface PickEmWeekCellView {
  /** The picks right so far; a dash for a week not started or not submitted. */
  text: string;
  medal: string | null;
  /** What the week's peek says, once the entry has a week to tell. */
  peek: { title: string; facts: PeekFact[] } | null;
}

/** A week's place, as every place reads ("1st", or "T2" for a shared 2nd); none before the week has one. */
function weekPlace(cell: Pick<PickEmBoardEntryWeek, 'position' | 'tied'>): string | null {
  return cell.position === null ? null : formatPlace({ position: cell.position, tied: cell.tied });
}

/**
 * The weeks the board has a column for: every week under way or played, and the week it is on,
 * so a week still to come shows no column of dashes.
 */
export function pickEmShownWeeks(board: Pick<PickEmBoard, 'currentWeekId' | 'weeks'>): PickEmBoardWeek[] {
  return board.weeks.filter((week) => week.started || week.contestSeasonSlotId === board.currentWeekId);
}

/**
 * One entry's cell for one week: how many of its picks came true so far, a medal for the week's
 * top three, and a peek with its place among the entries the week placed and the picks it missed.
 */
export function pickEmWeekCell(week: PickEmBoardWeek, cell: PickEmBoardEntryWeek | undefined): PickEmWeekCellView {
  if (!cell || cell.correctPickCount === null) {
    return { text: '—', medal: null, peek: null };
  }
  const place = weekPlace(cell);
  return {
    text: String(cell.correctPickCount),
    medal: cell.position === null ? null : MEDALS[cell.position] ?? null,
    peek: {
      title: week.name,
      facts: [
        { label: displayString('page.contests.pickEmBoardRight'), value: displayString('page.contests.pickEmBoardOf', { n: cell.correctPickCount, total: week.gameCount }) },
        ...(place ? [{ label: displayString('page.contests.pickEmBoardPlace'), value: displayString('page.contests.pickEmBoardOf', { n: place, total: week.placedEntryCount }) }] : []),
        {
          label: displayString('page.contests.pickEmBoardMissed'),
          value: cell.missedPicks.length > 0 ? cell.missedPicks.map((miss) => miss.teamName).join(', ') : displayString('page.contests.pickEmBoardNone'),
        },
      ],
    },
  };
}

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
function teamLabel(team: Pick<WeekGameTeam, 'name' | 'shortName'>): string {
  return team.shortName ?? team.name;
}

/** A side's team as a game row names it, or that it is still to be decided. */
function sideLabel(side: WeekGameSide | undefined): string {
  return side?.team ? teamLabel(side.team) : displayString('page.contests.pickEmBoardToBeDecided');
}

/**
 * The week's games an opened entry lists, in the order the API sends them (its pick screen's: by
 * kickoff), each named by its teams, with its result once played, else when it kicks off.
 */
export function pickEmBoardGames(games: readonly WeekGame[], formatKickoff: (startsAt: string) => string): PickEmBoardGame[] {
  return games.map((game) => {
    const { first, second, isNeutralSite } = billedPickSides(game);
    const joiner = isNeutralSite ? displayString('word.matchupVs') : displayString('word.matchupAt');
    return { id: game.sportEventRoundMatchId, matchup: `${sideLabel(first)} ${joiner} ${sideLabel(second)}`, progress: gameProgress(game, formatKickoff), status: game.status };
  });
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
      return displayString('page.contests.pickEmBoardToBeDecided');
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
