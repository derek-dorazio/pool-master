import { displayString } from '@poolmaster/shared/display-strings';
import { HomeAway, MatchStatus, SportEventStatus, SurvivorWeekOutcome } from '@poolmaster/shared/domain';
import type { SurvivorLeaderboardResponse } from '@/lib/api';

/**
 * The survivor leaderboard's reading of its rows (#1757): what each entry's status chip says,
 * what each week's cell shows, and the game and result lines of an opened entry's weeks.
 */

export type SurvivorRow = SurvivorLeaderboardResponse['entries'][number];
export type SurvivorWeek = SurvivorLeaderboardResponse['weeks'][number];
export type SurvivorPick = SurvivorRow['weeks'][number];

/** What a week is called on the board: its event's name, or a playoff round's name (#785). */
export type SurvivorWeekName = (week: SurvivorWeek) => string;

/** Between two scores, a dash that never breaks across lines. */
const SCORE_DASH = '–⁠';

/** How many of an opened entry's weeks show; earlier ones open from one line. */
export const SURVIVOR_SHOWN_WEEKS = 6;

/** The entry's pick for a week of the board, if it has a cell there. */
export function survivorPickOf(entry: SurvivorRow, week: Pick<SurvivorWeek, 'contestSeasonSlotId'>): SurvivorPick | undefined {
  return entry.weeks.find((cell) => cell.contestSeasonSlotId === week.contestSeasonSlotId);
}

/**
 * The status chip under an entry's name: "In", "In · 2 lives" in a two-life contest before a loss,
 * "In · 1 life left" after one (#1754), or "Out · Week 9" naming the week that put it out ("Out"
 * where the board names no week).
 */
export function survivorStatusLabel(
  entry: Pick<SurvivorRow, 'alive' | 'eliminatedInSlotId' | 'livesLeft' | 'livesLost'>,
  weeks: readonly SurvivorWeek[],
  weekName: SurvivorWeekName,
): string {
  if (entry.alive) {
    if (entry.livesLost > 0) {
      return displayString('page.contests.survInLivesLeft', { lives: displayString('page.contests.survLives', { count: entry.livesLeft }) });
    }
    return entry.livesLeft > 1 ? displayString('page.contests.survInLives', { lives: displayString('page.contests.survLives', { count: entry.livesLeft }) }) : displayString('page.contests.survIn');
  }
  // The week that put it out is keyed by its covered slot and named as the board names it (#2634).
  const week = weeks.find((candidate) => candidate.contestSeasonSlotId === entry.eliminatedInSlotId);
  return week === undefined ? displayString('page.contests.survOut') : displayString('page.contests.survOutWeek', { week: weekName(week) });
}

/** A pick's team as the board writes it: its code ("KC"), or its name where it has none. */
function teamLabel(pick: Pick<SurvivorPick, 'team' | 'teamShortName'>): string | null {
  return pick.teamShortName ?? pick.team;
}

function isLost(outcome: SurvivorPick['outcome']): boolean {
  return outcome === SurvivorWeekOutcome.LIFE_LOST || outcome === SurvivorWeekOutcome.ELIMINATED;
}

/** What one entry's cell for one week shows. */
export type SurvivorCellView =
  | { kind: 'blank' }
  | { kind: 'hidden' }
  | { kind: 'missed' }
  | { kind: 'pick'; label: string; tone: 'survived' | 'lost' | 'pending' };

/**
 * An entry's cell for a week: its team, green once survived and red once lost; 🔒 while another
 * entry's pick waits for its game's kickoff, though the viewer's own (`ownTeam`) shows; ✗ for a
 * week lost with no pick; blank for a week not reached, or after the entry went out.
 */
export function survivorCellView(pick: SurvivorPick | undefined, ownTeam: string | null): SurvivorCellView {
  if (!pick) {
    return { kind: 'blank' };
  }
  const label = teamLabel(pick);
  if (label === null) {
    if (pick.outcome === SurvivorWeekOutcome.PENDING) {
      return ownTeam === null ? { kind: 'hidden' } : { kind: 'pick', label: ownTeam, tone: 'pending' };
    }
    return isLost(pick.outcome) ? { kind: 'missed' } : { kind: 'blank' };
  }
  if (pick.outcome === SurvivorWeekOutcome.SURVIVED) {
    return { kind: 'pick', label, tone: 'survived' };
  }
  return { kind: 'pick', label, tone: isLost(pick.outcome) ? 'lost' : 'pending' };
}

/** The word between the picked team and its opponent, by where the picked team played. */
function survivorGameJoiner(homeAway: HomeAway): string {
  if (homeAway === HomeAway.HOME) return displayString('word.pickedAtHome');
  return homeAway === HomeAway.AWAY ? displayString('word.pickedAway') : displayString('word.pickedAtNeutralSite');
}

