import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { HomeAway, type LeaderboardKind, MatchSideOutcome, MatchStatus, SurvivorWeekOutcome } from '@poolmaster/contract';
import type { ContestEntryStandingDetailDto, ContestEntryStandingSummaryDto, SurvivorLeaderboardResponse } from '@/lib/api';

/**
 * The survivor leaderboard's reading of its rows (#1757, #4097): what follows each entry's In or Out,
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
 * What follows "In" or "Out" in the badge under an entry's name: "2 lives" in a two-life contest
 * before a loss, "1 life left" after one (#1754), or "Week 9", the week that put it out. Undefined
 * in a one-life contest, once the contest is over, and where the board names no such week.
 */
export function survivorStandingDetail(
  { alive, eliminatedInSlotId, livesLeft }: Pick<SurvivorStanding, 'alive' | 'eliminatedInSlotId' | 'livesLeft'>,
  board: Pick<SurvivorLeaderboardResponse, 'rules' | 'weeks'>,
): string | undefined {
  if (!alive) {
    // The week that put it out is keyed by its covered slot and named as the board names it (#2634).
    return board.weeks.find((candidate) => candidate.contestSeasonSlotId === eliminatedInSlotId)?.name;
  }
  if (livesLeft === null || board.rules.lives === 1) return undefined;
  const lives = displayString('page.contests.survLives', { count: livesLeft });
  return livesLeft < board.rules.lives ? displayString('page.contests.survLivesLeft', { lives }) : lives;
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
 * The words for a week that cost the entry, by how the API says its game ended: a settled week
 * sends no scores to tell a tie by. One whose game was corrected since still reads lost, as the
 * week's saved outcome says.
 */
const LOST_WEEK_WORDS = {
  [MatchSideOutcome.LOST]: 'page.contests.survLost',
  [MatchSideOutcome.PENDING]: 'page.contests.survLost',
  [MatchSideOutcome.TIED]: 'page.contests.survTied',
  [MatchSideOutcome.WON]: 'page.contests.survLost',
} as const;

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
  return displayString(LOST_WEEK_WORDS[game.outcome], { score, after: afterLoss(pick.outcome) });
}
