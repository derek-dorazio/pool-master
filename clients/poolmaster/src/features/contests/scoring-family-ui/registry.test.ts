import { sportPlay } from '@/test/sport-play';
import { describe, expect, it } from 'vitest';
import { displayString } from '@poolmaster/contract/display-strings';
import { ScoringFamily, Sport } from '@poolmaster/contract';
import { sportLeagueDefinitionOf } from '@poolmaster/shared/domain';
import type {
  ContestEntryStandingDto,
  ContestLeaderboardResponse,
  ScoredContestEntryPickDto,
  SportEventParticipantDto,
} from '@/lib/api';
import { buildLeaderboardView } from '../contest-leaderboard';
import { compositeTotalUi } from './composite-total';
import { headToHeadUi } from './head-to-head';
import { getLeaderboardUi, SCORING_FAMILY_UI } from './registry';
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
  golf: { scoreToPar: 16, scoreToParText: '+16', unplayedRoundNumbers: [1, 2] },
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
  totalScoreText: '+16',
  events: [{ sportEventId: 'event-1', totalScore: 16, totalScoreText: '+16', position: 1, displayPosition: '1' }],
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
  levelScoreText: 'E',
  standsLevel: false,
  unplayedRoundToPar: 8,
  unplayedRoundToParText: '+8',
  currentRound: null,
  roundNumbers: [1, 2],
  participants: [cutGolfer],
  entries: [entry],
  asOf: null,
};

describe('SCORING_FAMILY_UI', () => {
  it('resolves golf to the stroke-play entry through its sport league scoring family', () => {
    expect(golf.scoringFamily).toBe(ScoringFamily.STROKE_PLAY);
    expect(getLeaderboardUi('STROKES_TO_PAR_TOTAL', golf)).toBe(strokePlayUi);
  });

  it('reads a composite-total contest by its own board whatever the event\'s family, and every other definition by its event\'s family', () => {
    expect(getLeaderboardUi('COMPOSITE_TOTAL', golf)).toBe(compositeTotalUi);
    expect(getLeaderboardUi('COMPOSITE_TOTAL', { scoringFamily: ScoringFamily.HEAD_TO_HEAD })).toBe(compositeTotalUi);
    expect(getLeaderboardUi('KNOCKOUT_ROUND_POINTS', { scoringFamily: ScoringFamily.HEAD_TO_HEAD })).toBe(headToHeadUi);
    expect(getLeaderboardUi('STROKES_TO_PAR_TOTAL', golf)).toBe(strokePlayUi);
  });

  it('has an entry for every scoring family, so no leaderboard resolves to nothing', () => {
    for (const family of Object.values(ScoringFamily)) {
      expect(SCORING_FAMILY_UI[family]).toBeDefined();
    }
  });
});

describe('stroke-play leaderboard', () => {
  it('heads golf\'s columns after the total with Thr, then R1, R2 for each round on the board', () => {
    const board = strokePlayUi.leaderboard(golfLeaderboard, Sport.GOLF);

    expect(board.detailColumns.map((column) => column.label)).toEqual(['Thr', 'R1', 'R2']);
  });

  it('reads each round column\'s heading from the display strings\' short form for a numbered round', () => {
    const board = strokePlayUi.leaderboard(golfLeaderboard, Sport.GOLF);

    expect(board.detailColumns.slice(1).map((column) => column.label)).toEqual([1, 2].map((n) => displayString('word.roundNumber', { n }, undefined, { form: 'short' })));
  });

  it('formats the entry and pick totals against par through the scoring definition', () => {
    const board = strokePlayUi.leaderboard(golfLeaderboard, Sport.GOLF);

    expect(buildLeaderboardView(golfLeaderboard).entries[0].total).toBe('+16');
    expect(board.pickDetail('entry-1', unplayedPick, cutGolfer).total).toBe('+16');
  });

  it('shows the contest\'s unplayed-round score against par in an unplayed round and names that round by its number, as its column header does', () => {
    const board = strokePlayUi.leaderboard(golfLeaderboard, Sport.GOLF);

    const [, firstRound] = board.pickDetail('entry-1', unplayedPick, cutGolfer).detailCells;

    expect(firstRound.text).toBe('+8');
    expect(firstRound.unplayed?.ariaLabel).toBe('Round 1 not played, counts as +8 against par');
  });

  it('explains the unplayed rounds in a footnote only when a pick on the board has an unplayed round', () => {
    expect(strokePlayUi.leaderboard(golfLeaderboard, Sport.GOLF).footnote?.testId)
      .toBe('contest-leaderboard-unplayed-note');
    expect(strokePlayUi.leaderboard({ ...golfLeaderboard, entries: [] }, Sport.GOLF).footnote).toBeNull();
  });
});

