import { sportPlay } from '../../support/sport-play';
import { expect } from '@jest/globals';
import { ContestEntryStatus, ContestType, LineupValue, ParticipantType, ScoringFamily, SeasonSlotStatus, SlotKind, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import {
  type ContestSportEventRow,
  toContestEntryDetailResponse,
  toContestEntryDetail,
  toContestEntryListResponse,
  toContestEntryResponse,
  toContestListResponse,
  toContestResponse,
  toMyContestEntriesResponse,
} from '../../../packages/core-api/src/mappers/contests.mapper';
import type { ContestEntrySummaryRow } from '@poolmaster/shared/db';
import { buildContest, buildCoveredSlot } from '../../factories';

describe('toContestListResponse', () => {
  const masters = {
    id: 'event-1',
    name: 'The Masters',
    weekName: null,
    startDate: new Date('2026-04-09T12:40:00.000Z'),
    status: SportEventStatus.SCHEDULED,
    ...sportPlay(Sport.GOLF),
  };
  const pga = {
    id: 'event-2',
    name: 'PGA Championship',
    weekName: null,
    startDate: new Date('2026-05-14T12:00:00.000Z'),
    status: SportEventStatus.SCHEDULED,
    ...sportPlay(Sport.GOLF),
  };

  it('gives each listed contest its entry count and its event\'s id, sequence, name, start and status', () => {
    const response = toContestListResponse(
      [buildContest({ id: 'contest-1', sportEventIds: ['event-1'] })],
      { allEntryCounts: new Map(), entryCaps: new Map([['contest-1', 50]]), entryCounts: new Map([['contest-1', 3]]), progress: new Map(), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set() },
      new Map([['event-1', masters]]),
    );

    expect(response.contests[0]).toMatchObject({
      entryCount: 3,
      entriesPerContest: 50,
      sportEvents: [{
        sportEventId: 'event-1',
        name: 'The Masters',
        startDate: '2026-04-09T12:40:00.000Z',
        status: SportEventStatus.SCHEDULED,
      }],
    });
  });

  it('says whether each listed contest takes entries now, as the service read it (#2881)', () => {
    const response = toContestListResponse(
      [buildContest({ id: 'contest-1', sportEventIds: ['event-1'] }), buildContest({ id: 'contest-2', sportEventIds: ['event-1'] })],
      { allEntryCounts: new Map(), entryCaps: new Map(), entryCounts: new Map(), progress: new Map(), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set(['contest-2']) },
      new Map([['event-1', masters]]),
    );

    expect(response.contests.map((contest) => contest.entriesOpen)).toEqual([false, true]);
  });

  it('says whether each contest\'s members choose their picks: not in a random draw, whose draw deals them (#2698)', () => {
    const response = toContestListResponse(
      [buildContest({ id: 'draw', contestType: ContestType.RANDOM_DRAW, sportEventIds: ['event-1'] }), buildContest({ id: 'tiered', contestType: ContestType.TIERED, sportEventIds: ['event-1'] })],
      { allEntryCounts: new Map(), entryCaps: new Map(), entryCounts: new Map(), progress: new Map(), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set() },
      new Map([['event-1', masters]]),
    );

    expect(response.contests.map((contest) => [contest.id, contest.membersPick])).toEqual([['draw', false], ['tiered', true]]);
  });

  it('says whether each contest picks players: a Clutch Card does, a tiered contest picks the event\'s own competitors (#4105)', () => {
    const response = toContestListResponse(
      [buildContest({ id: 'card', contestType: ContestType.CLUTCH_CARD, sportEventIds: ['event-1'] }), buildContest({ id: 'tiered', contestType: ContestType.TIERED, sportEventIds: ['event-1'] })],
      { allEntryCounts: new Map(), entryCaps: new Map(), entryCounts: new Map(), progress: new Map(), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set() },
      new Map([['event-1', masters]]),
    );

    expect(response.contests.map((contest) => [contest.id, contest.picksPlayers])).toEqual([['card', true], ['tiered', false]]);
  });

  it('carries each event\'s scheduled end, and null for an event with none, so a contest\'s schedule needs no event read (#1198)', () => {
    const response = toContestListResponse(
      [buildContest({ id: 'majors', sportEventIds: ['event-1', 'event-2'] })],
      { allEntryCounts: new Map(), entryCaps: new Map(), entryCounts: new Map(), progress: new Map(), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set() },
      new Map<string, ContestSportEventRow>([['event-1', { ...masters, endDate: new Date('2026-04-12T23:00:00.000Z') }], ['event-2', pga]]),
    );

    expect(response.contests[0]?.sportEvents.map((event) => event.endDate)).toEqual(['2026-04-12T23:00:00.000Z', null]);
  });

  it('lists a contest\'s covered slots in play order, each with its event, kind, status, competition code and entry slot (the contest\'s one, for a contest picked once), and dates as ISO strings (#2014, 18.A0)', () => {
    const week14 = buildCoveredSlot({ seasonSlotId: 'slot-14', contestSeasonSlotId: 'contest-slot-slot-14', slotDefinitionId: 'def-14', key: 'WEEK_14', slotKind: SlotKind.WEEK, weekNumber: 14, sportEventId: 'event-1', startsAt: new Date('2026-12-06T18:00:00.000Z') });
    const week15 = buildCoveredSlot({ seasonSlotId: 'slot-15', contestSeasonSlotId: 'contest-slot-slot-15', slotDefinitionId: 'def-15', key: 'WEEK_15', slotKind: SlotKind.WEEK, weekNumber: 15, status: SeasonSlotStatus.IN_PROGRESS, competitionName: 'Regular season' });
    const response = toContestListResponse(
      [buildContest({ id: 'pickem', sportEventIds: ['event-1'], coveredSlots: [week14, week15] })],
      { allEntryCounts: new Map(), entryCaps: new Map(), entryCounts: new Map(), progress: new Map(), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set() },
      new Map([['event-1', masters]]),
    );

    expect(response.contests[0]?.coveredSlots).toEqual([
      { seasonSlotId: 'slot-14', contestSeasonSlotId: 'contest-slot-slot-14', slotDefinitionId: 'def-14', key: 'WEEK_14', name: null, slotKind: SlotKind.WEEK, weekNumber: 14, status: SeasonSlotStatus.SCHEDULED, startsAt: '2026-12-06T18:00:00.000Z', endsAt: null, sportEventId: 'event-1', entrySlotId: 'contest-slot-slot-14', competitionCode: 'REGULAR' },
      { seasonSlotId: 'slot-15', contestSeasonSlotId: 'contest-slot-slot-15', slotDefinitionId: 'def-15', key: 'WEEK_15', name: null, slotKind: SlotKind.WEEK, weekNumber: 15, status: SeasonSlotStatus.IN_PROGRESS, startsAt: null, endsAt: null, sportEventId: null, entrySlotId: 'contest-slot-slot-14', competitionCode: 'REGULAR' },
    ]);
  });

  it('gives each listed contest every entry it holds, drafts included, so a list knows when its cap is reached (#1781)', () => {
    const response = toContestListResponse(
      [buildContest({ id: 'contest-1', sportEventIds: ['event-1'] })],
      { allEntryCounts: new Map([['contest-1', 10]]), entryCaps: new Map([['contest-1', 10]]), entryCounts: new Map([['contest-1', 4]]), progress: new Map(), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set() },
      new Map([['event-1', masters]]),
    );

    expect(response.contests[0]).toMatchObject({ isFull: true, entryCount: 4, entriesPerContest: 10 });
  });

  it('says a listed contest is full once every entry it holds, drafts included, reaches its cap, and never without a cap (#3133)', () => {
    const response = toContestListResponse(
      [
        buildContest({ id: 'full', sportEventIds: ['event-1'] }),
        buildContest({ id: 'room', sportEventIds: ['event-1'] }),
        buildContest({ id: 'no-cap', sportEventIds: ['event-1'] }),
      ],
      { allEntryCounts: new Map([['full', 10], ['room', 9], ['no-cap', 500]]), entryCaps: new Map([['full', 10], ['room', 10]]), entryCounts: new Map([['full', 1]]), progress: new Map(), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set() },
      new Map([['event-1', masters]]),
    );

    expect(response.contests.map((contest) => [contest.id, contest.isFull])).toEqual([['full', true], ['room', false], ['no-cap', false]]);
  });

  it('gives a live contest its progress and every other contest null (#1782)', () => {
    const response = toContestListResponse(
      [buildContest({ id: 'live', sportEventIds: ['event-1'] }), buildContest({ id: 'open', sportEventIds: ['event-1'] })],
      { allEntryCounts: new Map(), entryCaps: new Map(), entryCounts: new Map(), progress: new Map([['live', { played: 9, total: 14, unit: 'GAMES' as const }]]), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set() },
      new Map([['event-1', masters]]),
    );

    expect(response.contests.map((contest) => contest.progress)).toEqual([{ played: 9, total: 14, unit: 'GAMES' }, null]);
  });

  it('leaves an event that was not found out of the contest\'s events rather than inventing one', () => {
    const response = toContestListResponse(
      [buildContest({ id: 'lost-event', sportEventIds: ['event-gone'] })],
      { allEntryCounts: new Map(), entryCaps: new Map(), entryCounts: new Map(), progress: new Map(), currentSlotIds: new Map(), openPickSlotIds: new Map(), times: new Map(), canEnter: new Map(), entriesOpen: new Set() },
      new Map([['event-1', masters]]),
    );

    expect(response.contests[0]?.sportEvents).toEqual([]);
  });
});

describe('toContestResponse events', () => {
  it('gives a single-contest read its events too, so a page reads each event\'s name and status from it', () => {
    expect(toContestResponse(buildContest({ id: 'contest-1', sportEventIds: ['event-1'] }), new Map([['event-1', masters()]]), { entriesPerContest: 20, currentSlotId: null, times: null }).contest.sportEvents)
      .toEqual([expect.objectContaining({ sportEventId: 'event-1', name: 'The Masters' })]);
  });

  it('carries each event\'s sport league participant type and scoring family on the contest\'s event, so a page reads the event\'s definition', () => {
    const worldSeries = {
      id: 'event-1', name: 'World Series', weekName: null, startDate: new Date('2026-10-23T00:08:00.000Z'), status: SportEventStatus.SCHEDULED,
      participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD,
    };
    const [golfEvent] = toContestResponse(buildContest({ id: 'contest-1', sportEventIds: ['event-1'] }), new Map([['event-1', masters()]]), { entriesPerContest: 20, currentSlotId: null, times: null }).contest.sportEvents;
    const [bracketEvent] = toContestResponse(buildContest({ id: 'contest-2', sportEventIds: ['event-1'] }), new Map([['event-1', worldSeries]]), { entriesPerContest: 20, currentSlotId: null, times: null }).contest.sportEvents;

    expect([golfEvent.participantType, golfEvent.scoringFamily]).toEqual([ParticipantType.INDIVIDUAL, ScoringFamily.STROKE_PLAY]);
    expect([bracketEvent.participantType, bracketEvent.scoringFamily]).toEqual([ParticipantType.TEAM, ScoringFamily.HEAD_TO_HEAD]);
  });

  it('sends the contest\'s lock as when entries close and its first game\'s start apart from it, and neither while the service has none (#3079)', () => {
    const times = { locksAt: new Date('2026-04-09T12:35:00.000Z'), startsAt: new Date('2026-04-09T12:40:00.000Z') };
    expect(toContestResponse(buildContest({ id: 'contest-1' }), new Map(), { entriesPerContest: null, currentSlotId: null, times }).contest)
      .toMatchObject({ locksAt: '2026-04-09T12:35:00.000Z', startsAt: '2026-04-09T12:40:00.000Z' });
    expect(toContestResponse(buildContest({ id: 'contest-1' }), new Map(), { entriesPerContest: null, currentSlotId: null, times: null }).contest)
      .toMatchObject({ locksAt: null, startsAt: null });
  });

  it('gives a single-contest read its entry cap, and a contest with no cap none', () => {
    expect(toContestResponse(buildContest({ id: 'contest-1' }), new Map(), { entriesPerContest: 200, currentSlotId: null, times: null }).contest.entriesPerContest).toBe(200);
    expect(toContestResponse(buildContest({ id: 'contest-1' }), new Map(), { entriesPerContest: null, currentSlotId: null, times: null }).contest.entriesPerContest).toBeNull();
  });

  function masters() {
    return { id: 'event-1', name: 'The Masters', weekName: null, startDate: new Date('2026-04-09T12:40:00.000Z'), status: SportEventStatus.SCHEDULED, ...sportPlay(Sport.GOLF) };
  }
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
  const noPicks = { lineupValue: null, participants: [], spends: [] };

  it('maps a list row to the entry\'s id, its name and its team, and nothing else', () => {
    expect(listRowOf({ id: 'entry-1', name: 'Mine', squadId: 'squad-1', squadName: 'Squad' }))
      .toEqual({ id: 'entry-1', name: 'Mine', squad: { id: 'squad-1', name: 'Squad' } });
  });

  it('holds every field of the list row in the detail, with an empty lineup when no pick is shown, each slot\'s status and whether its picks can still change, and the slot its page opens on', () => {
    const editable = row.slots[1].contestSeasonSlotId;
    const dto = toContestEntryDetail(row, noPicks, { editableSlotIds: new Set([editable]), shownSlotId: editable });

    expect(dto).toMatchObject(listRowOf(row));
    expect(dto.participants).toEqual([]);
    expect(dto.spends).toEqual([]);
    expect(dto.lineupValue).toBeNull();
    expect(dto.tiebreakerValue).toBeNull();
    expect(dto.slots).toEqual(row.slots.map(({ contestSeasonSlotId, status }) => ({ contestSeasonSlotId, status, canEdit: contestSeasonSlotId === editable })));
    expect(dto.shownSlotId).toBe(editable);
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
    }, { editableSlotIds: new Set(), shownSlotId: null });

    expect(dto.tiebreakerValue).toBe(140);
    expect(dto.participants.map((pick) => [pick.sportEventParticipantId, pick.pickedAt, pick.tierNumber, pick.price])).toEqual([
      ['sep-1', CREATED.toISOString(), null, 12_000],
      ['sep-2', CREATED.toISOString(), 2, null],
    ]);
    expect(dto.lineupValue).toBe(LineupValue.PRICE);
    expect(dto.spends).toEqual([{ sportEventId: 'event-1', spent: 12_000, salaryCap: 50_000 }]);
  });

  it('wraps an entry for its write and detail responses, and a list of rows with the two numbers beside it', () => {
    const entry = toContestEntryDetail(row, noPicks, { editableSlotIds: new Set(), shownSlotId: null });
    const listed = listRowOf(row);

    expect(toContestEntryResponse('contest-1', entry)).toEqual({ contestId: 'contest-1', entry });
    expect(toContestEntryDetailResponse('contest-1', entry)).toEqual({ contestId: 'contest-1', entry });
    expect(toContestEntryListResponse({ entries: [row, row], enteredTeamCount: 1, leagueTeamCount: 4 })).toEqual({ entries: [listed, listed], enteredTeamCount: 1, leagueTeamCount: 4 });
  });

  it('answers each of the viewer\'s entries as its id, name and slot statuses, with its place', () => {
    const place = { entryId: row.id, position: 2, tied: false, displayPosition: '2', isOut: false };
    const mine = { contests: [{ contestId: row.contestId, entries: [{ entry: row, place }], bestPlace: place }] };

    expect(toMyContestEntriesResponse(mine)).toEqual({
      contests: [{
        contestId: 'contest-1',
        entries: [{
          entry: {
            id: 'entry-1',
            name: 'Mine',
            slots: [
              { contestSeasonSlotId: 'contest-slot-1', status: ContestEntryStatus.SUBMITTED },
              { contestSeasonSlotId: 'contest-slot-2', status: ContestEntryStatus.DRAFT },
            ],
          },
          place,
        }],
        bestPlace: place,
      }],
    });
  });
});
