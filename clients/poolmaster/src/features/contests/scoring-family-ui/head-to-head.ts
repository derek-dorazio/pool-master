import { displayString } from '@poolmaster/contract/display-strings';
/**
 * Head to head's leaderboard (knockout brackets, #699, #1748): after the total, a Wins column, an
 * Upset column when the contest scores an upset bonus, and a Status chip saying whether the team
 * is still in, or the round it went out in. A team's Wins open every game it played and its next
 * one, as its pick's knockout block gives them (#3140), and the entry's Stats switch puts its
 * latest game under its name. A pick's total is its knockout round points, shown as the API's
 * text for them. Until the bracket has a result no team has points.
 */

import { MatchSideOutcome, ParticipantStandingStatus, type Sport, sportVocabulary, SportEventParticipantStatus } from '@poolmaster/contract';
import type { LeaderboardContext, LeaderboardDetailCell, LeaderboardDetailColumn, LeaderboardPickDetail, ScoringFamilyUi } from './types';

/** The words for how a game went, by the outcome the API sends. */
const RESULT_VERB = {
  [MatchSideOutcome.WON]: 'page.contests.h2hBeat',
  [MatchSideOutcome.LOST]: 'page.contests.h2hLostTo',
  [MatchSideOutcome.TIED]: 'page.contests.h2hDrewWith',
} as const;

/** A picked team as its row reads it: who it is in, how it stands, and its games with each opponent by name. */
export interface KnockoutTeam {
  name: string;
  /** Its points as the API shows them; null while the bracket has no result. */
  total: string | null;
  fieldStatus: SportEventParticipantStatus;
  standingStatus: ParticipantStandingStatus | null;
  /** Null before the team has any knockout result. */
  knockout: {
    wins: number;
    upsetBonusPoints: number;
    isAlive: boolean;
    outInRoundNumber: number | null;
    games: ReadonlyArray<{ roundNumber: number; opponent: string; outcome: keyof typeof RESULT_VERB }>;
    nextGame: { roundNumber: number; opponent: string; startsAt: string | null; inProgress: boolean } | null;
  } | null;
}

/** "beat Gonzaga", "lost to Arizona", "drew with Ghana": how a game went, never its score. */
function describeResult({ opponent, outcome }: { opponent: string; outcome: keyof typeof RESULT_VERB }): string {
  return displayString(RESULT_VERB[outcome], { opponent });
}

/** An opponent as a team's games name it: by its short name where it has one, so a result fits a phone row, or that it is still to be decided. */
export function opponentLabel(opponent: { name: string; shortName: string | null } | null | undefined): string {
  return opponent ? opponent.shortName ?? opponent.name : displayString('page.contests.h2hTbd');
}

/**
 * The Status chip: the champion, "In" for a team still in the bracket, "Out · Sweet 16" for one
 * knocked out (the round the API says it lost in, where the board names rounds), the sport's word
 * for a withdrawn team, or null (a dash) before the team has any knockout result.
 */
function knockoutStatus(
  { fieldStatus, knockout, standingStatus }: Pick<KnockoutTeam, 'fieldStatus' | 'standingStatus'> & { knockout: Pick<NonNullable<KnockoutTeam['knockout']>, 'isAlive' | 'outInRoundNumber'> | null },
  sport: Sport,
  context?: LeaderboardContext,
): Pick<LeaderboardDetailCell, 'text' | 'chip'> {
  if (fieldStatus !== SportEventParticipantStatus.ACTIVE) {
    return { text: sportVocabulary(sport).withdrawn, chip: 'neutral' };
  }
  if (standingStatus === ParticipantStandingStatus.COMPLETE) {
    return { text: displayString('page.contests.h2hChampion'), chip: 'success' };
  }
  if (!knockout) {
    return { text: null };
  }
  if (knockout.isAlive) {
    return { text: displayString('page.contests.h2hIn'), chip: 'success' };
  }
  const outIn = knockout.outInRoundNumber;
  return { text: outIn !== null && context ? displayString('page.contests.h2hOutRound', { round: context.roundName(outIn) }) : displayString('page.contests.h2hOut'), chip: 'neutral' };
}

