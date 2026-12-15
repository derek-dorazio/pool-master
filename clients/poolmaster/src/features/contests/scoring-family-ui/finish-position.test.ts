import { sportPlay } from '@/test/sport-play';
import { describe, expect, it } from 'vitest';
import { GameSideStatus, ScoringFamily, Sport } from '@poolmaster/contract';
import { sportLeagueDefinitionOf } from '@poolmaster/shared/domain';
import type {
  ContestEntryStandingDto,
  ContestLeaderboardResponse,
  ScoredContestEntryPickDto,
  SportEventParticipantDto,
} from '@/lib/api';
import { buildLeaderboardView } from '../contest-leaderboard';
import { getLeaderboardUi } from './registry';
import { finishPositionUi, formatFinish } from './finish-position';

const horseRacing = sportLeagueDefinitionOf(Sport.HORSE_RACING, sportPlay(Sport.HORSE_RACING));

function runner(
  race: Partial<NonNullable<SportEventParticipantDto['race']>> | null,
  overrides: Partial<SportEventParticipantDto> = {},
): SportEventParticipantDto {
  return {
    id: 'sep-1',
    sportEventId: 'event-1',
    participantId: 'participant-1',
    status: 'ACTIVE',
    ranking: null,
    oddsToWin: null,
    seedNumber: null,
    participant: {
      id: 'participant-1',
      sportLeagueId: 'league-horse-racing',
      ranking: null,
      name: 'Arrow',
      participantType: 'INDIVIDUAL',
      status: 'ACTIVE',
      externalIds: {},
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    },
    valuation: null,
    standing: null,
    rounds: [],
    race: race === null ? null : {
      finishPosition: 1,
      startPosition: null,
      resultStatus: GameSideStatus.FINISHED,
      isOfficial: true,
      ...race,
    },
    affiliatedWithSportLeague: true,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    ...overrides,
  };
}

const pick: ScoredContestEntryPickDto = {
  pickId: 'pick-1',
  sportEventParticipantId: 'sep-1',
  pickedAt: '2026-04-01T00:00:00.000Z',
  slot: null,
  isCounting: true,
  isDropped: false,
  golf: null,
  race: { points: 5, pointsText: '5' },
  knockout: null,
  composite: null,
};

const entry: ContestEntryStandingDto = {
  entryId: 'entry-1',
  entryName: 'Entry 1',
  entryNumber: 1,
  squadId: 'squad-1',
  squadName: 'Squad',
  position: 1,
  tied: false, displayPosition: '1',
  countingPickLimit: 3,
  scoredPickCount: 1,
  totalScore: 8,
  totalScoreText: '8',
  events: [{ sportEventId: 'event-1', totalScore: 8, totalScoreText: '8', position: 1, displayPosition: '1' }],
  picks: [pick],
};

function raceLeaderboard(participants: SportEventParticipantDto[]): ContestLeaderboardResponse {
  return {
    contestId: 'contest-1',
    sportEventId: 'event-1',
    sport: Sport.HORSE_RACING,
    participantType: 'INDIVIDUAL',
    scoringFamily: 'FINISH_POSITION',
    boardLayout: 'FIELD',
    scoringDefinitionId: 'FINISH_POSITION_POINTS',
    countingRule: { type: 'BEST_N', count: 3, pickCount: 6 },
    upsetBonus: false,
    levelScoreText: '0',
    standsLevel: false,
    unplayedRoundToPar: null,
    unplayedRoundToParText: null,
    currentRound: null,
    roundNumbers: [],
    participants,
    entries: [entry],
    asOf: null,
  };
}

describe('finish-position leaderboard', () => {
  it('is the entry horse racing resolves to through its sport league scoring family', () => {
    expect(horseRacing.scoringFamily).toBe(ScoringFamily.FINISH_POSITION);
    expect(getLeaderboardUi('FINISH_POSITION_POINTS', horseRacing)).toBe(finishPositionUi);
  });

  it('heads one Finish column after the total', () => {
    const board = finishPositionUi.leaderboard(raceLeaderboard([runner({})]), Sport.HORSE_RACING);
    expect(board.detailColumns.map((column) => [column.key, column.label])).toEqual([['finish', 'Finish']]);
  });

  it('shows the entry total and the pick\'s points as plain points, and a dash while unscored', () => {
    const board = finishPositionUi.leaderboard(raceLeaderboard([runner({})]), Sport.HORSE_RACING);
    // One entry unscored beside a scored one: a board where nobody is scored ties everyone at 0.
    const unscored = { ...raceLeaderboard([runner({})]), entries: [{ ...entry, totalScore: null, totalScoreText: null }, { ...entry, entryId: 'entry-2', totalScore: 8, totalScoreText: '8' }] };

    expect(buildLeaderboardView(raceLeaderboard([runner({})])).entries[0].total).toBe('8');
    expect(board.pickDetail('entry-1', pick, runner({})).total).toBe('5');
    expect(buildLeaderboardView(unscored).entries[0].total).toBeNull();
    expect(board.pickDetail('entry-1', { ...pick, race: { points: null, pointsText: null } }, runner({})).total).toBeNull();
  });

  it('puts the runner\'s place in the pick\'s Finish cell under a test id naming the entry and pick', () => {
    const board = finishPositionUi.leaderboard(raceLeaderboard([runner({})]), Sport.HORSE_RACING);
    const [cell] = board.pickDetail('entry-1', pick, runner({ finishPosition: 2 })).detailCells;
    expect([cell.testId, cell.text]).toEqual(['contest-leaderboard-pick-finish-entry-1-pick-1', '2']);
  });

  it('explains provisional places in a footnote only while a result on the board is not official', () => {
    expect(finishPositionUi.leaderboard(raceLeaderboard([runner({ isOfficial: false })]), Sport.HORSE_RACING).footnote?.testId)
      .toBe('contest-leaderboard-provisional-note');
    expect(finishPositionUi.leaderboard(raceLeaderboard([runner({}), runner(null)]), Sport.HORSE_RACING).footnote).toBeNull();
  });
});

describe('formatFinish', () => {
  it('shows a dead heat\'s shared place with the standing\'s "T"', () => {
    const tied = runner({ finishPosition: 2 }, {
      standing: { id: 'standing-1', position: 2, displayPosition: 'T2', status: 'COMPLETE', asOf: null, currentRound: null, golf: null },
    });
    expect(formatFinish(tied, Sport.HORSE_RACING)).toBe('T2');
  });

  it.each([
    [GameSideStatus.DID_NOT_FINISH, 'DNF'],
    [GameSideStatus.DISQUALIFIED, 'DQ'],
    [GameSideStatus.DID_NOT_START, 'DNS'],
  ])('shows a %s result as %s', (resultStatus, label) => {
    expect(formatFinish(runner({ resultStatus, finishPosition: null }), Sport.HORSE_RACING)).toBe(label);
  });

  it('shows a scratched runner with no result in the sport\'s word, Scratched', () => {
    expect(formatFinish(runner(null, { status: 'WITHDRAWN' }), Sport.HORSE_RACING)).toBe('Scratched');
  });

  it('shows nothing for a runner with no result yet, or a finisher not yet placed', () => {
    expect(formatFinish(runner(null), Sport.HORSE_RACING)).toBeNull();
    expect(formatFinish(runner({ finishPosition: null, isOfficial: false }), Sport.HORSE_RACING)).toBeNull();
  });
});
