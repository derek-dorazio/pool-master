import { sportPlay } from '../../support/sport-play';
import { expect } from '@jest/globals';
import { BoardLayout, ContestEntryStatus, ContestStatus, ContestType, EntryReminderBlock, LineupValue, MatchSideOutcome, ParticipantType, ScoringFamily, SeasonSlotStatus, SlotKind, SlotPicksRefusal, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { ContestLeaderboardResponseSchema } from '@poolmaster/shared/dto';
import {
  type ScoredContestEntryPickRow,
  toContestEntryDetailResponse,
  toContestEntryDetail,
  toContestEntryListResponse,
  toContestEntryResponse,
  toContestLeaderboardResponse,
  toContestLeaderboardReadResponse,
  toContestListResponse,
  toContestResponse,
  toMyContestEntryListResponse,
} from '../../../packages/core-api/src/mappers/contests.mapper';
import type { ContestEntrySummaryRow, SportEventParticipantView } from '@poolmaster/shared/db';
import type { ContestWithSport, SportEvent } from '@poolmaster/shared/domain';
import type { ParticipantScore } from '../../../packages/core-api/src/modules/contests/contest-leaderboard-calculator';
import { buildContest, buildCoveredSlot, buildSportEvent, buildSportEventParticipantView } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import type { ContestDetail, CurrentContest } from '../../../packages/core-api/src/modules/contests/service';
import type { EntryReminderOffer } from '../../../packages/core-api/src/modules/notifications/entry-reminder-sends';
import { golfRound } from '../../support/golf-rounds';
import { scoreOfText } from '../../support/score-text';

const MASTERS = buildSportEvent({ id: 'event-1', name: 'The Masters', startDate: new Date('2026-04-09T12:40:00.000Z'), endDate: undefined, status: SportEventStatus.SCHEDULED, ...sportPlay(Sport.GOLF) });
const PGA = { ...MASTERS, id: 'event-2', name: 'PGA Championship', startDate: new Date('2026-05-14T12:00:00.000Z') };

/** A current contest as the service lists it: no close or start, and taking no entries, unless told. */
function listed(contest: ContestWithSport, overrides: Partial<Omit<CurrentContest, 'contest'>> = {}): CurrentContest {
  return { contest, locksAt: null, startsAt: null, eventName: null, entriesOpen: false, ...overrides };
}

/** One contest whole as the service answers it: every covered slot open, nobody entered, the viewer free to enter, unless told. */
function detail(contest: ContestWithSport, overrides: Partial<ContestDetail> = {}): ContestDetail {
  return {
    contest,
    eventsById: new Map([['event-1', MASTERS]]),
    tierSetSeasonSlots: new Map(),
    currentSlotId: null,
    times: { locksAt: null, startsAt: null },
    eventName: null,
    pickWindows: new Map(contest.coveredSlots.map((slot) => [slot.contestSeasonSlotId, { closesAt: null, isOpen: true, isRevealed: false, hasClosed: false }])),
    isPickingOver: false,
    myEntryIds: [],
    entriesPerContest: null,
    isFull: false,
    entriesOpen: true,
    entryRefusal: null,
    canWithdraw: false,
    canManage: false,
    ...overrides,
  };
}

/** The one-contest answer, with no entry reminder offer (a member's) unless one is given. */
function answerOf(contestDetail: ContestDetail, entryReminder: EntryReminderOffer | null = null) {
  return toContestResponse(contestDetail, entryReminder);
}

describe('toContestListResponse', () => {
  it('gives each listed contest its own row, its close and start and whether it takes entries, in the order given, and nothing else (#3980)', () => {
    const response = toContestListResponse([
      listed(buildContest({ id: 'contest-2', name: 'Second', sportEventIds: ['event-1'] }), { entriesOpen: true, locksAt: new Date('2026-04-09T12:35:00.000Z'), startsAt: new Date('2026-04-09T12:40:00.000Z') }),
      listed(buildContest({ id: 'contest-1', name: 'First', sportEventIds: ['event-1'] })),
    ]);

    expect(response.contests.map((contest) => [contest.id, contest.entriesOpen, contest.locksAt, contest.startsAt])).toEqual([
      ['contest-2', true, '2026-04-09T12:35:00.000Z', '2026-04-09T12:40:00.000Z'],
      ['contest-1', false, null, null],
    ]);
    // A contest list row carries no covered slots, events, entry counts, cap or viewer answer.
    expect(Object.keys(expectDefined(response.contests.at(0))).sort()).toEqual([
      'championshipYear', 'contestFormat', 'contestType', 'drawnAt', 'entriesOpen', 'eventName', 'id', 'leagueId', 'locksAt', 'membersPick', 'name', 'sport', 'sportUrlSegment', 'startsAt', 'status',
    ]);
  });

  it('says whether each contest\'s members choose their picks: not in a random draw, whose draw deals them (#2698)', () => {
    const response = toContestListResponse([
      listed(buildContest({ id: 'draw', contestType: ContestType.RANDOM_DRAW, sportEventIds: ['event-1'] })),
      listed(buildContest({ id: 'tiered', contestType: ContestType.TIERED, sportEventIds: ['event-1'] })),
    ]);

    expect(response.contests.map((contest) => [contest.id, contest.membersPick])).toEqual([['draw', false], ['tiered', true]]);
  });
});

describe('toContestResponse', () => {
  it('extends the contest\'s list row: every field of the row, with the same values, is on the one-contest answer', () => {
    const contest = buildContest({ id: 'contest-1', sportEventIds: ['event-1'] });
    const times = { locksAt: new Date('2026-04-09T12:35:00.000Z'), startsAt: new Date('2026-04-09T12:40:00.000Z') };
    const [row] = toContestListResponse([listed(contest, { ...times, entriesOpen: true })]).contests;

    expect(answerOf(detail(contest, { times, entriesOpen: true })).contest).toMatchObject({ ...row });
  });

  it('gives a one-contest read its events, each with its id, name, start and status, so a page reads them from it', () => {
    expect(answerOf(detail(buildContest({ id: 'contest-1', sportEventIds: ['event-1'] }))).contest.sportEvents).toEqual([expect.objectContaining({
      sportEventId: 'event-1', name: 'The Masters', startDate: '2026-04-09T12:40:00.000Z', status: SportEventStatus.SCHEDULED,
    })]);
  });

  it('carries each event\'s scheduled end, and null for an event with none, so a contest\'s schedule needs no event read (#1198)', () => {
    const eventsById = new Map<string, SportEvent>([['event-1', { ...MASTERS, endDate: new Date('2026-04-12T23:00:00.000Z') }], ['event-2', PGA]]);

    expect(answerOf(detail(buildContest({ id: 'majors', sportEventIds: ['event-1', 'event-2'] }), { eventsById })).contest.sportEvents.map((event) => event.endDate))
      .toEqual(['2026-04-12T23:00:00.000Z', null]);
  });

  it('names on each event the Season slot whose set its picks come from, and null for an event that picks from none (#2044)', () => {
    const answered = answerOf(detail(buildContest({ id: 'majors', sportEventIds: ['event-1', 'event-2'] }), {
      eventsById: new Map([['event-1', MASTERS], ['event-2', PGA]]),
      tierSetSeasonSlots: new Map([['event-1', 'season-slot-1']]),
    }));

    expect(answered.contest.sportEvents.map((event) => event.tierSetSeasonSlotId)).toEqual(['season-slot-1', null]);
  });

  it('carries each event\'s sport league participant type and scoring family on the contest\'s event, so a page reads the event\'s definition', () => {
    const worldSeries = { ...MASTERS, name: 'World Series', participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD };
    const [golfEvent] = answerOf(detail(buildContest({ id: 'contest-1', sportEventIds: ['event-1'] }))).contest.sportEvents;
    const [bracketEvent] = answerOf(detail(buildContest({ id: 'contest-2', sportEventIds: ['event-1'] }), { eventsById: new Map([['event-1', worldSeries]]) })).contest.sportEvents;

    expect([golfEvent.participantType, golfEvent.scoringFamily]).toEqual([ParticipantType.INDIVIDUAL, ScoringFamily.STROKE_PLAY]);
    expect([bracketEvent.participantType, bracketEvent.scoringFamily]).toEqual([ParticipantType.TEAM, ScoringFamily.HEAD_TO_HEAD]);
  });

  it('leaves an event that was not found out of the contest\'s events rather than inventing one', () => {
    expect(answerOf(detail(buildContest({ id: 'lost-event', sportEventIds: ['event-gone'] }))).contest.sportEvents).toEqual([]);
  });

  it('lists a contest\'s covered slots in play order, each with its event, kind, status, competition code, entry slot (the contest\'s one, for a contest picked once) and pick window, and dates as ISO strings (#2014, 18.A0)', () => {
    const week14 = buildCoveredSlot({ seasonSlotId: 'slot-14', contestSeasonSlotId: 'contest-slot-slot-14', slotDefinitionId: 'def-14', key: 'WEEK_14', slotKind: SlotKind.WEEK, weekNumber: 14, sportEventId: 'event-1', startsAt: new Date('2026-12-06T18:00:00.000Z') });
    const week15 = buildCoveredSlot({ seasonSlotId: 'slot-15', contestSeasonSlotId: 'contest-slot-slot-15', slotDefinitionId: 'def-15', key: 'WEEK_15', slotKind: SlotKind.WEEK, weekNumber: 15, status: SeasonSlotStatus.IN_PROGRESS, competitionName: 'Regular season' });
    const pickWindows = new Map([
      ['contest-slot-slot-14', { closesAt: new Date('2026-12-06T17:55:00.000Z'), isOpen: true, isRevealed: false, hasClosed: false }],
      ['contest-slot-slot-15', { closesAt: null, isOpen: false, isRevealed: true, hasClosed: true }],
    ]);

    const answered = answerOf(detail(buildContest({ id: 'pickem', sportEventIds: ['event-1'], coveredSlots: [week14, week15] }), { pickWindows }));

    expect(answered.contest.coveredSlots).toEqual([
      { seasonSlotId: 'slot-14', contestSeasonSlotId: 'contest-slot-slot-14', slotDefinitionId: 'def-14', key: 'WEEK_14', name: null, slotKind: SlotKind.WEEK, weekNumber: 14, status: SeasonSlotStatus.SCHEDULED, startsAt: '2026-12-06T18:00:00.000Z', endsAt: null, sportEventId: 'event-1', entrySlotId: 'contest-slot-slot-14', competitionCode: 'REGULAR', closesAt: '2026-12-06T17:55:00.000Z', isOpen: true, isRevealed: false },
      { seasonSlotId: 'slot-15', contestSeasonSlotId: 'contest-slot-slot-15', slotDefinitionId: 'def-15', key: 'WEEK_15', name: null, slotKind: SlotKind.WEEK, weekNumber: 15, status: SeasonSlotStatus.IN_PROGRESS, startsAt: null, endsAt: null, sportEventId: null, entrySlotId: 'contest-slot-slot-14', competitionCode: 'REGULAR', closesAt: null, isOpen: false, isRevealed: true },
    ]);
  });

  it('sends the contest\'s lock as when entries close and its first game\'s start apart from it, and neither while the service has none (#3079)', () => {
    const times = { locksAt: new Date('2026-04-09T12:35:00.000Z'), startsAt: new Date('2026-04-09T12:40:00.000Z') };

    expect(answerOf(detail(buildContest({ id: 'contest-1' }), { times })).contest).toMatchObject({ locksAt: '2026-04-09T12:35:00.000Z', startsAt: '2026-04-09T12:40:00.000Z' });
    expect(answerOf(detail(buildContest({ id: 'contest-1' }))).contest).toMatchObject({ locksAt: null, startsAt: null });
  });

  it('gives a one-contest read its entry cap, a contest with no cap none, and no count of its entries (#4108)', () => {
    const capped = answerOf(detail(buildContest({ id: 'contest-1' }), { entriesPerContest: 200 })).contest;

    expect(capped.entriesPerContest).toBe(200);
    expect(Object.keys(capped).filter((key) => /count/i.test(key))).toEqual([]);
    expect(answerOf(detail(buildContest({ id: 'contest-1' }))).contest.entriesPerContest).toBeNull();
  });

  it('says whether the contest picks players: a Clutch Card does, a tiered contest picks the event\'s own competitors (#4105)', () => {
    const picksPlayersOf = (contestType: ContestType) => answerOf(detail(buildContest({ id: 'contest-1', contestType, sportEventIds: ['event-1'] }))).contest.picksPlayers;

    expect([picksPlayersOf(ContestType.CLUTCH_CARD), picksPlayersOf(ContestType.TIERED)]).toEqual([true, false]);
  });

  it('hands on a commissioner\'s entry reminder offer with its time as an ISO string, and null for a viewer given none (#4109)', () => {
    const availableAgainAt = new Date('2026-04-08T12:00:00.000Z');
    const contest = buildContest({ id: 'contest-1' });

    expect(answerOf(detail(contest), { block: EntryReminderBlock.SENT_RECENTLY, availableAgainAt }).contest.entryReminder)
      .toEqual({ block: 'SENT_RECENTLY', availableAgainAt: '2026-04-08T12:00:00.000Z' });
    expect(answerOf(detail(contest), { block: null, availableAgainAt: null }).contest.entryReminder).toEqual({ block: null, availableAgainAt: null });
    expect(answerOf(detail(contest)).contest.entryReminder).toBeNull();
  });

  it('says the viewer can enter exactly when the service gives no refusal, and hands on the reason and whether the contest is full as given (#2633, #3980)', () => {
    const answer = (overrides: Partial<ContestDetail>) => {
      const { canEnter, entryRefusal, isFull } = answerOf(detail(buildContest({ id: 'contest-1' }), overrides)).contest;
      return { canEnter, entryRefusal, isFull };
    };

    expect(answer({})).toEqual({ canEnter: true, entryRefusal: null, isFull: false });
    expect(answer({ entryRefusal: 'CONTEST_FULL', isFull: true })).toEqual({ canEnter: false, entryRefusal: 'CONTEST_FULL', isFull: true });
    expect(answer({ entryRefusal: 'TEAM_ENTRIES_USED' })).toEqual({ canEnter: false, entryRefusal: 'TEAM_ENTRIES_USED', isFull: false });
  });
});

describe('toContestLeaderboardResponse', () => {
  it('publishes the event\'s sport, so a client can resolve the scoring family it renders the board with', () => {
    const response = toContestLeaderboardResponse({
      contestId: 'contest-1',
      contestStatus: ContestStatus.ACTIVE,
      events: [{ id: 'event-1', name: 'The Masters', weekName: null, startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.IN_PROGRESS, isRevealed: true }],
      sportEventId: 'event-1',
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
      asOf: null,
    });

    expect(response.sport).toBe(Sport.GOLF);
    // A stroke-play board is laid out as a field, read from its scoring family.
    expect(response.boardLayout).toBe(BoardLayout.FIELD);
    expect(ContestLeaderboardResponseSchema.parse(response).sport).toBe(Sport.GOLF);
    // Its events, as the page's switcher, trophy and cancelled notice read them (#4095).
    expect(response.events).toEqual([{ sportEventId: 'event-1', name: 'The Masters', weekName: null, startDate: '2026-04-09T11:40:00.000Z', status: SportEventStatus.IN_PROGRESS, isRevealed: true }]);
    // The contest's unplayed-round score and the field's round, for the footnote and the header.
    expect(response).toMatchObject({ unplayedRoundToParText: '+8', currentRound: { roundNumber: 2, isComplete: false } });
  });

  it('publishes a horse racing entry\'s total as its totalScoreText and each pick\'s points with their text on the race block, leaving the golf one null', () => {
    const response = toContestLeaderboardResponse({
      contestId: 'contest-1',
      contestStatus: ContestStatus.ACTIVE,
      events: [{ id: 'event-1', name: 'Kentucky Derby', weekName: null, startDate: new Date('2026-05-02T22:57:00.000Z'), status: SportEventStatus.IN_PROGRESS, isRevealed: true }],
      sportEventId: 'event-1',
      sport: Sport.HORSE_RACING,
      ...sportPlay(Sport.HORSE_RACING),
      scoringDefinitionId: 'FINISH_POSITION_POINTS',
      countingRule: { type: 'BEST_N', count: 3, pickCount: 6 },
      upsetBonus: false,
      unplayedRoundToPar: null,
      currentRound: null,
      participants: [],
      entries: [{
        entryId: 'entry-1',
        entryName: 'Paddock Pals',
        entryNumber: 1,
        squadId: 'squad-1',
        squadName: 'Paddock Pals',
        score: 8,
        position: 1,
        displayPosition: '1',
        scoredPickCount: 2,
        tiebreakerValue: null,
        events: [{ sportEventId: 'event-1', score: 8, position: 1, displayPosition: '1' }],
        picksOutsideField: [],
        picks: [{
          pickId: 'pick-1',
          sportEventParticipantId: 'sep-1',
          pickedAt: new Date('2026-05-01T12:00:00.000Z'),
          isCounting: true,
          isDropped: false,
          participant: {
            sportEventParticipantId: 'sep-1',
            name: 'Arrow',
            score: 5,
            detail: { scoringFamily: ScoringFamily.FINISH_POSITION },
            asOf: null,
          },
        }],
      }],
      standsLevel: false,
      asOf: null,
    });

    const [entry] = ContestLeaderboardResponseSchema.parse(response).entries;
    expect(scoreOfText(entry.totalScoreText)).toBe(8);
    expect([entry.picks[0].golf, entry.picks[0].race]).toEqual([null, { points: 5, pointsText: '5' }]);
    expect(entry.events).toEqual([{ sportEventId: 'event-1', totalScoreText: '8', position: 1, displayPosition: '1' }]);
  });
});

describe('toContestLeaderboardResponse per-sport pick detail', () => {
  const AS_OF = new Date('2026-04-12T22:00:00.000Z');
  const board = (
    sport: Sport,
    participant: ScoredContestEntryPickRow['participant'],
    asOf: Date | null,
    scoringDefinitionId: Parameters<typeof toContestLeaderboardResponse>[0]['scoringDefinitionId'] = 'STROKES_TO_PAR_TOTAL',
    unplayedRoundToPar: number | null = null,
    participants: SportEventParticipantView[] = [],
    standsLevel = false,
  ) => toContestLeaderboardResponse({
    contestId: 'contest-1',
    contestStatus: ContestStatus.ACTIVE,
    events: [],
    sportEventId: 'event-1',
    sport,
    ...sportPlay(sport),
    scoringDefinitionId,
    countingRule: { type: 'BEST_N', count: 4, pickCount: 6 },
    upsetBonus: false,
    unplayedRoundToPar,
    currentRound: null,
    participants,
    entries: [{
      entryId: 'entry-1',
      entryName: 'Mine',
      entryNumber: 1,
      squadId: 'squad-1',
      squadName: 'Mine',
      score: 3,
      position: 1,
      displayPosition: '1',
      scoredPickCount: 1,
      tiebreakerValue: null,
      events: [],
      picksOutsideField: [],
      picks: [{
        pickId: 'pick-1',
        sportEventParticipantId: 'sep-1',
        pickedAt: AS_OF,
        isCounting: true,
        isDropped: false,
        participant,
      }],
    }],
    standsLevel,
    asOf,
  });

  it('publishes a golf pick\'s score to par and unplayed rounds on the golf block, the others null and the board\'s as-of time', () => {
    const response = board(Sport.GOLF, {
      sportEventParticipantId: 'sep-1',
      name: 'Scottie',
      score: -6,
      detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [4] },
      asOf: null,
    }, AS_OF);

    const [pick] = response.entries[0].picks;
    expect(pick).toEqual(expect.objectContaining({ golf: { scoreToParText: '-6', unplayedRoundNumbers: [4] }, race: null, knockout: null }));
    expect(response.asOf).toBe(AS_OF.toISOString());
  });

  it('names the board\'s round columns in round order: every round a golfer has, and a withdrawn golfer\'s unplayed round nobody has played yet', () => {
    const withRounds = (id: string, roundNumbers: number[]) => buildSportEventParticipantView({
      entry: { id, participantId: `participant-${id}` },
      fieldResults: roundNumbers.map((roundNumber) => golfRound({ roundNumber, strokes: 70, scoreToPar: -2 })),
    });
    const response = board(Sport.GOLF, {
      sportEventParticipantId: 'sep-1',
      name: 'Scottie',
      score: 20,
      detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [4] },
      asOf: null,
    }, AS_OF, 'STROKES_TO_PAR_TOTAL', 8, [withRounds('sep-1', [2, 1]), withRounds('sep-2', [1, 3])]);
    const noField = board(Sport.BASKETBALL, { sportEventParticipantId: 'sep-1', name: 'Duke', score: 1, detail: { scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 1, upsetBonusPoints: 0, isAlive: true, outInRoundNumber: null, games: [], nextGame: null }, asOf: null }, null, 'KNOCKOUT_ROUND_POINTS');

    expect(response.roundNumbers).toEqual([1, 2, 3, 4]);
    expect(noField.roundNumbers).toEqual([]);
  });

  it('states every score as the board\'s scoring definition shows it: a golf total and pick to par, a level board\'s entries at E (0 for points), an unplayed round at its to-par, and no text for a score not yet scored', () => {
    const response = board(Sport.GOLF, { sportEventParticipantId: 'sep-1', name: 'Scottie', score: 0, detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [] }, asOf: null }, null, 'STROKES_TO_PAR_TOTAL', 8);
    const unscored = board(Sport.GOLF, { sportEventParticipantId: 'sep-1', name: 'Scottie', score: null, detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [] }, asOf: null }, null);
    const points = board(Sport.BASKETBALL, { sportEventParticipantId: 'sep-1', name: 'Duke', score: 7, detail: { scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 2, upsetBonusPoints: 0, isAlive: true, outInRoundNumber: null, games: [], nextGame: null }, asOf: null }, null, 'KNOCKOUT_ROUND_POINTS');

    const level = board(Sport.GOLF, { sportEventParticipantId: 'sep-1', name: 'Scottie', score: null, detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [] }, asOf: null }, null, 'STROKES_TO_PAR_TOTAL', 8, [], true);
    const levelPoints = board(Sport.BASKETBALL, { sportEventParticipantId: 'sep-1', name: 'Duke', score: null, detail: { scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 0, upsetBonusPoints: 0, isAlive: true, outInRoundNumber: null, games: [], nextGame: null }, asOf: null }, null, 'KNOCKOUT_ROUND_POINTS', null, [], true);

    expect([response.entries[0].totalScoreText, response.entries[0].picks[0].golf?.scoreToParText, level.entries[0].totalScoreText, response.unplayedRoundToParText]).toEqual(['+3', 'E', 'E', '+8']);
    expect(unscored.entries[0].picks[0].golf?.scoreToParText).toBeNull();
    expect([points.entries[0].totalScoreText, levelPoints.entries[0].totalScoreText, points.unplayedRoundToParText]).toEqual(['3', '0', null]);
  });

  it('publishes a knockout team pick\'s points with their text, wins, upset bonus, whether it is alive, the round it went out in and its games on the knockout block, the others null', () => {
    const games = [
      { roundNumber: 1, opponentId: 'sep-9', outcome: MatchSideOutcome.WON, score: 81, opponentScore: 76 },
      { roundNumber: 2, opponentId: 'sep-3', outcome: MatchSideOutcome.LOST, score: 70, opponentScore: null },
    ];
    const response = board(Sport.BASKETBALL, {
      sportEventParticipantId: 'sep-1',
      name: 'Duke',
      score: 7,
      detail: { scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 2, upsetBonusPoints: 3, isAlive: false, outInRoundNumber: 2, games, nextGame: null },
      asOf: null,
    }, null, 'KNOCKOUT_ROUND_POINTS');

    const [pick] = response.entries[0].picks;
    expect(pick).toEqual(expect.objectContaining({ golf: null, race: null, knockout: { points: 7, pointsText: '7', wins: 2, upsetBonusPoints: 3, isAlive: false, outInRoundNumber: 2, games, nextGame: null } }));
    expect(response.asOf).toBeNull();
  });

  it('publishes a team still in with its next game\'s round, opponent, start as an ISO string and whether it is under way (#3140)', () => {
    const response = board(Sport.BASKETBALL, {
      sportEventParticipantId: 'sep-1',
      name: 'Duke',
      score: 1,
      detail: {
        scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 1, upsetBonusPoints: 0, isAlive: true, outInRoundNumber: null, games: [],
        nextGame: { roundNumber: 2, opponentId: null, scheduledDate: new Date('2026-03-28T22:09:00.000Z'), inProgress: false },
      },
      asOf: null,
    }, null, 'KNOCKOUT_ROUND_POINTS');

    expect(response.entries[0].picks[0]?.knockout?.nextGame).toEqual({ roundNumber: 2, opponentId: null, startsAt: '2026-03-28T22:09:00.000Z', inProgress: false });
    expect(response.asOf).toBeNull();
  });

  it('publishes a composite total pick\'s points with their text, the Games that scored the player and their stat line with each stat\'s points on the composite block, the family blocks null', () => {
    const response = board(Sport.FOOTBALL, {
      sportEventParticipantId: 'sep-1',
      name: 'Quinn Barr',
      score: 31,
      detail: { scoringDefinition: 'COMPOSITE_TOTAL', gameCount: 1, stats: [{ stat: 'PASSING_TOUCHDOWNS', value: 2, points: 12 }, { stat: 'PASSING_YARDS', value: 290, points: 29 }] },
      asOf: null,
    }, null, 'COMPOSITE_TOTAL');

    const [pick] = response.entries[0].picks;
    expect(pick).toEqual(expect.objectContaining({ golf: null, race: null, knockout: null, composite: { points: 31, pointsText: '31', gameCount: 1, stats: [{ stat: 'PASSING_TOUCHDOWNS', value: 2, points: 12 }, { stat: 'PASSING_YARDS', value: 290, points: 29 }] } }));
  });

  it('sends no points text for a race, knockout or composite pick not yet scored, so a client shows the pick as unscored', () => {
    const unscored = [
      board(Sport.HORSE_RACING, { sportEventParticipantId: 'sep-1', name: 'Arrow', score: null, detail: { scoringFamily: ScoringFamily.FINISH_POSITION }, asOf: null }, null, 'FINISH_POSITION_POINTS'),
      board(Sport.BASKETBALL, { sportEventParticipantId: 'sep-1', name: 'Duke', score: null, detail: { scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 0, upsetBonusPoints: 0, isAlive: true, outInRoundNumber: null, games: [], nextGame: null }, asOf: null }, null, 'KNOCKOUT_ROUND_POINTS'),
      board(Sport.FOOTBALL, { sportEventParticipantId: 'sep-1', name: 'Quinn Barr', score: null, detail: { scoringDefinition: 'COMPOSITE_TOTAL', gameCount: 0, stats: [] }, asOf: null }, null, 'COMPOSITE_TOTAL'),
    ].map((response) => response.entries[0].picks[0]);

    expect(unscored.map((pick) => [pick.race, pick.knockout, pick.composite].find((detail) => detail !== null))).toEqual([
      { points: null, pointsText: null },
      { points: null, pointsText: null, wins: 0, upsetBonusPoints: 0, isAlive: true, outInRoundNumber: null, games: [], nextGame: null },
      { points: null, pointsText: null, gameCount: 0, stats: [] },
    ]);
  });

  it('lays out a composite total board as a field of the picked players although its football event is head to head, and a knockout board on the same event as matchups', () => {
    const player = { sportEventParticipantId: 'sep-1', name: 'Quinn Barr', score: 31, detail: { scoringDefinition: 'COMPOSITE_TOTAL' as const, gameCount: 1, stats: [] }, asOf: null };
    const team: ParticipantScore = { sportEventParticipantId: 'sep-2', name: 'Eagles', score: 4, detail: { scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 2, upsetBonusPoints: 0, isAlive: true, outInRoundNumber: null, games: [], nextGame: null }, asOf: null };

    const clutch = board(Sport.FOOTBALL, player, null, 'COMPOSITE_TOTAL');
    const knockout = board(Sport.FOOTBALL, team, null, 'KNOCKOUT_ROUND_POINTS');

    expect(clutch.scoringFamily).toBe(ScoringFamily.HEAD_TO_HEAD);
    expect(clutch.boardLayout).toBe(BoardLayout.FIELD);
    expect(knockout.boardLayout).toBe(BoardLayout.MATCHUPS);
  });

  it('answers a stored leaderboard with the board it holds, unchanged', () => {
    const stored = board(Sport.GOLF, {
      sportEventParticipantId: 'sep-1', name: 'Scottie', score: null, detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [] }, asOf: null,
    }, null);

    expect(toContestLeaderboardReadResponse({ board: stored })).toBe(stored);
  });
});