export function knockoutColumns(showsBonus: boolean): LeaderboardDetailColumn[] {
  return [
    { key: 'wins', label: displayString('page.contests.h2hWins'), testId: 'contest-leaderboard-wins-header', width: 'minmax(48px,0.3fr)' },
    ...(showsBonus
      ? [{ key: 'upset-bonus', label: displayString('page.contests.h2hUpset'), testId: 'contest-leaderboard-upset-bonus-header', width: 'minmax(56px,0.3fr)' }]
      : []),
    { key: 'status', label: displayString('page.contests.h2hStatus'), testId: 'contest-leaderboard-status-header', width: 'minmax(128px,0.6fr)' },
  ];
}

/** The team's games a peek on its wins lists, in play order, then its next one. */
function gameFacts(knockout: NonNullable<KnockoutTeam['knockout']>, context: LeaderboardContext): Array<{ label: string; value: string }> {
  const { games, nextGame } = knockout;
  const played = games.map((game) => ({ label: context.roundName(game.roundNumber), value: describeResult(game) }));
  if (!nextGame) {
    return played;
  }
  const when = nextGame.inProgress
    ? displayString('page.contests.h2hPlayingNow')
    : nextGame.startsAt === null ? displayString('page.contests.h2hTimeToBeSet') : context.formatStart(nextGame.startsAt);
  return [...played, { label: context.roundName(nextGame.roundNumber), value: displayString('page.contests.h2hNext', { opponent: nextGame.opponent, when }) }];
}

/** The team's game of the furthest round it has a result in: a team plays each round once. */
function latestGameOf(knockout: NonNullable<KnockoutTeam['knockout']>) {
  const furthestRound = Math.max(...knockout.games.map((game) => game.roundNumber));
  return knockout.games.find((game) => game.roundNumber === furthestRound);
}

/** One team's row after its name: its points, its wins with their games behind them, its upset bonus, its status, and its latest game as the stat line. */
export function knockoutPickDetail(
  entryId: string,
  pickId: string,
  team: KnockoutTeam,
  { context, showsBonus, sport }: { context?: LeaderboardContext; showsBonus: boolean; sport: Sport },
): LeaderboardPickDetail {
  const { knockout, total } = team;
  // Until the bracket has a result no team has points, nor wins to show.
  const scored = total === null ? null : knockout;
  const facts = knockout && context ? gameFacts(knockout, context) : [];
  const latest = knockout ? latestGameOf(knockout) : undefined;
  return {
    total,
    detailCells: [
      {
        key: 'wins',
        testId: `contest-leaderboard-pick-wins-${entryId}-${pickId}`,
        text: scored ? String(scored.wins) : null,
        peek: facts.length === 0 ? undefined : { title: team.name, facts },
      },
      ...(showsBonus
        ? [{
          key: 'upset-bonus',
          testId: `contest-leaderboard-pick-upset-bonus-${entryId}-${pickId}`,
          text: scored && scored.upsetBonusPoints > 0 ? `+${String(scored.upsetBonusPoints)}` : null,
        }]
        : []),
      { key: 'status', testId: `contest-leaderboard-pick-status-${entryId}-${pickId}`, ...knockoutStatus(team, sport, context) },
    ],
    statLine: latest && context ? `${context.roundName(latest.roundNumber)}: ${describeResult(latest)}` : undefined,
  };
}

export const headToHeadUi: ScoringFamilyUi = {
  // The tiebreaker (one total-points prediction) arrives with bracket pools.
  leaderboard(response, sport, context) {
    const showsBonus = response.upsetBonus;
    const field = new Map(response.participants.map((row) => [row.id, { name: row.participant.name, shortName: row.participant.shortName ?? null }]));
    const nameOf = (id: string | null) => opponentLabel(id === null ? null : field.get(id));
    return {
      detailColumns: knockoutColumns(showsBonus),
      footnote: null,
      pickDetail(entryId, pick, participant) {
        const { knockout } = pick;
        return knockoutPickDetail(entryId, pick.pickId, {
          name: participant.participant.name,
          total: knockout?.pointsText ?? null,
          fieldStatus: participant.status,
          standingStatus: participant.standing?.status ?? null,
          // The team's results and its next game are the API's (#3140), in play order.
          knockout: knockout && {
            ...knockout,
            games: knockout.games.map((game) => ({ ...game, opponent: nameOf(game.opponentId) })),
            nextGame: knockout.nextGame && { ...knockout.nextGame, opponent: nameOf(knockout.nextGame.opponentId) },
          },
        }, { context, showsBonus, sport });
      },
    };
  },
};
