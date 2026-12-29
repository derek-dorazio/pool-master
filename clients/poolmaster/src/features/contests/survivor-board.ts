import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { HomeAway, type LeaderboardKind, MatchStatus, SurvivorWeekOutcome } from '@poolmaster/contract';
import type { ContestEntryStandingDetailDto, ContestEntryStandingSummaryDto, SurvivorLeaderboardResponse } from '@/lib/api';

/**
 * The survivor leaderboard's reading of its rows (#1757, #4097): what each entry's status chip says,
 * and the game and result lines of an opened entry's week.
 */

/** What an entry's row says of its survivor season. */
export type SurvivorStanding = Extract<ContestEntryStandingSummaryDto['standing'], { kind: typeof LeaderboardKind.SURVIVOR }>;
type SurvivorPicks = Extract<ContestEntryStandingDetailDto['picks'], { kind: typeof LeaderboardKind.SURVIVOR }>;
type SurvivorOutcome = SurvivorPicks['outcome'];
type ShownPick = NonNullable<SurvivorPicks['pick']>;
/** What the lines of an opened entry's week read: how the week went and its pick, all null while none shows. */
export type SurvivorWeekPick = { outcome: SurvivorOutcome } & { [Key in keyof ShownPick]: ShownPick[Key] | null };

/** Between two scores, a dash that never breaks across lines. */
const SCORE_DASH = '–⁠';

/**
 * The status chip under an entry's name: "In", "In · 2 lives" in a two-life contest before a loss,
 * "In · 1 life left" after one (#1754), or "Out · Week 9" naming the week that put it out ("Out"
 * where the board names no week).
 */
export function survivorStatusLabel(
  { alive, eliminatedInSlotId, livesLeft }: Pick<SurvivorStanding, 'alive' | 'eliminatedInSlotId' | 'livesLeft'>,
  board: Pick<SurvivorLeaderboardResponse, 'rules' | 'weeks'>,
): string {
  if (alive) {
    if (livesLeft === null || board.rules.lives === 1) return displayString('page.contests.survIn');
    const lives = displayString('page.contests.survLives', { count: livesLeft });
    return livesLeft < board.rules.lives ? displayString('page.contests.survInLivesLeft', { lives }) : displayString('page.contests.survInLives', { lives });
  }
  // The week that put it out is keyed by its covered slot and named as the board names it (#2634).
  const week = board.weeks.find((candidate) => candidate.contestSeasonSlotId === eliminatedInSlotId);
  return week === undefined ? displayString('page.contests.survOut') : displayString('page.contests.survOutWeek', { week: week.name });
}

/** A pick's team as the board writes it: its code ("KC"), or its name where it has none. */
export function survivorPickLabel<Team extends string | null>(pick: { team: Team; teamShortName: string | null }): string | Team {
  return pick.teamShortName ?? pick.team;
}

function isLost(outcome: SurvivorOutcome): boolean {
  return outcome === SurvivorWeekOutcome.LIFE_LOST || outcome === SurvivorWeekOutcome.ELIMINATED;
}

/** The word between the picked team and its opponent, by where the picked team played. */
function survivorGameJoiner(homeAway: HomeAway): string {
  if (homeAway === HomeAway.HOME) return displayString('word.pickedAtHome');
  return homeAway === HomeAway.AWAY ? displayString('word.pickedAway') : displayString('word.pickedAtNeutralSite');
}

/** A pick's game as an opened entry lists it: "KC v BUF" at home, "KC at BUF" away, "KC vs BUF" at a neutral site. */
export function survivorGameLine(pick: SurvivorWeekPick): string {
  const team = survivorPickLabel(pick);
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

/** What a lost week cost the entry: a life, or its place in the contest. */
function afterLoss(outcome: SurvivorOutcome): string {
  return outcome === SurvivorWeekOutcome.LIFE_LOST ? enumLabel('SurvivorWeekOutcome', outcome) : displayString('page.contests.survOut');
}

/**
 * The muted line under a week's game: "✓ Won 27–20", "✗ Lost 20–24 · Out", the kickoff
 * of a game still to come, or "Playing now".
 */
export function survivorResultLine(pick: SurvivorWeekPick, formatKickoff: (startsAt: string) => string): string {
  const { game } = pick;
  if (survivorPickLabel(pick) === null) {
    return isLost(pick.outcome) ? displayString('page.contests.survNoPickAfter', { after: afterLoss(pick.outcome) }) : displayString('page.contests.survHidden');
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
  return tied ? displayString('page.contests.survTied', { score, after: afterLoss(pick.outcome) }) : displayString('page.contests.survLost', { score, after: afterLoss(pick.outcome) });
}