describe('contest entry mappers', () => {
  const CREATED = new Date('2026-04-01T00:00:00.000Z');
  const row = {
    id: 'entry-1',
    contestId: 'contest-1',
    squadId: 'squad-1',
    squadName: 'Squad',
    entryNumber: 1,
    name: 'Mine',
    slots: [
      { contestSeasonSlotId: 'contest-slot-1', status: ContestEntryStatus.SUBMITTED, submittedAt: CREATED },
      { contestSeasonSlotId: 'contest-slot-2', status: ContestEntryStatus.DRAFT },
    ],
    // The service reads a roster entry's tiebreaker off its one slot row (#2016); none here.
    tiebreakerValue: null,
    picksCount: 2,
    createdAt: CREATED,
    updatedAt: CREATED,
  };

  /** The entry as the entry list answers it. */
  const listRowOf = (entry: ContestEntrySummaryRow) => toContestEntryListResponse({ entries: [entry], enteredTeamCount: 1, leagueTeamCount: 1 }).entries[0];
  /** Both slots locked, with no results to show. */
  const nothingOpen = { refusals: new Map(['contest-slot-1', 'contest-slot-2'].map((id) => [id, SlotPicksRefusal.LOCKED])), shownSlotId: null, resultSlotIds: [] };
  const noPicks = { lineupValue: null, participants: [], spends: [] };

  it('maps a list row to the entry\'s id, its name and its team, and nothing else', () => {
    expect(listRowOf({ id: 'entry-1', name: 'Mine', squadId: 'squad-1', squadName: 'Squad' }))
      .toEqual({ id: 'entry-1', name: 'Mine', squad: { id: 'squad-1', name: 'Squad' } });
  });

  it('holds every field of the list row in the detail, with an empty lineup when no pick is shown, each slot\'s status and why its picks cannot change, the slot its page opens on and those it has results for', () => {
    const [closed, editable] = row.slots.map((slot) => slot.contestSeasonSlotId);
    const shown = { refusals: new Map([[closed, SlotPicksRefusal.LOCKED], [editable, null]]), shownSlotId: editable, resultSlotIds: [closed] };
    const dto = toContestEntryDetail(row, noPicks, shown);

    expect(dto).toMatchObject(listRowOf(row));
    expect(dto.participants).toEqual([]);
    expect(dto.spends).toEqual([]);
    expect(dto.lineupValue).toBeNull();
    expect(dto.tiebreakerValue).toBeNull();
    expect(dto.slots).toEqual(row.slots.map(({ contestSeasonSlotId, status }) => ({ contestSeasonSlotId, status, editRefusal: contestSeasonSlotId === editable ? null : SlotPicksRefusal.LOCKED })));
    expect(dto.shownSlotId).toBe(editable);
    expect(dto.resultSlotIds).toEqual([closed]);
  });

  it('refuses a detail with a slot nobody answered for, rather than calling it open', () => {
    expect(() => toContestEntryDetail(row, noPicks, { refusals: new Map(), shownSlotId: null, resultSlotIds: [] })).toThrow('contest-slot-1');
  });

  it('shows an entry\'s picks when given, each with its field row, when it was picked, its tier and price, the value its picks show, and the entry\'s spends', () => {
    const dto = toContestEntryDetail({ ...row, tiebreakerValue: 140 }, {
      lineupValue: LineupValue.PRICE,
      participants: [
        { pickId: 'p1', sportEventParticipantId: 'sep-1', sportEventId: 'event-1', participantId: 'x1', participantName: 'One', pickedAt: CREATED, tierNumber: null, price: 12_000 },
        {
          pickId: 'p2',
          sportEventParticipantId: 'sep-2',
          sportEventId: 'event-1',
          participantId: 'x2',
          participantName: 'Two',
          pickedAt: CREATED,
          tierNumber: 2,
          price: null,
        },
      ],
      spends: [{ sportEventId: 'event-1', spent: 12_000, salaryCap: 50_000 }],
    }, nothingOpen);

    expect(dto.tiebreakerValue).toBe(140);
    expect(dto.participants.map((pick) => [pick.sportEventParticipantId, pick.pickedAt, pick.tierNumber, pick.price])).toEqual([
      ['sep-1', CREATED.toISOString(), null, 12_000],
      ['sep-2', CREATED.toISOString(), 2, null],
    ]);
    expect(dto.lineupValue).toBe(LineupValue.PRICE);
    expect(dto.spends).toEqual([{ sportEventId: 'event-1', spent: 12_000, salaryCap: 50_000 }]);
  });

  it('wraps an entry for its write and detail responses, and a list of rows with the two numbers beside it', () => {
    const entry = toContestEntryDetail(row, noPicks, nothingOpen);
    const listed = listRowOf(row);

    expect(toContestEntryResponse('contest-1', entry)).toEqual({ contestId: 'contest-1', entry });
    expect(toContestEntryDetailResponse('contest-1', entry)).toEqual({ contestId: 'contest-1', entry });
    expect(toContestEntryListResponse({ entries: [row, row], enteredTeamCount: 1, leagueTeamCount: 4 })).toEqual({ entries: [listed, listed], enteredTeamCount: 1, leagueTeamCount: 4 });
  });

  it('answers the viewer\'s entries as the one list of rows the service gives, in its order, and nothing else', () => {
    const place = { entryId: row.id, position: 2, tied: false, displayPosition: '2', isOut: false };
    const mine = [
      { id: row.id, name: row.name, contestId: row.contestId, status: ContestEntryStatus.SUBMITTED, openPickSlot: { contestSeasonSlotId: 'contest-slot-2', weekNumber: 2, status: ContestEntryStatus.DRAFT }, canAddEntry: false, place, isContestBest: true },
      { id: 'entry-2', name: 'Second', contestId: row.contestId, status: ContestEntryStatus.DRAFT, openPickSlot: null, canAddEntry: false, place: null, isContestBest: false },
    ];

    expect(toMyContestEntryListResponse(mine)).toEqual({ entries: mine });
  });
});
