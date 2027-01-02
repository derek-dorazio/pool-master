/** A lineup contest's leaderboard as its cache keeps it (#4097): the rows it answers, and the lineups behind them for opening one row. */
import { expect } from '@jest/globals';
import { ContestStatus, LeaderboardKind, ParticipantStandingStatus, ScoringFamily, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import type { ContestLeaderboardModel, ScoredContestEntryPickRow } from '../../../packages/core-api/src/mappers/contests.mapper';
import { toLineupBoard, toLiveLineups } from '../../../packages/core-api/src/mappers/lineup-leaderboard.mapper';
import { buildSportEventParticipantView } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import { golfRound, golfStanding } from '../../support/golf-rounds';
import { sportPlay } from '../../support/sport-play';

const PICKED_AT = new Date('2026-04-08T12:00:00.000Z');

const pickOf = (id: string, score: number | null, detail: ScoredContestEntryPickRow['participant']['detail'], isDropped = false): ScoredContestEntryPickRow => ({
  pickId: `pick-${id}`, sportEventParticipantId: id, pickedAt: PICKED_AT, isCounting: !isDropped, isDropped,
  participant: { sportEventParticipantId: id, name: id, score, detail, asOf: null },
});
const golfPick = (id: string, score: number | null, isDropped = false) => pickOf(id, score, { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [4] }, isDropped);

const entryOf = (n: number, overrides: Partial<ContestLeaderboardModel['entries'][number]> = {}): ContestLeaderboardModel['entries'][number] => ({
  entryId: `entry-${String(n)}`, entryName: `Entry ${String(n)}`, entryNumber: n, squadId: `squad-${String(n)}`, squadName: `Team ${String(n)}`,
  score: 3, position: n, displayPosition: String(n), podiumPlace: null, scoredPickCount: 1, tiebreakerValue: null, events: [], picksOutsideField: [], picks: [], ...overrides,
});

const golfBoard = (overrides: Partial<ContestLeaderboardModel> = {}): ContestLeaderboardModel => ({
  contestId: 'contest-1',
  contestStatus: ContestStatus.ACTIVE,
  events: [{ id: 'event-1', name: 'The Masters', weekName: null, startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.IN_PROGRESS, isRevealed: true }],
  sportEventId: 'event-1',
  contestSeasonSlotId: 'contest-slot-1',
  sport: Sport.GOLF,
  ...sportPlay(Sport.GOLF),
  scoringDefinitionId: 'STROKES_TO_PAR_TOTAL',
  countingRule: { type: 'BEST_N', count: 4, pickCount: 6 },
  upsetBonus: false,
  unplayedRoundToPar: 8,
  currentRound: { roundNumber: 2, isComplete: false },
  participants: [],
  entries: [],
  standsLevel: false,
  ...overrides,
});

describe('a lineup contest\'s leaderboard', () => {
  it('lists each entry as the row every leaderboard lists: its team, its place, whether it shares it, and its total, with none of its picks', () => {
    const board = toLineupBoard(golfBoard({ entries: [
      entryOf(1, { position: 1, displayPosition: 'T1', picks: [golfPick('scottie', -6)] }),
      entryOf(2, { position: 1, displayPosition: 'T1' }),
      entryOf(3, { position: null, displayPosition: null, score: null }),
    ] }));

    expect(board.entries).toEqual([
      { id: 'entry-1', name: 'Entry 1', squad: { id: 'squad-1', name: 'Team 1' }, position: 1, tied: true, displayPosition: 'T1', podiumPlace: null, totalText: '+3', standing: { kind: LeaderboardKind.ROSTER } },
      { id: 'entry-2', name: 'Entry 2', squad: { id: 'squad-2', name: 'Team 2' }, position: 1, tied: true, displayPosition: 'T1', podiumPlace: null, totalText: '+3', standing: { kind: LeaderboardKind.ROSTER } },
      { id: 'entry-3', name: 'Entry 3', squad: { id: 'squad-3', name: 'Team 3' }, position: null, tied: false, displayPosition: null, podiumPlace: null, totalText: null, standing: { kind: LeaderboardKind.ROSTER } },
    ]);
  });

  it('says its events, the one shown, its round and how many picks count, for the page\'s switcher and header', () => {
    expect(toLineupBoard(golfBoard())).toEqual({
      contestId: 'contest-1', contestStatus: ContestStatus.ACTIVE, entryCount: 0, standsLevel: false, sportEventId: 'event-1', contestSeasonSlotId: 'contest-slot-1', entries: [],
      events: [{ sportEventId: 'event-1', name: 'The Masters', weekName: null, startDate: '2026-04-09T11:40:00.000Z', status: SportEventStatus.IN_PROGRESS, isRevealed: true }],
      countingRule: { type: 'BEST_N', count: 4, pickCount: 6 }, currentRound: { roundNumber: 2, isComplete: false },
    });
  });

  it('shows every entry of a level board at the level score of what the contest is scored by: E to par, 0 points', () => {
    const totals = (model: ContestLeaderboardModel) => toLineupBoard(model).entries.map((entry) => entry.totalText);
    const level = { standsLevel: true, entries: [entryOf(1, { score: null }), entryOf(2, { score: null })] };

    expect(totals(golfBoard(level))).toEqual(['E', 'E']);
    expect(totals(golfBoard({ ...level, scoringDefinitionId: 'KNOCKOUT_ROUND_POINTS' }))).toEqual(['0', '0']);
  });
});

describe('the lineups kept beside a lineup leaderboard', () => {
  const lineupOf = (model: ContestLeaderboardModel, entryId = 'entry-1') => expectDefined(toLiveLineups(model).lineupsByEntry.get(entryId));

  it('hold each entry\'s picks in the shown event with the score it counts for, as text, and how it came about, and its own result there', () => {
    const lineup = lineupOf(golfBoard({ entries: [entryOf(1, {
      picks: [golfPick('scottie', 0), golfPick('rory', null, true)],
      events: [{ sportEventId: 'event-0', score: 5, position: 3, displayPosition: '3' }, { sportEventId: 'event-1', score: -2, position: 1, displayPosition: 'T1' }],
      picksOutsideField: [{ pickId: 'pick-9', participantId: 'team-9', participantName: 'Erie', pickedAt: PICKED_AT, standing: 'OUT' }],
    })] }));

    expect(lineup).toEqual({
      slotResult: { displayPosition: 'T1', totalText: '-2' },
      picks: [
        { pickId: 'pick-scottie', sportEventParticipantId: 'scottie', isDropped: false, totalText: 'E', detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [4] } },
        { pickId: 'pick-rory', sportEventParticipantId: 'rory', isDropped: true, totalText: null, detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [4] } },
      ],
      picksOutsideField: [{ pickId: 'pick-9', participantId: 'team-9', participantName: 'Erie', standing: 'OUT' }],
    });
  });

  it('give an entry no result in an event it has none in, though it has one in another', () => {
    expect(lineupOf(golfBoard({ entries: [entryOf(1, { events: [{ sportEventId: 'event-0', score: 5, position: 3, displayPosition: '3' }] })] })).slotResult).toBeNull();
  });

  it('name each participant of the event\'s field with its place, its rounds and its short name where it has one', () => {
    const scottie = buildSportEventParticipantView({
      entry: { id: 'scottie', participantId: 'p-scottie' }, participant: { name: 'Scottie Scheffler' },
      standing: golfStanding({ scoreToPar: -9, status: ParticipantStandingStatus.ACTIVE, displayPosition: 'T4' }), fieldResults: [golfRound({ roundNumber: 1, strokes: 67, scoreToPar: -5 })],
    });
    const { field, unplayedRoundToParText, upsetBonus } = toLiveLineups(golfBoard({ participants: [scottie] }));

    expect(field.get('scottie')).toMatchObject({ participantId: 'p-scottie', name: 'Scottie Scheffler', shortName: null, eventDisplayPosition: 'T4', rounds: [{ roundNumber: 1 }] });
    expect([unplayedRoundToParText, upsetBonus]).toEqual(['+8', false]);
    expect(toLiveLineups(golfBoard({ unplayedRoundToPar: null })).unplayedRoundToParText).toBeNull();
  });
});
