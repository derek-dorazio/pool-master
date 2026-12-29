import { HomeAway, MatchEnding, MatchSideOutcome, MatchStatus, PeriodKind, SlotKind } from '@poolmaster/contract';
import type { GameResultDto, SportEventRoundMatchDto } from '@/lib/api';
import { roundSlot } from './round-slots';

/** Home or away, as these fixtures name a match's sides: home is side 2 and away side 1. */
export const MatchSide = { HOME: 'HOME', AWAY: 'AWAY' } as const;
export type MatchSide = (typeof MatchSide)[keyof typeof MatchSide];

/** Side 1 and side 2: a synced game has its away team on side 1 and its home team on side 2. */
const AWAY_SIDE = 1;
const HOME_SIDE = 2;

/**
 * A game as a test describes it, by its home and away teams: the fixture puts the away team on
 * side 1 and the home team on side 2, as a synced game has them (#2184).
 */
export interface HomeAwayMatchFixture extends Partial<Omit<SportEventRoundMatchDto, 'sides' | 'games'>> {
  home?: string | null;
  away?: string | null;
  homeScore?: number | null;
  awayScore?: number | null;
  /** The winner; left out, the higher score's side once COMPLETED, and a tie on level scores. */
  winnerSide?: MatchSide | null;
  homeShootoutScore?: number | null;
  awayShootoutScore?: number | null;
  /** The running regulation score at each period's end. */
  periodScores?: Array<{ periodNumber: number; homeScore: number; awayScore: number }>;
  /** The home side's spread, as the game is quoted: -3.5 has the home team favoured. */
  homeSpread?: number | null;
}

function outcomeOf(status: MatchStatus, winner: MatchSide | null, side: MatchSide): MatchSideOutcome {
  if (status !== MatchStatus.COMPLETED) return MatchSideOutcome.PENDING;
  if (winner === null) return MatchSideOutcome.TIED;
  return winner === side ? MatchSideOutcome.WON : MatchSideOutcome.LOST;
}

function winnerOf(homeScore: number | null, awayScore: number | null): MatchSide | null {
  if (homeScore === null || awayScore === null || homeScore === awayScore) return null;
  return homeScore > awayScore ? MatchSide.HOME : MatchSide.AWAY;
}

/** Each side's result in a game a test describes, as a read of one game's result carries it. */
export function homeAwaySideResults({
  homeScore = null, awayScore = null, homeShootoutScore = null, awayShootoutScore = null, periodScores = [], isNeutralSite = false,
}: HomeAwayMatchFixture): GameResultDto['sideResults'] {
  const result = (sideNumber: number, homeAway: HomeAway, score: number | null, shootoutScore: number | null, own: 'homeScore' | 'awayScore') => ({
    sideNumber,
    score,
    homeAway: isNeutralSite ? HomeAway.NONE : homeAway,
    shootoutScore,
    periodScores: periodScores.map((period) => ({ kind: PeriodKind.REGULAR, periodNumber: period.periodNumber, score: period[own] })),
  });
  return [
    result(AWAY_SIDE, HomeAway.AWAY, awayScore, awayShootoutScore, 'awayScore'),
    result(HOME_SIDE, HomeAway.HOME, homeScore, homeShootoutScore, 'homeScore'),
  ];
}

/** A game of an event as its schedule carries it, on its sides. */
export function homeAwayMatchFixture({
  home = null,
  away = null,
  homeScore = null,
  awayScore = null,
  winnerSide,
  homeSpread = null,
  // A schedule carries no score: `homeAwaySideResults` builds a game's.
  homeShootoutScore: _homeShootoutScore,
  awayShootoutScore: _awayShootoutScore,
  periodScores: _periodScores,
  ...overrides
}: HomeAwayMatchFixture = {}): SportEventRoundMatchDto {
  const status = overrides.status ?? MatchStatus.SCHEDULED;
  const isNeutralSite = overrides.isNeutralSite ?? false;
  const winner = winnerSide === undefined ? winnerOf(homeScore, awayScore) : winnerSide;
  const side = (sideNumber: number, matchSide: MatchSide, team: string | null) => ({
    sideNumber,
    sportEventParticipantId: team,
    outcome: outcomeOf(status, winner, matchSide),
    // The spread is held on side 1 only, the away side: the home spread turned round.
    spread: sideNumber === AWAY_SIDE && homeSpread !== null ? -homeSpread : null,
  });
  return {
    id: 'game-1',
    sportEventId: 'event-1',
    roundNumber: 1,
    slot: roundSlot(SlotKind.WEEK, null),
    matchNumber: 1,
    scheduledDate: null,
    ending: MatchEnding.PLAYED,
    completedAt: null,
    advancesTo: null,
    seedGroupId: null,
    seedGroupCode: null,
    seedGroupName: null,
    ...overrides,
    isNeutralSite,
    status,
    // As the server's mapper reads them from the status.
    isUnplayed: overrides.isUnplayed ?? (status === MatchStatus.SCHEDULED || status === MatchStatus.POSTPONED),
    isFinal: overrides.isFinal ?? status === MatchStatus.COMPLETED,
    sides: [side(AWAY_SIDE, MatchSide.AWAY, away), side(HOME_SIDE, MatchSide.HOME, home)],
    games: [{
      id: `${overrides.id ?? 'game-1'}-g1`,
      gameNumber: 1,
      status,
      isFinal: status === MatchStatus.COMPLETED,
      scheduledDate: overrides.scheduledDate ?? null,
      sides: [
        { sideNumber: AWAY_SIDE, homeAway: isNeutralSite ? HomeAway.NONE : HomeAway.AWAY },
        { sideNumber: HOME_SIDE, homeAway: isNeutralSite ? HomeAway.NONE : HomeAway.HOME },
      ],
    }],
  };
}
