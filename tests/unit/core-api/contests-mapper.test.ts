import { sportPlay } from '../../support/sport-play';
import { expect } from '@jest/globals';
import { ContestBoard, ContestEntryMethod, ContestEntryRefusal, ContestEntryStatus, ContestStatus, ContestType, EntryReminderBlock, LineupValue, ParticipantType, ScoringFamily, SeasonSlotStatus, SlotKind, SlotPicksRefusal, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import {
  toContestEntryDetailResponse,
  toContestEntryDetail,
  toContestEntryListResponse,
  toContestEntryResponse,
  toContestListResponse,
  toContestResponse,
  toMyContestEntryListResponse,
} from '../../../packages/core-api/src/mappers/contests.mapper';
import type { ContestEntrySummaryRow } from '@poolmaster/shared/db';
import type { ContestEntrySummaryDto } from '@poolmaster/shared/dto';
import type { ContestWithSport, SportEvent } from '@poolmaster/shared/domain';
import { buildContest, buildCoveredSlot, buildSportEvent } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import type { ContestDetail, CurrentContest } from '../../../packages/core-api/src/modules/contests/service';
import type { EntryReminderOffer } from '../../../packages/core-api/src/modules/notifications/entry-reminder-sends';

const MASTERS = buildSportEvent({ id: 'event-1', name: 'The Masters', startDate: new Date('2026-04-09T12:40:00.000Z'), endDate: undefined, status: SportEventStatus.SCHEDULED, ...sportPlay(Sport.GOLF) });
const PGA = { ...MASTERS, id: 'event-2', name: 'PGA Championship', startDate: new Date('2026-05-14T12:00:00.000Z') };

/** A current contest as the service lists it: no close or start, and taking no entries, unless told. */
function listed(contest: ContestWithSport, overrides: Partial<Omit<CurrentContest, 'contest'>> = {}): CurrentContest {
  return { contest, locksAt: null, startsAt: null, eventName: null, entriesOpen: false, canOpen: false, canDelete: false, ...overrides };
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
    isBeingSetUp: false,
    isPickingOver: false,
    resultsShown: false,
    myEntryIds: [],
    myFinishes: [],
    entriesPerContest: null,
    isFull: false,
    entriesOpen: true,
    canOpen: false,
    canDelete: false,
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

/** When a list was answered and when to read it again, as the service gives them beside its rows (#4401). */
const LIST_TIMES = { answeredAt: new Date('2026-04-01T12:00:00.000Z'), checkAgainAt: new Date('2026-04-09T12:35:00.000Z') };

describe('toContestListResponse', () => {
  it('gives each listed contest its own row, its close and start and whether it takes entries, in the order given, and nothing else (#3980)', () => {
    const response = toContestListResponse({ contests: [
      listed(buildContest({ id: 'contest-2', name: 'Second', sportEventIds: ['event-1'] }), { entriesOpen: true, locksAt: new Date('2026-04-09T12:35:00.000Z'), startsAt: new Date('2026-04-09T12:40:00.000Z') }),
      listed(buildContest({ id: 'contest-1', name: 'First', sportEventIds: ['event-1'] })),
    ], noneInAnyView: false, times: LIST_TIMES });

    expect(response.contests.map((contest) => [contest.id, contest.entriesOpen, contest.locksAt, contest.startsAt])).toEqual([
      ['contest-2', true, '2026-04-09T12:35:00.000Z', '2026-04-09T12:40:00.000Z'],
      ['contest-1', false, null, null],
    ]);
    // A contest list row carries no covered slots, events, entry counts, cap or viewer answer.
    expect(Object.keys(expectDefined(response.contests.at(0))).sort()).toEqual([
      'board', 'canDelete', 'canOpen', 'championshipYear', 'contestFormat', 'contestType', 'drawnAt', 'entriesOpen', 'eventName', 'id', 'leagueId', 'locksAt', 'membersPick', 'name', 'sport', 'sportUrlSegment', 'startsAt', 'status',
    ]);
  });

  it('says whether each contest\'s members choose their picks: not in a random draw, whose draw deals them (#2698)', () => {
    const response = toContestListResponse({ contests: [
      listed(buildContest({ id: 'draw', contestType: ContestType.RANDOM_DRAW, sportEventIds: ['event-1'] })),
      listed(buildContest({ id: 'tiered', contestType: ContestType.TIERED, sportEventIds: ['event-1'] })),
    ], noneInAnyView: false, times: LIST_TIMES });

    expect(response.contests.map((contest) => [contest.id, contest.membersPick])).toEqual([['draw', false], ['tiered', true]]);
  });

  it('says what each contest\'s board is, so a list draws a squares grid and a leaderboard without knowing the contest type (#4377)', () => {
    const response = toContestListResponse({ contests: [
      listed(buildContest({ id: 'squares', contestType: ContestType.SQUARES, sportEventIds: ['event-1'] })),
      listed(buildContest({ id: 'tiered', contestType: ContestType.TIERED, sportEventIds: ['event-1'] })),
    ], noneInAnyView: false, times: LIST_TIMES });

    expect(response.contests.map((contest) => [contest.id, contest.board])).toEqual([['squares', ContestBoard.SQUARES], ['tiered', ContestBoard.ROSTER]]);
  });
});

describe('toContestResponse', () => {
  it('says what the contest\'s board is and how an entry in it is made (#4377)', () => {
    const { contest } = answerOf(detail(buildContest({ id: 'week-picks', contestType: ContestType.SURVIVOR, sportEventIds: ['event-1'] })));

    expect([contest.board, contest.entryMethod]).toEqual([ContestBoard.SURVIVOR, ContestEntryMethod.GAME_PICKS]);
  });

  it('sends whether a contest can be opened or deleted and whether it shows its results as the service says them (#4386)', () => {
    const contest = buildContest({ id: 'contest-1' });
    for (const said of [true, false]) {
      expect(answerOf(detail(contest, { canOpen: said, canDelete: !said, resultsShown: said })).contest).toMatchObject({ canOpen: said, canDelete: !said, resultsShown: said });
      expect(toContestListResponse({ contests: [listed(contest, { canOpen: said, canDelete: !said })], noneInAnyView: false, times: LIST_TIMES }).contests).toEqual([expect.objectContaining({ canOpen: said, canDelete: !said })]);
    }
  });

  it.each([[ContestStatus.ACTIVE, null], [ContestStatus.COMPLETED, 2025]])('names the year whose finished contests list a %s contest as %s (#4386)', (status, historyYear) => {
    expect(answerOf(detail(buildContest({ id: 'contest-1', status, championshipYear: 2025 }))).contest).toMatchObject({ historyYear, championshipYear: 2025 });
  });

  it('extends the contest\'s list row: every field of the row, with the same values, is on the one-contest answer', () => {
    const contest = buildContest({ id: 'contest-1', sportEventIds: ['event-1'] });
    const times = { locksAt: new Date('2026-04-09T12:35:00.000Z'), startsAt: new Date('2026-04-09T12:40:00.000Z') };
    const [row] = toContestListResponse({ contests: [listed(contest, { ...times, entriesOpen: true })], noneInAnyView: false, times: LIST_TIMES }).contests;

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

    expect(answerOf(detail(contest), { block: EntryReminderBlock.SENT_RECENTLY, availableAgainAt, unlockedBy: null }).contest.entryReminder)
      .toEqual({ block: 'SENT_RECENTLY', availableAgainAt: '2026-04-08T12:00:00.000Z', unlockedBy: null });
    expect(answerOf(detail(contest), { block: null, availableAgainAt: null, unlockedBy: null }).contest.entryReminder).toEqual({ block: null, availableAgainAt: null, unlockedBy: null });
    expect(answerOf(detail(contest)).contest.entryReminder).toBeNull();
  });

  it('hands on whether the contest is being set up, and the places the viewer\'s entries finished in', () => {
    const contest = buildContest({ id: 'contest-1' });

    expect(answerOf(detail(contest, { isBeingSetUp: true })).contest).toMatchObject({ isBeingSetUp: true, myFinishes: [] });
    expect(answerOf(detail(contest, { myFinishes: [3, 12] })).contest).toMatchObject({ isBeingSetUp: false, myFinishes: [3, 12] });
  });

  it('says the viewer can enter exactly when the service gives no refusal, and hands on the reason and whether the contest is full as given (#2633, #3980)', () => {
    const answer = (overrides: Partial<ContestDetail>) => {
      const { entryRefusal, isFull } = answerOf(detail(buildContest({ id: 'contest-1' }), overrides)).contest;
      return { entryRefusal, isFull };
    };

    expect(answer({})).toEqual({ entryRefusal: null, isFull: false });
    expect(answer({ entryRefusal: 'CONTEST_FULL', isFull: true })).toEqual({ entryRefusal: 'CONTEST_FULL', isFull: true });
    expect(answer({ entryRefusal: 'TEAM_ENTRIES_USED' })).toEqual({ entryRefusal: 'TEAM_ENTRIES_USED', isFull: false });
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
    currentPick: null,
    currentSlotStatus: ContestEntryStatus.SUBMITTED,
    picksCount: 2,
    createdAt: CREATED,
    updatedAt: CREATED,
  };

  /** The entry as the entry list answers it. */
  const listRowOf = (entry: ContestEntrySummaryRow & Pick<ContestEntrySummaryDto, 'currentPick' | 'currentSlotStatus'>) => toContestEntryListResponse({ entries: [entry], enteredTeamCount: 1, leagueTeamCount: 1 }).entries[0];
  /** Both slots locked, with no results to show. */
  const nothingOpen = { refusals: new Map(['contest-slot-1', 'contest-slot-2'].map((id) => [id, SlotPicksRefusal.LOCKED])), shownSlotId: null, resultSlotIds: [] };
  const noPicks = { lineupValue: null, lineups: [] };

  it('maps a list row to the entry\'s id, its name, its team, its one pick and its status, and nothing else', () => {
    const currentPick = { contestSeasonSlotId: 'contest-slot-1', team: 'Packers', teamShortName: 'GB' };
    expect(listRowOf({ id: 'entry-1', name: 'Mine', squadId: 'squad-1', squadName: 'Squad', currentPick, currentSlotStatus: ContestEntryStatus.DRAFT }))
      .toEqual({ id: 'entry-1', name: 'Mine', squad: { id: 'squad-1', name: 'Squad' }, currentPick, currentSlotStatus: ContestEntryStatus.DRAFT });
  });

  it('holds every field of the list row in the detail, with an empty lineup when no pick is shown, each slot\'s status and why its picks cannot change, the slot its page opens on and those it has results for', () => {
    const [closed, editable] = row.slots.map((slot) => slot.contestSeasonSlotId);
    const shown = { refusals: new Map([[closed, SlotPicksRefusal.LOCKED], [editable, null]]), shownSlotId: editable, resultSlotIds: [closed] };
    const dto = toContestEntryDetail(row, noPicks, shown);

    expect(dto).toMatchObject(listRowOf(row));
    expect(dto.lineups).toEqual([]);
    expect(dto.lineupValue).toBeNull();
    expect(dto.tiebreakerValue).toBeNull();
    expect(dto.slots).toEqual(row.slots.map(({ contestSeasonSlotId, status }) => ({ contestSeasonSlotId, status, editRefusal: contestSeasonSlotId === editable ? null : SlotPicksRefusal.LOCKED })));
    expect(dto.shownSlotId).toBe(editable);
    expect(dto.resultSlotIds).toEqual([closed]);
  });

  it('refuses a detail with a slot nobody answered for, rather than calling it open', () => {
    expect(() => toContestEntryDetail(row, noPicks, { refusals: new Map(), shownSlotId: null, resultSlotIds: [] })).toThrow('contest-slot-1');
  });

  it('shows an entry\'s picks when given, each with its field row, when it was picked, its tier and price, the value its picks show, and what the entry spent', () => {
    const dto = toContestEntryDetail({ ...row, tiebreakerValue: 140 }, {
      lineupValue: LineupValue.PRICE,
      lineups: [{ sportEventId: 'event-1', spend: { spent: 12_000, salaryCap: 50_000 }, picks: [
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
      ] }],
    }, nothingOpen);

    expect(dto.tiebreakerValue).toBe(140);
    expect(dto.lineups.flatMap(({ picks }) => picks).map((pick) => [pick.sportEventParticipantId, pick.pickedAt, pick.tierNumber, pick.price])).toEqual([
      ['sep-1', CREATED.toISOString(), null, 12_000],
      ['sep-2', CREATED.toISOString(), 2, null],
    ]);
    expect(dto.lineupValue).toBe(LineupValue.PRICE);
    expect(dto.lineups.map(({ sportEventId, spend }) => [sportEventId, spend])).toEqual([['event-1', { spent: 12_000, salaryCap: 50_000 }]]);
  });

  it('wraps an entry for its write and detail responses, and a list of rows with the two numbers beside it', () => {
    const entry = toContestEntryDetail(row, noPicks, nothingOpen);
    const listed = listRowOf(row);

    expect(toContestEntryResponse('contest-1', entry)).toEqual({ contestId: 'contest-1', entry });
    expect(toContestEntryDetailResponse('contest-1', entry)).toEqual({ contestId: 'contest-1', entry });
    expect(toContestEntryListResponse({ entries: [row, row], enteredTeamCount: 1, leagueTeamCount: 4 })).toEqual({ entries: [listed, listed], enteredTeamCount: 1, leagueTeamCount: 4 });
  });

  it('answers the viewer\'s entries as the one list of rows the service gives, in its order, with when it was answered and when to read it again beside them', () => {
    const mine = [
      { id: row.id, name: row.name, contestId: row.contestId, status: ContestEntryStatus.SUBMITTED, openPickSlot: { contestSeasonSlotId: 'contest-slot-2', weekNumber: 2, status: ContestEntryStatus.DRAFT }, addEntryRefusal: ContestEntryRefusal.ENTRIES_CLOSED },
      { id: 'entry-2', name: 'Second', contestId: row.contestId, status: ContestEntryStatus.DRAFT, openPickSlot: null, addEntryRefusal: null },
    ];

    expect(toMyContestEntryListResponse({ entries: mine, times: LIST_TIMES })).toEqual({ entries: mine, answeredAt: '2026-04-01T12:00:00.000Z', checkAgainAt: '2026-04-09T12:35:00.000Z' });
  });
});