describe('composite-total leaderboard', () => {
  const player: SportEventParticipantDto = { ...cutGolfer, id: 'sep-player', participant: { ...cutGolfer.participant, name: 'Jalen Hurts' } };
  const scoredPick: ScoredContestEntryPickDto = { ...unplayedPick, sportEventParticipantId: 'sep-player', golf: null, composite: { points: 31, pointsText: '31', gameCount: 2, stats: [] } };
  const clutchLeaderboard: ContestLeaderboardResponse = {
    ...golfLeaderboard,
    scoringFamily: 'HEAD_TO_HEAD',
    scoringDefinitionId: 'COMPOSITE_TOTAL',
    levelScoreText: '0',
    standsLevel: false,
    unplayedRoundToPar: null,
    unplayedRoundToParText: null,
    participants: [player],
    entries: [{ ...entry, totalScore: 31, totalScoreText: '31', picks: [scoredPick] }],
  };

  it('heads one Games column after the total and shows a player\'s points and how many covered Games have scored them', () => {
    const board = compositeTotalUi.leaderboard(clutchLeaderboard, Sport.GOLF);

    const detail = board.pickDetail('entry-1', scoredPick, player);

    expect(board.detailColumns.map((column) => column.label)).toEqual(['Games']);
    expect(detail.total).toBe('31');
    expect(detail.detailCells.map((cell) => cell.text)).toEqual(['2']);
    expect(board.footnote).toBeNull();
  });

  it('shows a dash for a player no covered Game has scored yet, and for a pick with no composite score', () => {
    const board = compositeTotalUi.leaderboard(clutchLeaderboard, Sport.GOLF);

    const unscored = board.pickDetail('entry-1', { ...scoredPick, composite: { points: null, pointsText: null, gameCount: 0, stats: [] } }, player);
    const missing = board.pickDetail('entry-1', { ...scoredPick, composite: null }, player);

    expect(unscored.total).toBeNull();
    expect(unscored.detailCells[0].text).toBe('0');
    expect(missing.total).toBeNull();
    expect(missing.detailCells[0].text).toBeNull();
  });

  it('gives a player\'s stat line under the name in the profile\'s order, each value with its points to a tenth, and none before a covered Game is played', () => {
    const board = compositeTotalUi.leaderboard(clutchLeaderboard, Sport.GOLF);
    const stats = [{ stat: 'PASSING_TOUCHDOWNS', value: 2, points: 12 }, { stat: 'PASSING_YARDS', value: 290, points: 11.6000001 }] as const;

    const played = board.pickDetail('entry-1', { ...scoredPick, composite: { points: 23, pointsText: '23', gameCount: 1, stats: [...stats] } }, player);
    const unplayed = board.pickDetail('entry-1', { ...scoredPick, composite: { points: null, pointsText: null, gameCount: 0, stats: [] } }, player);

    expect(played.statLine).toBe('2 passing touchdowns (12) · 290 passing yards (11.6)');
    expect(unplayed.statLine).toBeUndefined();
  });

  it('builds a Clutch Card\'s board from the players\' composite points rather than its event\'s family', () => {
    const view = buildLeaderboardView(clutchLeaderboard);

    expect(view.detailColumns.map((column) => column.label)).toEqual(['Games']);
    expect(view.entries[0].total).toBe('31');
    expect(view.entries[0].picks[0]).toMatchObject({ participantName: 'Jalen Hurts', total: '31' });
  });
});
