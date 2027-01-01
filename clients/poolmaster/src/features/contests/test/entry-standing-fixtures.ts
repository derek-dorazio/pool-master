import type { ContestEntryStandingDetailDto } from '@/lib/api';
import { LeaderboardKind } from '@poolmaster/contract';
import { bracketStandingFixture } from './bracket-fixtures';
import { week2BoardGamesFixture, NFL_TEAMS } from './pick-em-fixtures';

type Picks = ContestEntryStandingDetailDto['picks'];
export type RosterPicks = Extract<Picks, { kind: 'ROSTER' }>;
export type RosterPick = RosterPicks['picks'][number];
type PickEmPicks = Extract<Picks, { kind: 'PICK_EM' }>;
type SurvivorPicks = Extract<Picks, { kind: 'SURVIVOR' }>;

/** One golfer of a tiered lineup, two rounds in; `overrides` make it another family's pick. */
export function standingPick(overrides: Partial<RosterPick> = {}): RosterPick {
  return {
    pickId: 'pick-1',
    sportEventParticipantId: 'sep-1',
    participantId: 'participant-1',
    participantName: 'Scottie Scheffler',
    isDropped: false,
    totalText: '-7',
    tierNumber: 1,
    price: null,
    eventDisplayPosition: 'T2',
    fieldStatus: 'ACTIVE',
    standingStatus: 'ACTIVE',
    golf: {
      unplayedRoundNumbers: [],
      currentRoundNumber: 2,
      rounds: [
        { roundNumber: 1, status: 'FINISHED', periodsCompleted: 18, scoreText: '68' },
        { roundNumber: 2, status: null, periodsCompleted: 9, scoreText: '-3' },
      ],
    },
    race: null,
    knockout: null,
    composite: null,
    ...overrides,
  };
}

export function rosterPicks(overrides: Partial<RosterPicks> = {}): RosterPicks {
  return {
    kind: 'ROSTER',
    lineupValue: 'TIER',
    spend: null,
    roundNumbers: [1, 2],
    unplayedRoundToParText: '+8',
    upsetBonus: false,
    picks: [standingPick()],
    picksOutsideField: [],
    ...overrides,
  };
}

/** Chalk All The Way's week 2: the Chiefs won, the Cowboys lost, and Monday's pick not shown yet. */
export function pickEmPicks(overrides: Partial<PickEmPicks> = {}): PickEmPicks {
  const [first, second] = week2BoardGamesFixture();
  return {
    kind: 'PICK_EM',
    picks: [
      { game: first, sportEventParticipantId: NFL_TEAMS.chiefs.sportEventParticipantId, confidence: null, outcome: 'CORRECT', points: 1 },
      { game: second, sportEventParticipantId: NFL_TEAMS.cowboys.sportEventParticipantId, confidence: null, outcome: 'BUSTED', points: 0 },
    ],
    tiebreakerValue: null,
    ...overrides,
  };
}

export function survivorPicks(overrides: Partial<SurvivorPicks> = {}): SurvivorPicks {
  return {
    kind: 'SURVIVOR',
    outcome: 'LIFE_LOST',
    pick: {
      team: 'Chiefs',
      teamShortName: 'KC',
      game: { opponent: 'Bills', opponentShortName: 'BUF', sideNumber: 1, homeAway: 'AWAY', scheduledDate: null, status: 'COMPLETED', outcome: 'LOST', teamScore: 20, opponentScore: 24 },
    },
    ...overrides,
  };
}

/** entry-2's standing with `picks`, and a live contest's check-again time; `overrides` settle it. */
export function standingWith(picks: Picks, overrides: Partial<ContestEntryStandingDetailDto> = {}): ContestEntryStandingDetailDto {
  const standing: ContestEntryStandingDetailDto['standing'] = picks.kind === LeaderboardKind.PICK_EM ? { kind: 'PICK_EM', correctPickCount: 1, winningInPlayPickCount: null }
    : picks.kind === LeaderboardKind.SURVIVOR ? { kind: 'SURVIVOR', alive: true, eliminatedInSlotId: null, livesLeft: 1, currentWeekPick: null }
    : picks.kind === LeaderboardKind.ROSTER ? { kind: 'ROSTER' }
    : bracketStandingFixture().standing;
  return bracketStandingFixture({ picks, standing, ...overrides });
}
