import { sportPlay } from '@/test/sport-play';
import { describe, expect, it } from 'vitest';
import { displayString } from '@poolmaster/shared/display-strings';
import {
  ScoringFamily,
  Sport,
  sportLeagueDefinitionOf,
} from '@poolmaster/shared/domain';
import type {
  ContestEntryStandingDto,
  ContestLeaderboardResponse,
  ScoredContestEntryPickDto,
  SportEventParticipantDto,
} from '@/lib/api';
import { buildLeaderboardView } from '../contest-leaderboard';
import { getScoringFamilyUi, SCORING_FAMILY_UI } from './registry';
import { strokePlayUi } from './stroke-play';

const golf = sportLeagueDefinitionOf(Sport.GOLF, sportPlay(Sport.GOLF));

const cutGolfer: SportEventParticipantDto = {
  id: 'sep-1',
  sportEventId: 'event-1',
  participantId: 'participant-1',
  status: 'ACTIVE',
  ranking: null,
  oddsToWin: null,
  seedNumber: null,
  participant: {
    id: 'participant-1',
    sportLeagueId: 'league-golf',
    ranking: null,
    name: 'Cut Golfer',
    participantType: 'INDIVIDUAL',
    status: 'ACTIVE',
    injuryStatus: { status: 'HEALTHY' },
    externalIds: {},
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
  },
  valuation: null,
  standing: null,
  rounds: [],
  race: null,
  affiliatedWithSportLeague: true,
  createdAt: '2026-04-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z',
};

/** A pick on the cut golfer whose rounds 1 and 2 count as the contest's unplayed-round score. */
const unplayedPick: ScoredContestEntryPickDto = {
  pickId: 'pick-1',
  sportEventParticipantId: 'sep-1',
  pickedAt: '2026-04-01T00:00:00.000Z',
  slot: null,
  isCounting: true,
  isDropped: false,
  golf: { scoreToPar: 16, unplayedRoundNumbers: [1, 2] },
  race: null,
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
  countingPickLimit: 1,
  scoredPickCount: 1,
  totalScore: 16,
  events: [{ sportEventId: 'event-1', totalScore: 16, position: 1, displayPosition: '1' }],
  picks: [unplayedPick],
};

const golfLeaderboard: ContestLeaderboardResponse = {
  contestId: 'contest-1',
  sportEventId: 'event-1',
  sport: 'GOLF',
  participantType: 'INDIVIDUAL',
  scoringFamily: 'STROKE_PLAY',
  boardLayout: 'FIELD',
  scoringDefinitionId: 'STROKES_TO_PAR_TOTAL',
  countingRule: { type: 'BEST_N', count: 1, pickCount: 6 },
  upsetBonus: false,
  unplayedRoundToPar: 8,
  currentRound: null,
  participants: [cutGolfer],
  entries: [entry],
  asOf: null,
};

describe('SCORING_FAMILY_UI', () => {
  it('resolves golf to the stroke-play entry through its sport league scoring family', () => {
    expect(golf.scoringFamily).toBe(ScoringFamily.STROKE_PLAY);
    expect(getScoringFamilyUi(golf)).toBe(strokePlayUi);
  });

  it('has an entry for every scoring family, so no leaderboard resolves to nothing', () => {
    for (const family of Object.values(ScoringFamily)) {
      expect(SCORING_FAMILY_UI[family]).toBeDefined();
    }
  });
});

describe('stroke-play leaderboard', () => {
  it('heads golf\'s columns after the total with Thr, then R1, R2 for each round on the board', () => {
    const board = strokePlayUi.leaderboard(golfLeaderboard, golf);

    expect(board.detailColumns.map((column) => column.label)).toEqual(['Thr', 'R1', 'R2']);
  });

  it('reads each round column\'s heading from the display strings\' short form for a numbered round', () => {
    const board = strokePlayUi.leaderboard(golfLeaderboard, golf);

    expect(board.detailColumns.slice(1).map((column) => column.label)).toEqual([1, 2].map((n) => displayString('word.roundNumber', { n }, undefined, { form: 'short' })));
  });

  it('formats the entry and pick totals against par through the scoring definition', () => {
    const board = strokePlayUi.leaderboard(golfLeaderboard, golf);

    expect(buildLeaderboardView(golfLeaderboard).entries[0].total).toBe('+16');
    expect(board.pickDetail('entry-1', unplayedPick, cutGolfer).total).toBe('+16');
  });

  it('shows the contest\'s unplayed-round score against par in an unplayed round and names that round by its number, as its column header does', () => {
    const board = strokePlayUi.leaderboard(golfLeaderboard, golf);

    const [, firstRound] = board.pickDetail('entry-1', unplayedPick, cutGolfer).detailCells;

    expect(firstRound.text).toBe('+8');
    expect(firstRound.unplayed?.ariaLabel).toBe('Round 1 not played, counts as +8 against par');
  });

  it('explains the unplayed rounds in a footnote only when a pick on the board has an unplayed round', () => {
    expect(strokePlayUi.leaderboard(golfLeaderboard, golf).footnote?.testId)
      .toBe('contest-leaderboard-unplayed-note');
    expect(strokePlayUi.leaderboard({ ...golfLeaderboard, entries: [] }, golf).footnote).toBeNull();
  });
});