/** A pick's game as an opened entry lists it: "KC v BUF" at home, "KC at BUF" away, "KC vs BUF" at a neutral site. */
export function survivorGameLine(pick: SurvivorPick): string {
  const team = teamLabel(pick);
  if (team === null) {
    return isLost(pick.outcome) ? displayString('page.contests.survNoPick') : displayString('page.contests.survHidden');
  }
  if (!pick.game) {
    return team;
  }
  const opponent = pick.game.opponentShortName ?? pick.game.opponent;
  const joiner = survivorGameJoiner(pick.game.homeAway);
  return `${team} ${joiner} ${opponent}`;
}

/** What a lost week left the entry: its lives left, or out. */
function afterLoss(livesLeft: number | null): string {
  return livesLeft !== null && livesLeft > 0 ? displayString('page.contests.survLivesLeft', { lives: displayString('page.contests.survLives', { count: livesLeft }) }) : displayString('page.contests.survOut');
}

/**
 * The muted line under a week's game: "✓ Won 27–20", "✗ Lost 20–24 · 1 life left", the kickoff
 * of a game still to come, or "Playing now". `livesLeft` is what a lost week left the entry.
 */
export function survivorResultLine(pick: SurvivorPick, livesLeft: number | null, formatKickoff: (startsAt: string) => string): string {
  const { game } = pick;
  if (teamLabel(pick) === null) {
    return isLost(pick.outcome) ? displayString('page.contests.survNoPickAfter', { after: afterLoss(livesLeft) }) : displayString('page.contests.survHidden');
  }
  if (!game) {
    return '';
  }
  if (game.status === MatchStatus.CANCELLED) {
    return displayString('page.contests.survCancelled');
  }
  if (game.status === MatchStatus.IN_PROGRESS) {
    return displayString('page.contests.survPlayingNow');
  }
  if (game.status !== MatchStatus.COMPLETED) {
    return game.scheduledDate === null ? displayString('page.contests.survTimeToBeSet') : formatKickoff(game.scheduledDate);
  }
  const score = game.teamScore !== null && game.opponentScore !== null ? ` ${game.teamScore}${SCORE_DASH}${game.opponentScore}` : '';
  if (pick.outcome === SurvivorWeekOutcome.SURVIVED) {
    return displayString('page.contests.survWon', { score });
  }
  const tied = game.teamScore !== null && game.teamScore === game.opponentScore;
  return tied ? displayString('page.contests.survTied', { score, after: afterLoss(livesLeft) }) : displayString('page.contests.survLost', { score, after: afterLoss(livesLeft) });
}

/** One week of an opened entry: the week, its pick, and for a lost week the lives it left. */
export type SurvivorDetailWeek = { week: SurvivorWeek; pick: SurvivorPick; livesLeft: number | null };

/**
 * The weeks an opened entry lists, newest first: each week it has a pick or a result in, a lost
 * week with the lives it left (counted down from the lives the entry started with).
 */
export function survivorDetailWeeks(entry: SurvivorRow, weeks: readonly SurvivorWeek[]): SurvivorDetailWeek[] {
  let livesLeft = entry.livesLeft + entry.livesLost;
  const played: SurvivorDetailWeek[] = [];
  for (const week of weeks) {
    const pick = survivorPickOf(entry, week);
    if (!pick || (pick.outcome === null && teamLabel(pick) === null)) {
      continue;
    }
    if (isLost(pick.outcome)) {
      livesLeft -= 1;
    }
    played.push({ week, pick, livesLeft: isLost(pick.outcome) ? Math.max(livesLeft, 0) : null });
  }
  return played.reverse();
}

/**
 * The line that opens an entry's earlier weeks: its first and last by name, "Week 5 – Week 10"
 * (#2634: a contest from Week 5 starts there), or a playoff's "Earlier rounds".
 */
export function survivorEarlierLabel(weeks: readonly SurvivorWeek[]): string {
  if (weeks.some((week) => week.roundOfEvent)) {
    return displayString('word.earlierRounds');
  }
  // The board's weeks come in play order, numbered from 1; the numbers only order them.
  const inOrder = [...weeks].sort((left, right) => left.weekNumber - right.weekNumber);
  const first = inOrder.at(0);
  const last = inOrder.at(-1);
  if (first === undefined || last === undefined) {
    return '';
  }
  return first === last ? first.name : displayString('word.weekNameRange', { first: first.name, last: last.name });
}

/** The week the board is on: the latest week started, else the first; live while its games are under way. */
export function survivorCurrentWeek(weeks: readonly SurvivorWeek[]): { week: SurvivorWeek | null; isLive: boolean } {
  const week = [...weeks].reverse().find((candidate) => candidate.started) ?? weeks.at(0) ?? null;
  return { week, isLive: week !== null && week.started && week.status === SportEventStatus.IN_PROGRESS };
}
