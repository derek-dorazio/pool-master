import { displayString } from '@poolmaster/shared/display-strings';
/**
 * Head to head's leaderboard (knockout brackets, #699, #1748): after the total, a Wins column, an
 * Upset column when the contest scores an upset bonus, and a Status chip saying whether the team
 * is still in, or the round it went out in. A team's Wins open every game it played and its next
 * one, as its pick's knockout block gives them (#3140), and the entry's Stats switch puts its
 * latest game under its name. A pick's total is its knockout round points, shown as the API's
 * text for them. Until the bracket has a result no team has points.
 */

import {
  MatchSideOutcome,
  ParticipantStandingStatus,
  type Sport,
  sportVocabulary,
  SportEventParticipantStatus,
} from '@poolmaster/shared/domain';
import type { ScoredContestEntryPickDto, SportEventParticipantDto } from '@/lib/api';
import type { LeaderboardContext, LeaderboardDetailCell, LeaderboardDetailColumn, ScoringFamilyUi } from './types';

/** One of a picked team's completed games, as its knockout block sends it (#3140). */
type KnockoutTeamGame = NonNullable<ScoredContestEntryPickDto['knockout']>['games'][number];

/**
 * "81–76", the team's score first; null for a game with no score, such as a walkover. A word
 * joiner follows the dash, which a line may otherwise break after, so a score never splits.
 */
function scoreLine(game: KnockoutTeamGame): string | null {
  return game.score === null || game.opponentScore === null ? null : `${String(game.score)}–\u2060${String(game.opponentScore)}`;
}

/** The words for how a game went, by the outcome the API sends. */
const RESULT_VERB = {
  [MatchSideOutcome.WON]: 'page.contests.h2hBeat',
  [MatchSideOutcome.LOST]: 'page.contests.h2hLostTo',
  [MatchSideOutcome.TIED]: 'page.contests.h2hDrewWith',
} as const satisfies Record<KnockoutTeamGame['outcome'], string>;

/** "beat Gonzaga 81–76", "lost to Arizona 70–74", "drew with Ghana 1–1". */
function describeResult(game: KnockoutTeamGame, nameOf: (id: string | null) => string): string {
  const verb = displayString(RESULT_VERB[game.outcome], { opponent: nameOf(game.opponentId) });
  return [verb, scoreLine(game)].filter((part) => part !== null).join(' ');
}

/**
 * The Status chip: the champion, "In" for a team still in the bracket, "Out · Sweet 16" for one
 * knocked out (the round the API says it lost in, where the board names rounds), the sport's word
 * for a withdrawn team, or null (a dash) before the team has any knockout result.
 */
export function formatKnockoutStatus(
  pick: ScoredContestEntryPickDto,
  participant: SportEventParticipantDto,
  sport: Sport,
  context?: LeaderboardContext,
): Pick<LeaderboardDetailCell, 'text' | 'chip'> {
  if (participant.status !== SportEventParticipantStatus.ACTIVE) {
    return { text: sportVocabulary(sport).withdrawn, chip: 'neutral' };
  }
  if (participant.standing?.status === ParticipantStandingStatus.COMPLETE) {
    return { text: displayString('page.contests.h2hChampion'), chip: 'success' };
  }
  const knockout = pick.knockout;
  if (!knockout) {
    return { text: null };
  }
  if (knockout.isAlive) {
    return { text: displayString('page.contests.h2hIn'), chip: 'success' };
  }
  const outIn = knockout.outInRoundNumber;
  return { text: outIn !== null && context ? displayString('page.contests.h2hOutRound', { round: context.roundName(outIn) }) : displayString('page.contests.h2hOut'), chip: 'neutral' };
}

export const headToHeadUi: ScoringFamilyUi = {
  // The tiebreaker (one total-points prediction) arrives with bracket pools.
  leaderboard(response, sport, context) {
    const showsBonus = response.upsetBonus;
    // Opponents go by their short name where the field has one, so a result fits a phone row.
    const names = new Map(response.participants.map((row) => [row.id, row.participant.shortName ?? row.participant.name]));
    const nameOf = (id: string | null) => (id === null ? displayString('page.contests.h2hTbd') : names.get(id) ?? displayString('page.contests.h2hTbd'));
    const detailColumns: LeaderboardDetailColumn[] = [
      { key: 'wins', label: displayString('page.contests.h2hWins'), testId: 'contest-leaderboard-wins-header', width: 'minmax(48px,0.3fr)' },
      ...(showsBonus
        ? [{ key: 'upset-bonus', label: displayString('page.contests.h2hUpset'), testId: 'contest-leaderboard-upset-bonus-header', width: 'minmax(56px,0.3fr)' }]
        : []),
      { key: 'status', label: displayString('page.contests.h2hStatus'), testId: 'contest-leaderboard-status-header', width: 'minmax(128px,0.6fr)' },
    ];
    return {
      detailColumns,
      footnote: null,
      pickDetail(entryId, pick, participant) {
        const knockout = pick.knockout;
        const points = knockout?.points ?? null;
        // The team's results and its next game are the API's (#3140), in play order.
        const played = knockout?.games ?? [];
        const latest = played.at(-1);
        const next = knockout?.nextGame ?? null;
        const facts = context ? [
          ...played.map((game) => ({ label: context.roundName(game.roundNumber), value: describeResult(game, nameOf) })),
          ...(next ? [{
            label: context.roundName(next.roundNumber),
            value: displayString('page.contests.h2hNext', {
              opponent: nameOf(next.opponentId),
              when: next.inProgress
                ? displayString('page.contests.h2hPlayingNow')
                : next.startsAt === null ? displayString('page.contests.h2hTimeToBeSet') : context.formatStart(next.startsAt),
            }),
          }] : []),
        ] : [];
        const winsText = knockout && points !== null ? String(knockout.wins) : null;
        return {
          total: knockout?.pointsText ?? null,
          detailCells: [
            {
              key: 'wins',
              testId: `contest-leaderboard-pick-wins-${entryId}-${pick.pickId}`,
              text: winsText,
              peek: facts.length === 0 ? undefined : { title: participant.participant.name, facts },
            },
            ...(showsBonus
              ? [{
                key: 'upset-bonus',
                testId: `contest-leaderboard-pick-upset-bonus-${entryId}-${pick.pickId}`,
                text: knockout && points !== null && knockout.upsetBonusPoints > 0 ? `+${String(knockout.upsetBonusPoints)}` : null,
              }]
              : []),
            {
              key: 'status',
              testId: `contest-leaderboard-pick-status-${entryId}-${pick.pickId}`,
              ...formatKnockoutStatus(pick, participant, sport, context),
            },
          ],
          statLine: latest && context ? `${context.roundName(latest.roundNumber)}: ${describeResult(latest, nameOf)}` : undefined,
        };
      },
    };
  },
};
