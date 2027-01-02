import { fakePickSheet, type FakePickSheet, type PickSheetFixtureTier } from '../../support/fake-pick-sheet';
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { sportEventSlots } from '../../support/sport-play';
import { JobStartedAs, CodedError, BackgroundJobType, LeagueStatus, PicksSubmitRefusal, ContestEntryStatus, ContestStatus, ContestType, LeagueMembershipStatus, LeagueRole, SeasonSlotStatus, Sport, SportEventStatus, SportEventParticipantStatus, TierSetKind, TemplateCoverageMode, TiebreakerKind } from '@poolmaster/shared/domain';
import type {
  Contest,
  ContestConfiguration,
  ContestEntry,
  ContestEntryPick,
  BackgroundJobRequest,
  LeagueMembership,
  SportEvent,
  SportEventParticipant,
  SquadMembership,
} from '@poolmaster/shared/domain';
import { RosterPickPool } from '@poolmaster/shared/db';
import type { RosterPickReads } from '../../../packages/core-api/src/modules/contest-entry-picks';
import type { ContestEntryPickWithParticipant, ContestEntryWithSquad } from '@poolmaster/shared/db';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { testDomainEvents } from '../../support/domain-events';
import { inMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaCommissioner, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { SelectionService } from '../../../packages/core-api/src/modules/selections/service';
import { dealRandomDraw } from '../../../packages/core-api/src/modules/selections/selection-engines/random-draw';
import type { SelectionServiceDeps } from '../../../packages/core-api/src/modules/selections/service';
import { EntryPickChangeService, type EntryPickChangeServiceDeps } from '../../../packages/core-api/src/modules/selections/entry-pick-change-service';
import { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import { expectDefined } from '../../support/expect-defined';
import { SportEventTierService } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { ContestEntryPickService } from '../../../packages/core-api/src/modules/contest-entry-picks';
import { buildCoveredSlot, buildMembership, buildSquad } from '../../factories';
import { testSlotsLockedAtEventStart } from '../../support/test-slot-locks';
import {
  fakeContestConfigurationRepo,
  fakeRosterPicks,
  fakeContestEntryRepo,
  fakeContestRepo,
  fakeLeagueMembershipRepo,
  fakeParticipantRepo,
  fakeSportEventParticipantRepo,
  fakeSquadMembershipRepo,
  fakeSquadRepo,
} from '../../support/repo-fakes';
import { stubInstance } from '../../support/stub-instance';
import { sportEventPlayOf, sportEventRowOf } from '../../support/sport-event-reads';
import { contestTypeDefinitions, withTypeDefinition } from '../../support/contest-type-definitions';
import { statusOf } from '../../support/api-error-definitions';

// #324 — SelectionService over port fakes.
//
// This is the coverage the module could not have before: every one of the submission path's
// ten error codes, and — the part that matters most — the two outcomes a boolean guard cannot
// express. The first abstraction's `validatePick` returned
// `{ valid, reason }`, which is why the engines #323 deleted could enforce only three rules
// and, given a full tier, rejected the pick where the live route replaces it. So the replace
// and toggle-off assertions below are not incidental: they are the behaviour that the shape
// of this service exists to keep expressible.
//
// What these tests assert is the returned value, the typed error's code, and
// the presence or absence of a pick write — per `rules/architecture-rules.md` §5 *Traps in the
// service layers*, not which repository method was called with what.

const CONTEST_ID = 'contest-1';
const LEAGUE_ID = 'league-1';
const EVENT_ID = 'event-1';
// The contest's row for the event's one Season slot (#2016): where each entry's status is kept.
const ENTRY_SLOT_ID = 'contest-slot-season-slot-tournament';
const ENTRY_ID = 'entry-1';
const OTHER_ENTRY_ID = 'entry-2';
const OWNER_USER_ID = 'user-owner';
const SQUAD_ID = 'squad-1';
/** When every test's `recordDraw` says the draw was recorded. */
const RECORDED_DRAW_AT = new Date('2026-04-01T12:00:05.000Z');

const TIER_GROUPS = [
  {
    tierKey: 'tier-1',
    tierNumber: 1,
    participants: [
      { sportEventParticipantId: 'sep-a', participantId: 'p-a', tierOrderIndex: 1, price: 100 },
      { sportEventParticipantId: 'sep-b', participantId: 'p-b', tierOrderIndex: 2, price: 90 },
      { sportEventParticipantId: 'sep-c', participantId: 'p-c', tierOrderIndex: 3, price: 80 },
    ],
  },
  {
    tierKey: 'tier-2',
    tierNumber: 2,
    participants: [
      { sportEventParticipantId: 'sep-d', participantId: 'p-d', tierOrderIndex: 1, price: 40 },
    ],
  },
];

const VALUATIONS = [
  { sportEventParticipantId: 'sep-a', participantId: 'p-a', tierId: 't1', tierKey: 'tier-1', tierNumber: 1, tierOrderIndex: 1, price: 100 },
  { sportEventParticipantId: 'sep-b', participantId: 'p-b', tierId: 't1', tierKey: 'tier-1', tierNumber: 1, tierOrderIndex: 2, price: 90 },
  { sportEventParticipantId: 'sep-c', participantId: 'p-c', tierId: 't1', tierKey: 'tier-1', tierNumber: 1, tierOrderIndex: 3, price: 80 },
  { sportEventParticipantId: 'sep-d', participantId: 'p-d', tierId: 't2', tierKey: 'tier-2', tierNumber: 2, tierOrderIndex: 1, price: 40 },
];

const TIMESTAMPS = {
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

function contest(overrides: Partial<Contest> = {}): Contest {
  return withTypeDefinition({
    id: CONTEST_ID,
    leagueId: LEAGUE_ID,
    leagueStatus: LeagueStatus.ACTIVE,
    sportEventIds: [EVENT_ID],
    coveredSlotDefinitionIds: ['def-tournament'],
    coveredSeasonSlotIds: ['season-slot-tournament'],
    // A test tournament slot, locked at its event's start (#3078): a test that moves the event's
    // start moves the contest's lock with it (`testSlotsLockedAtEventStart`).
    coveredSlots: [buildCoveredSlot({ seasonSlotId: 'season-slot-tournament', slotDefinitionId: 'def-tournament', sportEventId: EVENT_ID, isTestData: true })],
    name: 'Masters Pool',
    sportLeagueSeasonId: 'season-2026',
    championshipYear: 2026,
    status: ContestStatus.OPEN,
    contestType: ContestType.TIERED,
    sport: Sport.GOLF,
    sportUrlSegment: 'golf',
    seasonName: '2026',
    sportLeagueName: 'PGA Tour',
    coverageMode: null,
    drawnAt: undefined,
    squaresGame: undefined,
    ...TIMESTAMPS,
    ...overrides,
  });
}

function configuration(overrides: Partial<ContestConfiguration> = {}): ContestConfiguration {
  return {
    id: 'config-1',
    templateId: 'template-1',
    coverageMode: TemplateCoverageMode.ONE_SLOT,
    tiebreaker: null,
    scoring: TEST_SCORING,
    contestId: CONTEST_ID,
    // Every tier takes the contest's picksPerTier (#479): two tiers × 2 is a roster of 4.
    rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 3 },
    ...TIMESTAMPS,
    ...overrides,
  };
}

function entry(
  id: string,
  squadId: string,
  name = `Entry ${id}`,
  status: ContestEntryStatus = 'DRAFT',
): ContestEntry {
  return {
    id,
    contestId: CONTEST_ID,
    squadId,
    entryNumber: 1,
    name,
    slots: [{ contestSeasonSlotId: ENTRY_SLOT_ID, status }],
    ...TIMESTAMPS,
  };
}

function fieldRow(id: string, participantId: string, isActive = true): SportEventParticipant {
  return {
    id,
    sportEventId: EVENT_ID,
    participantId,
    status: isActive ? SportEventParticipantStatus.ACTIVE : SportEventParticipantStatus.WITHDRAWN,
    ...TIMESTAMPS,
  };
}

const FIELD = [
  fieldRow('sep-a', 'p-a'),
  fieldRow('sep-b', 'p-b'),
  fieldRow('sep-c', 'p-c'),
  fieldRow('sep-d', 'p-d'),
];

const PARTICIPANTS = ['p-a', 'p-b', 'p-c', 'p-d'].map(
  (id) =>
    ({
      id,
      sportId: 'sport-1',
      name: `Golfer ${id}`,
      participantType: 'INDIVIDUAL',
      status: 'ACTIVE',
      externalIds: {},
      ...TIMESTAMPS,
    }),
);

function pick(
  id: string,
  participantId: string,
  sportEventParticipantId: string,
  overrides: Partial<ContestEntryPick> = {},
): ContestEntryPickWithParticipant {
  return {
    id,
    entryId: ENTRY_ID,
    sportEventId: EVENT_ID,
    sportEventParticipantId,
    isAutoPicked: false,
    pickedAt: new Date('2026-02-01T00:00:00.000Z'),
    ...TIMESTAMPS,
    ...overrides,
    participant: {
      participantId,
      participantName: `Golfer ${participantId}`,
    },
  };
}

function squadMembership(squadId: string, userId: string): SquadMembership {
  return {
    id: `${squadId}-${userId}`,
    squadId,
    leagueId: LEAGUE_ID,
    userId,
    role: 'OWNER',
    status: 'ACTIVE',
    joinedAt: TIMESTAMPS.createdAt,
    ...TIMESTAMPS,
  } as SquadMembership;
}

interface SetupOptions {
  contest?: Partial<Contest>;
  configuration?: Partial<ContestConfiguration> | null;
  entries?: ContestEntry[];
  squadMemberships?: SquadMembership[];
  /** The picks the room starts with; a pick write changes what the next read sees. */
  picks?: ContestEntryPickWithParticipant[];
  actorMembership?: LeagueMembership | null;
  tierGroups?: unknown[];
  valuations?: unknown[];
  /** The cap of the slot whose set the room reads (#2050); unpriced unless a test prices it. */
  salaryCap?: number | null;
  field?: SportEventParticipant[];
  /** The event's player rows, which a contest picking players picks from (#2030); none unless a test seats them. */
  playerField?: SportEventParticipant[];
  /** The contest's event as read; one starting long after every test's clock unless a test says otherwise. */
  sportEvent?: SportEvent;
  /** How the contest covers its Season, as its template says; none unless a test names one. */
  coverageMode?: TemplateCoverageMode;
  /** The Season's teams, by Season team id, which a whole-Season contest's draw deals (#2971). */
  seasonTeamIds?: string[];
}

/** An entry as a receipt's read gives it: with its team's name. */
const withSquadName = (row: ContestEntry): ContestEntryWithSquad => ({ ...row, squadName: `Team ${row.squadId}` });

function setup(options: SetupOptions = {}) {
  // The picks held, written by the pick writes, so a read after a write sees what it did.
  const held = [...(options.picks ?? [])];
  // The writes a pick change applied, in the order `changeEntryPick` applies them.
  const removePick = jest.fn((pickId: string) => {
    const index = held.findIndex((row) => row.id === pickId);
    if (index >= 0) held.splice(index, 1);
  });
  const addPick = jest.fn((input: { entryId: string; sportEventParticipantId: string; participantId: string; lineupSlot: number }) => {
    const row = (options.field ?? FIELD).find((candidate) => candidate.id === input.sportEventParticipantId);
    held.push({
      ...pick(`new-pick-${held.length + 1}`, row?.participantId ?? input.sportEventParticipantId, input.sportEventParticipantId, {
        entryId: input.entryId,
        lineupSlot: input.lineupSlot,
        pickedAt: new Date('2026-02-02T00:00:00.000Z'),
      }),
      sportEventId: row?.sportEventId ?? EVENT_ID,
    });
  });
  // Each entry's status per slot, as the pick writes leave it.
  const statuses = new Map((options.entries ?? [entry(ENTRY_ID, SQUAD_ID)]).flatMap((row) =>
    row.slots.map((slot) => [`${row.id}:${slot.contestSeasonSlotId}`, slot.status] as const)));
  const writeStatus = jest.fn((entryId: string, contestSeasonSlotId: string, status: ContestEntryStatus, _at: Date) => {
    statuses.set(`${entryId}:${contestSeasonSlotId}`, status);
  });
  const lockedEvent = (entryId: string, sportEventId: string, contestSeasonSlotId: string) => ({
    status: statuses.get(`${entryId}:${contestSeasonSlotId}`) ?? ContestEntryStatus.DRAFT,
    picks: held
      .filter((row) => row.entryId === entryId && row.sportEventId === sportEventId)
      .map((row) => ({
        id: row.id,
        sportEventParticipantId: row.sportEventParticipantId,
        participantId: row.participant.participantId,
        lineupSlot: row.lineupSlot ?? null,
      })),
  });
  // The follow-up jobs each write committed with it: a status write's only when the status moved.
  const writtenJobs: BackgroundJobRequest[] = [];
  const jobQueue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
  const wakes = jest.spyOn(jobQueue, 'queued');
  const settled = (entryId: string, sportEventId: string, contestSeasonSlotId: string, next: ContestEntryStatus | null, at: Date, picksChanged: boolean, jobs: readonly BackgroundJobRequest[] = []) => {
    const { status } = lockedEvent(entryId, sportEventId, contestSeasonSlotId);
    if (next === null || next === status) {
      return { picksChanged, status, submittedAt: null, statusChanged: false };
    }
    writeStatus(entryId, contestSeasonSlotId, next, at);
    writtenJobs.push(...jobs);
    return { picksChanged, status: next, submittedAt: next === ContestEntryStatus.SUBMITTED ? at : null, statusChanged: true };
  };
  // Decides and settles on the entry's held picks and status in the event, as the service does under the entry's lock.
  const changeEntryPick = mockFn<ContestEntryPickService['changeEntryPick']>(async ({ entryId, sportEventId, contestSeasonSlotId, at, decide, settle, jobs }) => {
    const write = await decide(lockedEvent(entryId, sportEventId, contestSeasonSlotId).picks);
    if (write?.removePickId) removePick(write.removePickId);
    if (write?.add) addPick({ entryId, ...write.add });
    const picksChanged = write !== null;
    return settled(entryId, sportEventId, contestSeasonSlotId, settle({ ...lockedEvent(entryId, sportEventId, contestSeasonSlotId), picksChanged }), at, picksChanged, jobs);
  });
  const settleEntryEvent = mockFn<ContestEntryPickService['settleEntryEvent']>(async ({ entryId, sportEventId, contestSeasonSlotId, at, settle, jobs }) =>
    settled(entryId, sportEventId, contestSeasonSlotId, settle(lockedEvent(entryId, sportEventId, contestSeasonSlotId)), at, false, jobs));
  const recordDraw = mockFn<ContestEntryPickService['recordDraw']>(async (input) => {
    writtenJobs.push(...(input.jobs ?? []));
    return { drawnAt: RECORDED_DRAW_AT };
  });

  // The events as the test has them now: `setEvents` moves a start or adds one.
  let events: readonly SportEvent[] = [options.sportEvent ?? eventStarting(new Date('2099-01-01T00:00:00.000Z'))];
  const picks = fakeRosterPicks({
    // Filters by entry and event as the adapter's query does; a test that stubs its own answer takes over.
    findByEntriesInEvent: mockFn<RosterPickReads['findByEntriesInEvent']>(async (entryIds, sportEventId) =>
      held.filter((row) => entryIds.includes(row.entryId) && row.sportEventId === sportEventId)),
  });
  const deps: SelectionServiceDeps = {
    now: () => new Date(),
    contestTypeDefinitions,
    seasonTeams: { findSeasonTeamIds: jest.fn().mockResolvedValue(options.seasonTeamIds ?? []) },
    contests: fakeContestRepo({
      // Its test slot locked at the event's start as the test has it now (`testSlotsLockedAtEventStart`).
      findWithSportById: jest.fn().mockImplementation(async () => testSlotsLockedAtEventStart(
        options.contest === undefined ? contest() : contest(options.contest),
        [...events],
      )),
    }),
    configurations: fakeContestConfigurationRepo({
      findForEditByContest: jest.fn().mockResolvedValue(
        options.configuration === null ? null : configuration({ ...(options.coverageMode !== undefined && { coverageMode: options.coverageMode }), ...options.configuration }),
      ),
    }),
    entries: fakeContestEntryRepo({
      findByContest: jest.fn().mockResolvedValue(options.entries ?? [entry(ENTRY_ID, SQUAD_ID)]),
      findToDeal: jest.fn().mockResolvedValue(options.entries ?? [entry(ENTRY_ID, SQUAD_ID)]),
    }),
    entriesWithSquads: { findSubmittedWithSquad: jest.fn(async () => (options.entries ?? [entry(ENTRY_ID, SQUAD_ID)]).map(withSquadName)) },
    memberships: fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(options.actorMembership ?? null),
    }),
    squads: fakeSquadRepo({ findById: jest.fn(async (id: string) => buildSquad({ id, name: `Team ${id}` })) }),
    squadMemberships: fakeSquadMembershipRepo({
      findBySquads: jest
        .fn()
        .mockResolvedValue(options.squadMemberships ?? [squadMembership(SQUAD_ID, OWNER_USER_ID)]),
    }),
    field: fakeSportEventParticipantRepo({
      findBySportEvent: jest.fn().mockResolvedValue(options.field ?? FIELD),
      findDrawRows: jest.fn().mockResolvedValue((options.field ?? FIELD).map((row) => ({ id: row.id, participantId: row.participantId, status: row.status }))),
      findPlayersBySportEvent: jest.fn().mockResolvedValue(options.playerField ?? []),
    }),
    participants: fakeParticipantRepo({
      findByIds: jest.fn().mockResolvedValue(PARTICIPANTS),
    }),
    picks,
    pickCounts: picks,
    pickWrites: stubInstance(ContestEntryPickService, { changeEntryPick, settleEntryEvent, recordDraw }),
    tiers: stubInstance(SportEventTierService, {
      // As the tier service: a contest that picks from no set (a null choice) has no tiers, values or cap (#4080).
      roomPickSet: jest.fn().mockImplementation(async (_sportEventId: string, _field: unknown, choice: unknown) => (choice === null
        ? { tiers: [], valuations: [], salaryCap: null }
        : { tiers: options.tierGroups ?? TIER_GROUPS, valuations: options.valuations ?? VALUATIONS, salaryCap: options.salaryCap ?? null })),
      previewPickSet: jest.fn().mockResolvedValue({ tiers: options.tierGroups ?? TIER_GROUPS, valuations: options.valuations ?? VALUATIONS, salaryCap: options.salaryCap ?? null }),
    }),
    // An event that starts long after every test's clock, so only contest status gates picks.
    sportEvents: {
      findRowById: jest.fn(async (id: string) => {
        const found = events.find((event) => event.id === id);
        return found ? sportEventRowOf(found) : null;
      }),
      findWithMatchFormats: jest.fn(async (id: string) => {
        const found = events.find((event) => event.id === id);
        return found ? sportEventPlayOf(found) : null;
      }),
    },
    drawSeed: () => 'seed-1',
    entryDetails: stubInstance(ContestService, {}),
    domainEvents: testDomainEvents({ queue: jobQueue }),
  };

  // The field row behind an id, from the room's own fixtures; a test that moves a row moves it here.
  const fieldRowOf = jest.fn(async (id: string): Promise<{ sportEventId: string } | null> => [...(options.field ?? FIELD), ...(options.playerField ?? [])].find((row) => row.id === id) ?? null);

  // A pick change reads one entry, the actor's seat and the event's pick sheet (#3973): each
  // answered here from the same fixtures the room reads, as the adapters would from the same rows.
  const pickChangeDeps: EntryPickChangeServiceDeps = {
    now: deps.now,
    contests: deps.contests,
    configurations: deps.configurations,
    entries: {
      findById: jest.fn(async (id: string) => (options.entries ?? [entry(ENTRY_ID, SQUAD_ID)]).find((row) => row.id === id) ?? null),
    },
    squadMemberships: {
      findBySquadAndUser: jest.fn(async (squadId: string, userId: string) =>
        (options.squadMemberships ?? [squadMembership(SQUAD_ID, OWNER_USER_ID)]).find((row) => row.squadId === squadId && row.userId === userId) ?? null),
    },
    // The event's status and start, as the room's event read has it now (tests move its start there).
    sportEvents: {
      findRowById: jest.fn(async (id: string) => {
        const found = events.find((event) => event.id === id);
        return found ? sportEventRowOf(found) : null;
      }),
    },
    // Which event a row is in, as the room's field row read has it (a test that moves a row moves it here too).
    field: { findSportEventIdOf: jest.fn(async (id: string) => (await fieldRowOf(id))?.sportEventId ?? null) },
    tiers: spiedPickSheet(pickSheetOf(options)),
    picks: deps.picks,
    pickWrites: deps.pickWrites,
    domainEvents: deps.domainEvents,
  };

  return {
    service: calledVia(new SelectionService(deps), viaMemberRequest, { runDraw: viaCommissioner('user-commissioner') }),
    pickChanges: calledVia(new EntryPickChangeService(pickChangeDeps), viaMemberRequest),
    deps,
    setEvents: (next: readonly SportEvent[]) => { events = next; },
    pickChangeDeps,
    addPick,
    removePick,
    changeEntryPick,
    writeStatus,
    fieldRowOf,
    statuses,
    recordDraw,
    writtenJobs,
    wakes,
  };
}

/**
 * The pick sheet the room's fixtures describe (#3973): each row of the set's kind (the player rows
 * for a PLAYER set) with its valuation's tier number and price, the fixture's tier groups and its cap.
 */
function pickSheetOf(options: SetupOptions): FakePickSheet {
  const valuations = (options.valuations ?? VALUATIONS).filter(isValuationFixture);
  return fakePickSheet({
    rows: (setKind) => (setKind === TierSetKind.PLAYER ? options.playerField ?? [] : options.field ?? FIELD).map((row) => {
      const valuation = valuations.find((candidate) => candidate.sportEventParticipantId === row.id);
      return {
        sportEventParticipantId: row.id,
        participantId: row.participantId,
        status: row.status,
        tierNumber: valuation?.tierNumber ?? null,
        price: valuation?.price ?? null,
      };
    }),
    tiers: (options.tierGroups ?? TIER_GROUPS).filter(isTierFixture),
    salaryCap: options.salaryCap ?? null,
  });
}

/** The fake pick sheet with each read a spy, so a test can say which it called and with what. */
function spiedPickSheet(sheet: FakePickSheet) {
  return {
    getPickSheet: jest.fn(sheet.getPickSheet),
    getPickSheetRows: jest.fn(sheet.getPickSheetRows),
    getCheapestOpenRows: jest.fn(sheet.getCheapestOpenRows),
  };
}

/** A tier group fixture as the pick sheet reads it: its key, number and listed rows. */
function isTierFixture(value: unknown): value is PickSheetFixtureTier {
  return typeof value === 'object' && value !== null && 'tierKey' in value && 'tierNumber' in value && 'participants' in value;
}

/** A valuation fixture as the pick sheet reads it: its row, tier number and price. */
function isValuationFixture(value: unknown): value is { sportEventParticipantId: string; tierNumber: number | null; price: number | null } {
  return typeof value === 'object' && value !== null && 'sportEventParticipantId' in value && 'tierNumber' in value && 'price' in value;
}

/** The contest's one golf event, scheduled to start at `startDate`. */
function eventStarting(startDate: Date): SportEvent {
  return { id: EVENT_ID, sport: 'GOLF', status: 'SCHEDULED', startDate, slotDefinitions: sportEventSlots(Sport.GOLF) } as SportEvent;
}

/** One pick change (#1259): sep-a on the owner's entry, unless told otherwise. */
function pickChange(overrides: { entryId?: string; sportEventParticipantId?: string; actorUserId?: string } = {}) {
  return {
    contestId: CONTEST_ID,
    entryId: overrides.entryId ?? ENTRY_ID,
    sportEventParticipantId: overrides.sportEventParticipantId ?? 'sep-a',
    actorUserId: 'actorUserId' in overrides ? overrides.actorUserId : OWNER_USER_ID,
  };
}

describe('#324 SelectionService.getSelectionState', () => {
  it('answers 404 CONTEST_NOT_FOUND for a contest that does not exist', async () => {
    const { service, deps } = setup();
    (deps.contests.findWithDrawById as jest.Mock).mockResolvedValue(null);

    await expect(service.getSelectionState({ contestId: CONTEST_ID })).rejects.toMatchObject({
      code: 'CONTEST_NOT_FOUND',
      message: `Contest ${CONTEST_ID} was not found`,
    });
  });

  it('builds a tiered room: roster size is the event\'s tiers × the contest\'s picksPerTier, groups per tier, the actor\'s own entry selected', async () => {
    const { service } = setup();

    const view = await service.getSelectionState({
      contestId: CONTEST_ID,
      actorUserId: OWNER_USER_ID,
    });

    expect(view.rosterSize).toBe(4);
    expect(view.myEntryId).toBe(ENTRY_ID);
    expect(view.selectedEntryId).toBe(ENTRY_ID);
    expect(view.isComplete).toBe(false);
    expect(view.status).toBe('LIVE');
    expect(view.selectionGroups.map((group) => group.groupId)).toEqual(['tier-1', 'tier-2']);
    expect(view.selectionGroups.map((group) => group.picksFromGroup)).toEqual([2, 2]);
  });

  it('shows an anonymous reader the room with no entry of their own', async () => {
    const { service } = setup();

    const view = await service.getSelectionState({ contestId: CONTEST_ID });

    expect(view.myEntryId).toBeNull();
    expect(view.selectedEntryId).toBeNull();
  });

  // Once picks are revealed (ACTIVE onwards). While the contest is OPEN another team's entry
  // is not honoured: selection-use-cases.test.ts covers that half.
  it('honours an explicitly selected entry once picks are revealed, and falls back to the actor\'s own for an unknown one', async () => {
    const entries = [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-2', 'Challenger')];
    const squadMemberships = [
      squadMembership(SQUAD_ID, OWNER_USER_ID),
      squadMembership('squad-2', 'user-challenger'),
    ];

    // Live, and its event has teed off: the event's picks are revealed (#713).
    const revealed = { status: ContestStatus.ACTIVE };
    const liveRoom = () => {
      const room = setup({ contest: revealed, entries, squadMemberships });
      room.setEvents([eventStarting(new Date('2000-01-01T00:00:00.000Z'))]);
      return room.service;
    };
    const selected = await liveRoom().getSelectionState({
      contestId: CONTEST_ID,
      selectedEntryId: OTHER_ENTRY_ID,
      actorUserId: OWNER_USER_ID,
    });
    expect(selected.selectedEntryId).toBe(OTHER_ENTRY_ID);
    expect(selected.selectedEntryName).toBe('Challenger');
    expect(selected.myEntryId).toBe(ENTRY_ID);

    const unknown = await liveRoom().getSelectionState({
      contestId: CONTEST_ID,
      selectedEntryId: 'entry-nope',
      actorUserId: OWNER_USER_ID,
    });
    expect(unknown.selectedEntryId).toBe(ENTRY_ID);
    // No entry of the contest is one the viewer may see, so the API says so (#3133).
    expect(unknown.askedEntryHidden).toBe(true);
  });

  it('reads only the viewer\'s own entry\'s picks while picks are hidden, and every submitted entry\'s pick count without its picks', async () => {
    const entries = [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-2', 'Challenger', 'SUBMITTED'), entry('entry-draft', 'squad-2', 'Challenger draft')];
    const { service, deps } = setup({
      entries,
      squadMemberships: [squadMembership(SQUAD_ID, OWNER_USER_ID), squadMembership('squad-2', 'user-challenger')],
      picks: [
        pick('pick-a', 'p-a', 'sep-a'),
        pick('pick-b', 'p-b', 'sep-b', { entryId: OTHER_ENTRY_ID }),
        pick('pick-c', 'p-c', 'sep-c', { entryId: OTHER_ENTRY_ID }),
      ],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(deps.picks.findByEntriesInEvent).toHaveBeenCalledTimes(1);
    expect(deps.picks.findByEntriesInEvent).toHaveBeenCalledWith([ENTRY_ID], EVENT_ID, RosterPickPool.EVENT_FIELD);
    expect(deps.pickCounts.countByEntriesInEvent).toHaveBeenCalledWith([ENTRY_ID, OTHER_ENTRY_ID], EVENT_ID, RosterPickPool.EVENT_FIELD);
    expect(view.entries.map((row) => [row.id, row.pickCount])).toEqual([[ENTRY_ID, 1], [OTHER_ENTRY_ID, 2]]);
    expect(view.picks.map((row) => row.sportEventParticipantId)).toEqual(['sep-a']);
  });

  it('reads every entry\'s picks once picks are revealed, counting them from that one read', async () => {
    const entries = [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-2', 'Challenger')];
    const room = setup({
      contest: { status: ContestStatus.ACTIVE },
      entries,
      squadMemberships: [squadMembership(SQUAD_ID, OWNER_USER_ID), squadMembership('squad-2', 'user-challenger')],
      picks: [pick('pick-a', 'p-a', 'sep-a'), pick('pick-b', 'p-b', 'sep-b', { entryId: OTHER_ENTRY_ID })],
    });
    room.setEvents([eventStarting(new Date('2000-01-01T00:00:00.000Z'))]);

    const view = await room.service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(room.deps.picks.findByEntriesInEvent).toHaveBeenCalledWith([ENTRY_ID, OTHER_ENTRY_ID], EVENT_ID, RosterPickPool.EVENT_FIELD);
    expect(room.deps.pickCounts.countByEntriesInEvent).not.toHaveBeenCalled();
    expect(view.entries.map((row) => row.pickCount)).toEqual([1, 1]);
    expect(view.picks.map((row) => row.sportEventParticipantId).sort()).toEqual(['sep-a', 'sep-b']);
  });

  it('marks the room complete once every entry holds a full roster', async () => {
    const { service } = setup({
      picks: [
        pick('pick-a', 'p-a', 'sep-a'),
        pick('pick-b', 'p-b', 'sep-b'),
        pick('pick-c', 'p-c', 'sep-c'),
        pick('pick-d', 'p-d', 'sep-d'),
      ],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.isComplete).toBe(true);
    expect(view.status).toBe('COMPLETE');
  });

  it('shows a COMPLETED contest\'s room as COMPLETE even while the roster is short', async () => {
    const { service } = setup({ contest: { status: ContestStatus.COMPLETED } });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.isComplete).toBe(false);
    expect(view.status).toBe('COMPLETE');
  });

  it('keeps a participant another entry has taken available to every entry', async () => {
    const taken = [pick('pick-a', 'p-a', 'sep-a', { entryId: OTHER_ENTRY_ID })];

    const view = await setup({ picks: taken }).service.getSelectionState({ contestId: CONTEST_ID });

    expect(view.selectionGroups.flatMap((group) => group.participants).find((row) => row.sportEventParticipantId === 'sep-a')?.isAvailable).toBe(true);
  });

  it('marks an inactive field row unavailable while keeping it in its group', async () => {
    const { service } = setup({
      field: [fieldRow('sep-a', 'p-a', false), fieldRow('sep-b', 'p-b'), fieldRow('sep-c', 'p-c'), fieldRow('sep-d', 'p-d')],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID });

    expect(view.selectionGroups[0].participants.find((row) => row.sportEventParticipantId === 'sep-a')?.isAvailable).toBe(false);
  });

  it('answers why each row cannot be picked, and nothing for one that can or that the entry holds, withdrawn or not', async () => {
    const { service } = setup({
      field: [fieldRow('sep-a', 'p-a', false), fieldRow('sep-b', 'p-b', false), fieldRow('sep-c', 'p-c'), fieldRow('sep-d', 'p-d')],
      picks: [pick('pick-b', 'p-b', 'sep-b')],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(Object.fromEntries(view.selectionGroups.flatMap((group) => group.participants).map((row) => [row.sportEventParticipantId, row.pickRefusal])))
      .toEqual({ 'sep-a': 'WITHDRAWN', 'sep-b': null, 'sep-c': null, 'sep-d': null });
  });

  it('places each pick in the room\'s history in its tier\'s round', async () => {
    const { service } = setup({
      picks: [
        pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1, pickSequence: 1 }),
        pick('pick-d', 'p-d', 'sep-d', { lineupSlot: 3, pickSequence: 2 }),
      ],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.picks).toEqual([
      expect.objectContaining({ pickNumber: 1, round: 1, pickInRound: 1, tierId: 'tier-1', tierName: 'Tier 1' }),
      expect.objectContaining({ pickNumber: 2, round: 2, pickInRound: 3, tierId: 'tier-2', tierName: 'Tier 2' }),
    ]);
    expect(view.picks[0].entryName).toBe(`Entry ${ENTRY_ID}`);
  });

  // Salary is a budget-only value (#3450): the event's slot prices its field for budget contests,
  // and a tiered or drawn room on the same event must not pass those prices on.
  it('sends no salary in a tiered room, on its field rows or its pick history, though the event is priced', async () => {
    const { service } = setup({ salaryCap: 500, picks: [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1, pickSequence: 1 })] });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.selectionGroups.flatMap((group) => group.participants).map((row) => row.price)).toEqual([undefined, undefined, undefined, undefined]);
    expect(view.picks.map((row) => row.price)).toEqual([undefined]);
  });

  it('reads which teams hold a bracket seat only for a draw that deals them, never for a room whose members pick', async () => {
    const { service, deps } = setup();

    await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(deps.field.findSeatedTeams).not.toHaveBeenCalled();
  });

  it('sends each golfer\'s salary in a budget room, on its field rows and its pick history', async () => {
    const { service } = setup({
      contest: { contestType: ContestType.BUDGET_PICK },
      configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 } },
      salaryCap: 500,
      picks: [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1, pickSequence: 1 })],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.selectionGroups.flatMap((group) => group.participants).map((row) => [row.sportEventParticipantId, row.price]))
      .toEqual(expect.arrayContaining([['sep-a', 100], ['sep-b', 90], ['sep-c', 80], ['sep-d', 40]]));
    expect(view.picks.map((row) => row.price)).toEqual([100]);
  });

  it('builds a budget-pick room from the configuration\'s roster size', async () => {
    const { service } = setup({
      contest: { contestType: ContestType.BUDGET_PICK },
      configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 } },
      salaryCap: 500,
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.rosterSize).toBe(2);
  });
});

describe('#324 EntryPickChangeService.selectPick and unselectPick — the guards, in order', () => {
  it('answers 404 CONTEST_NOT_FOUND before anything else', async () => {
    const { pickChanges, deps, addPick } = setup();
    (deps.contests.findWithDrawById as jest.Mock).mockResolvedValue(null);

    await expect(pickChanges.selectPick(pickChange())).rejects.toMatchObject({
      code: 'CONTEST_NOT_FOUND',
    });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('answers 404 CONTEST_ENTRY_NOT_FOUND for an entry outside the contest', async () => {
    const { pickChanges, addPick } = setup();

    await expect(pickChanges.selectPick(pickChange({ entryId: 'entry-nope' }))).rejects.toMatchObject({
      code: 'CONTEST_ENTRY_NOT_FOUND',
      message: `Entry entry-nope was not found for contest ${CONTEST_ID}`,
    });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('answers 401 AUTH_SESSION_REQUIRED for an anonymous caller — after the entry check', async () => {
    const { pickChanges, addPick } = setup();

    await expect(pickChanges.selectPick(pickChange({ actorUserId: undefined }))).rejects.toMatchObject({
      code: 'AUTH_SESSION_REQUIRED',
    });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('answers 403 ENTRY_ACCESS_DENIED for someone else\'s entry', async () => {
    const { pickChanges, addPick } = setup();

    await expect(
      pickChanges.selectPick(pickChange({ actorUserId: 'user-interloper' })),
    ).rejects.toMatchObject({
      code: 'ENTRY_ACCESS_DENIED',
      message: 'You can only submit picks for your own contest entry',
    });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('fails as a fault (a 500), adding no pick, when the contest has no usable roster size', async () => {
    const { pickChanges, addPick } = setup({ tierGroups: [] });

    await expect(pickChanges.selectPick(pickChange())).rejects.toThrow(
      `Contest ${CONTEST_ID} does not have a usable roster size, pick count or rules for its type`,
    );
    expect(addPick).not.toHaveBeenCalled();
  });

  it('answers 422 PARTICIPANT_NOT_IN_EVENT for an unknown field row, and for one from another event', async () => {
    const { pickChanges } = setup();
    await expect(
      pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-nope' })),
    ).rejects.toMatchObject({ code: 'PARTICIPANT_NOT_IN_EVENT', });

    const elsewhere = setup();
    elsewhere.fieldRowOf.mockResolvedValue({
      ...fieldRow('sep-a', 'p-a'),
      sportEventId: 'event-elsewhere',
    });
    await expect(elsewhere.pickChanges.selectPick(pickChange())).rejects.toMatchObject({
      code: 'PARTICIPANT_NOT_IN_EVENT',
    });
  });

  it('answers 422 PARTICIPANT_NOT_SELECTABLE for a field row the room\'s selection list does not carry', async () => {
    // The row resolves as part of the event, but the room's field read does not return it —
    // so it is in the event and still not selectable here.
    const { pickChanges, fieldRowOf, addPick } = setup({ field: [fieldRow('sep-b', 'p-b')] });
    fieldRowOf.mockResolvedValue(fieldRow('sep-a', 'p-a'));

    await expect(pickChanges.selectPick(pickChange())).rejects.toMatchObject({
      code: 'PARTICIPANT_NOT_SELECTABLE',
      message: `SportEventParticipant sep-a is not selectable for contest ${CONTEST_ID}`,
    });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('answers 409 PARTICIPANT_UNAVAILABLE with the field row\'s own reason', async () => {
    const { pickChanges, addPick } = setup({
      field: [fieldRow('sep-a', 'p-a', false), fieldRow('sep-b', 'p-b')],
    });

    await expect(pickChanges.selectPick(pickChange())).rejects.toMatchObject({
      code: 'PARTICIPANT_UNAVAILABLE',
      message: 'SportEventParticipant sep-a is unavailable with status WITHDRAWN',
    });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('answers 409 TIER_MISSING for a selectable participant with no tier assignment', async () => {
    // A price-only valuation: the row is selectable and priced, but belongs to no tier.
    const { pickChanges, addPick } = setup({
      valuations: [
        { ...VALUATIONS[0], tierId: null, tierKey: null, tierLabel: null, tierNumber: null, tierOrderIndex: null },
        ...VALUATIONS.slice(1),
      ],
    });

    await expect(pickChanges.selectPick(pickChange())).rejects.toMatchObject({
      code: 'TIER_MISSING',
      message: 'SportEventParticipant sep-a is missing a tier assignment',
    });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('fails as a fault (a 500), adding no pick, when the participant\'s tier number is not in the room\'s tier set', async () => {
    // The room has Tier 2 only, while sep-a's valuation still says Tier 1.
    const { pickChanges, addPick } = setup({ tierGroups: [TIER_GROUPS[1]] });

    await expect(pickChanges.selectPick(pickChange())).rejects.toThrow(`Tier 1 is not in contest ${CONTEST_ID}'s tier set`);
    expect(addPick).not.toHaveBeenCalled();
  });

  it('unselects a golfer a budget-pick entry already holds, deleting the pick and inserting nothing', async () => {
    const { pickChanges, addPick, removePick } = setup({
      contest: { contestType: ContestType.BUDGET_PICK },
      configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 3, countedScores: 3 } },
      salaryCap: 500,
      picks: [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1 })],
    });

    const result = await pickChanges.unselectPick(pickChange());

    expect(removePick).toHaveBeenCalledWith('pick-a');
    expect(addPick).not.toHaveBeenCalled();
    expect(result.picks).toEqual([]);
    expect(result.lineupSummary).toMatchObject({ spent: 0, openSlots: 3 });
  });

  it('runs the same guards on an unselect: 403 ENTRY_ACCESS_DENIED for someone else\'s entry, removing nothing', async () => {
    const { pickChanges, removePick } = setup({ picks: [pick('pick-a', 'p-a', 'sep-a')] });

    await expect(pickChanges.unselectPick(pickChange({ actorUserId: 'user-interloper' }))).rejects.toMatchObject({
      code: 'ENTRY_ACCESS_DENIED',
    });
    expect(removePick).not.toHaveBeenCalled();
  });

  it('refuses 409 CONTEST_ENTRY_LOCKED for an unselect once the event has started, removing nothing', async () => {
    const { pickChanges, removePick, setEvents } = setup({ picks: [pick('pick-a', 'p-a', 'sep-a')] });
    setEvents([eventStarting(new Date('2020-01-01T00:00:00.000Z'))]);

    await expect(pickChanges.unselectPick(pickChange())).rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED', });
    expect(removePick).not.toHaveBeenCalled();
  });

  it('answers 409 ENTRY_COMPLETE when a full budget-pick entry submits again', async () => {
    const { pickChanges, addPick } = setup({
      contest: { contestType: ContestType.BUDGET_PICK },
      configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 } },
      salaryCap: 500,
      picks: [pick('pick-b', 'p-b', 'sep-b'), pick('pick-c', 'p-c', 'sep-c')],
    });

    await expect(pickChanges.selectPick(pickChange())).rejects.toMatchObject({
      code: 'ENTRY_COMPLETE',
      message: `Entry ${ENTRY_ID} has already submitted all 2 picks`,
    });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('answers 409 ENTRY_COMPLETE when a full tiered entry has no pick in the target tier to displace', async () => {
    const { pickChanges, addPick, removePick } = setup({
      picks: [
        pick('pick-a', 'p-a', 'sep-a'),
        pick('pick-b', 'p-b', 'sep-b'),
        pick('pick-c', 'p-c', 'sep-c'),
        // A golfer outside every tier still fills a roster spot.
        pick('pick-x', 'p-x', 'sep-x'),
      ],
    });

    // Tier 2 has two picks to give and the entry holds none from it, but the entry is full.
    await expect(pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-d' }))).rejects.toMatchObject({
      code: 'ENTRY_COMPLETE',
      message: `Entry ${ENTRY_ID} has already submitted all 4 picks`,
    });
    expect(addPick).not.toHaveBeenCalled();
    expect(removePick).not.toHaveBeenCalled();
  });
});

describe('#324 EntryPickChangeService.selectPick — placing, replacing, and nothing to do', () => {
  it('places a selection by adding one pick at the lineup slot the engine chose, removing none', async () => {
    const { pickChanges, addPick, removePick } = setup();

    const result = await pickChanges.selectPick(pickChange());

    expect(result.picks.map((row) => row.sportEventParticipantId)).toEqual(['sep-a']);
    expect(removePick).not.toHaveBeenCalled();
    expect(addPick).toHaveBeenCalledWith({ entryId: ENTRY_ID, sportEventParticipantId: 'sep-a', participantId: 'p-a', lineupSlot: 1 });
  });

  // The rule the deleted engines had backwards. Given a full tier the engine REJECTED the
  // pick; the live route REPLACES it. The root cause: a `{ valid, reason }` return
  // cannot say "replace", which is why this behaviour could never live behind that interface.
  it('replaces the tier\'s last pick when the tier is already full, rather than rejecting', async () => {
    const { pickChanges, addPick, removePick } = setup({
      picks: [pick('pick-a', 'p-a', 'sep-a'), pick('pick-b', 'p-b', 'sep-b')],
    });

    const result = await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-c' }));

    expect(result.picks.map((row) => row.sportEventParticipantId)).toEqual(['sep-a', 'sep-c']);
    expect(removePick).toHaveBeenCalledWith('pick-b');
    expect(addPick).toHaveBeenCalledWith(
      expect.objectContaining({ sportEventParticipantId: 'sep-c', lineupSlot: 2 }),
    );
  });

  // #1259: selecting is selecting. A second select of a held golfer used to unselect them, so a
  // repeated request (a double tap, a retry) undid the pick; now it changes nothing.
  it('changes nothing when the entry already holds the golfer selected, deleting and inserting nothing', async () => {
    const { pickChanges, addPick, removePick } = setup({
      picks: [pick('pick-a', 'p-a', 'sep-a')],
    });

    const result = await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    expect(removePick).not.toHaveBeenCalled();
    expect(addPick).not.toHaveBeenCalled();
    expect(result.picks.map((row) => row.sportEventParticipantId)).toEqual(['sep-a']);
  });

  it('unselects a tiered pick the entry holds, deleting it and inserting nothing', async () => {
    const { pickChanges, addPick, removePick } = setup({
      picks: [pick('pick-a', 'p-a', 'sep-a'), pick('pick-d', 'p-d', 'sep-d')],
    });

    const result = await pickChanges.unselectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    expect(removePick).toHaveBeenCalledWith('pick-a');
    expect(addPick).not.toHaveBeenCalled();
    expect(result.picks.map((row) => row.sportEventParticipantId)).toEqual(['sep-d']);
  });

  it('changes nothing when unselecting a golfer the entry does not hold', async () => {
    const { pickChanges, addPick, removePick } = setup({ picks: [pick('pick-d', 'p-d', 'sep-d')] });

    const result = await pickChanges.unselectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    expect(removePick).not.toHaveBeenCalled();
    expect(addPick).not.toHaveBeenCalled();
    expect(result.picks.map((row) => row.sportEventParticipantId)).toEqual(['sep-d']);
  });

  it('removes a golfer who withdrew after being picked, though a new pick of them is refused', async () => {
    const { pickChanges, removePick } = setup({
      field: [fieldRow('sep-a', 'p-a', false), fieldRow('sep-b', 'p-b'), fieldRow('sep-c', 'p-c'), fieldRow('sep-d', 'p-d')],
      picks: [pick('pick-a', 'p-a', 'sep-a')],
    });

    const result = await pickChanges.unselectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    expect(removePick).toHaveBeenCalledWith('pick-a');
    expect(result.picks).toEqual([]);
    await expect(pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-a' })))
      .rejects.toMatchObject({ code: 'PARTICIPANT_UNAVAILABLE', });
  });

  it('answers with only the changed entry\'s picks, its status and summary, never the room or another entry\'s picks', async () => {
    const { pickChanges } = setup({
      entries: [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, SQUAD_ID)],
      picks: [pick('pick-other', 'p-b', 'sep-b', { entryId: OTHER_ENTRY_ID })],
    });

    const result = await pickChanges.selectPick(pickChange());

    expect(Object.keys(result).sort()).toEqual(['contestId', 'entryId', 'entryStatus', 'lineupSummary', 'picks', 'returnedToDraft', 'sportEventId', 'submitRefusal']);
    expect(result).toMatchObject({ contestId: CONTEST_ID, entryId: ENTRY_ID, sportEventId: EVENT_ID, entryStatus: 'DRAFT', lineupSummary: null });
    expect(result.picks.map((row) => [row.entryId, row.sportEventParticipantId])).toEqual([[ENTRY_ID, 'sep-a']]);
  });

  it('decides on the entry\'s picks under its lock, reads them back once for the answer, and never reads the league membership a room read needs', async () => {
    const { pickChanges, deps, changeEntryPick } = setup({ entries: [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, SQUAD_ID)] });

    await pickChanges.selectPick(pickChange());

    const reads = jest.mocked(deps.picks.findByEntriesInEvent).mock.calls;
    expect(reads.map(([entryIds]) => entryIds)).toEqual([[ENTRY_ID]]);
    expect(changeEntryPick).toHaveBeenCalledTimes(1);
    expect(changeEntryPick).toHaveBeenCalledWith(expect.objectContaining({ entryId: ENTRY_ID, sportEventId: EVENT_ID, contestSeasonSlotId: ENTRY_SLOT_ID }));
    expect(deps.memberships.findByLeagueAndUser).not.toHaveBeenCalled();
  });

  it('counts the rounds the earlier tiers take when placing into a later tier', async () => {
    const { pickChanges, addPick } = setup({
      picks: [pick('pick-a', 'p-a', 'sep-a'), pick('pick-b', 'p-b', 'sep-b')],
    });

    await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-d' }));

    expect(addPick).toHaveBeenCalledWith(expect.objectContaining({ lineupSlot: 3 }));
  });

  it('refuses a canonical participant id, which names no field row, with 422 PARTICIPANT_NOT_IN_EVENT', async () => {
    const { pickChanges, addPick } = setup();

    await expect(pickChanges.selectPick(pickChange({ sportEventParticipantId: 'p-a' })))
      .rejects.toMatchObject({ code: 'PARTICIPANT_NOT_IN_EVENT', });
    expect(addPick).not.toHaveBeenCalled();
  });
});

describe('SelectionService — rooms with missing or partial data', () => {
  it('places a budget pick in the next free place when the entry still has room', async () => {
    const { pickChanges, addPick } = setup({
      contest: { contestType: ContestType.BUDGET_PICK },
      configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 3, countedScores: 3 } },
      salaryCap: 500,
      picks: [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1 })],
    });

    const result = await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-d' }));

    expect(result.picks.map((row) => row.sportEventParticipantId)).toEqual(['sep-a', 'sep-d']);
    expect(addPick).toHaveBeenCalledWith(expect.objectContaining({ sportEventParticipantId: 'sep-d', lineupSlot: 2 }));
  });

  it('answers 404 for a DRAFT contest\'s room to an anonymous reader and to a commissioner whose membership is inactive', async () => {
    const draft = { status: ContestStatus.DRAFT };
    await expect(setup({ contest: draft }).service.getSelectionState({ contestId: CONTEST_ID }))
      .rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND', });

    const inactiveCommissioner = buildMembership({
      id: 'lm-1', leagueId: LEAGUE_ID, userId: OWNER_USER_ID, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.INACTIVE,
    });
    await expect(setup({ contest: draft, actorMembership: inactiveCommissioner }).service.getSelectionState({
      contestId: CONTEST_ID,
      actorUserId: OWNER_USER_ID,
    })).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND', });
  });

  it('fails every pick as a fault (a 500) when the tiered configuration carries no picksPerTier, rather than guessing a roster', async () => {
    const { service, pickChanges, addPick } = setup({ configuration: { rules: undefined } });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });
    expect(view.rosterSize).toBe(0);

    await expect(pickChanges.selectPick(pickChange())).rejects.toThrow(/does not have a usable roster size/);
    expect(addPick).not.toHaveBeenCalled();
  });

  it('answers 404 CONTEST_EVENT_NOT_IN_CONTEST for a room asked for an event the contest does not cover', async () => {
    const { service } = setup();

    await expect(service.getSelectionState({ contestId: CONTEST_ID, sportEventId: 'event-elsewhere', actorUserId: OWNER_USER_ID }))
      .rejects.toMatchObject({ code: 'CONTEST_EVENT_NOT_IN_CONTEST', });
  });

  it('refuses a pick of a golfer from an event the contest does not cover with 422 PARTICIPANT_NOT_IN_EVENT, placing nothing', async () => {
    const elsewhere = { ...fieldRow('sep-z', 'p-z'), sportEventId: 'event-elsewhere' };
    const { pickChanges, addPick } = setup({ field: [...FIELD, elsewhere] });

    await expect(pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-z' }))).rejects.toMatchObject({ code: 'PARTICIPANT_NOT_IN_EVENT', });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('lists an entry whose team has no active member with an empty owner rather than dropping it', async () => {
    const { service } = setup({
      entries: [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-orphan', 'Orphan', 'SUBMITTED')],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.entries.map((row) => [row.id, row.userId])).toEqual([[ENTRY_ID, OWNER_USER_ID], [OTHER_ENTRY_ID, '']]);
  });

  it('leaves a tier\'s golfer who is not on the field out of that tier\'s selection group', async () => {
    const { service } = setup({ field: FIELD.filter((row) => row.id !== 'sep-c') });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.selectionGroups[0].participants.map((participant) => participant.participantId)).toEqual(['p-a', 'p-b']);
  });

  it('places a pick of a golfer outside every tier in the history by its position in the entry, using its stored round when it has one', async () => {
    const { service } = setup({
      contest: { status: ContestStatus.ACTIVE },
      picks: [
        pick('pick-x', 'p-untiered', 'sep-x', { lineupSlot: undefined, pickSequence: undefined }),
        pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1 }),
      ],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.picks.map((row) => [row.sportEventParticipantId, row.pickNumber, row.round, row.pickInRound, row.tierId]))
      .toEqual([
        ['sep-x', 1, 1, 1, undefined],
        ['sep-a', 2, 1, 1, 'tier-1'],
      ]);
  });

  it('numbers a budget-pick history by each entry\'s own pick order, not by tier', async () => {
    const { service } = setup({
      contest: { contestType: ContestType.BUDGET_PICK, status: ContestStatus.ACTIVE },
      configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 3, countedScores: 3 } },
      salaryCap: 500,
      picks: [pick('pick-d', 'p-d', 'sep-d'), pick('pick-a', 'p-a', 'sep-a')],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.picks.map((row) => row.round)).toEqual([1, 2]);
  });
});

// #481 — an entry is a draft until its owner submits a complete lineup, and only submitted
// entries count. These suites take one pick per tier, so a complete lineup is one from each.
describe('SelectionService.submitEntry — an entry counts only once its owner submits a complete lineup', () => {
  const COMPLETE = [pick('pick-a', 'p-a', 'sep-a'), pick('pick-d', 'p-d', 'sep-d')];
  const ONE_PER_TIER = { rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 } };

  function submitEntryInput(overrides: { entryId?: string; actorUserId?: string } = {}) {
    return {
      contestId: CONTEST_ID,
      entryId: overrides.entryId ?? ENTRY_ID,
      contestSeasonSlotId: ENTRY_SLOT_ID,
      actorUserId: 'actorUserId' in overrides ? overrides.actorUserId : OWNER_USER_ID,
    };
  }

  it('submits a draft entry whose lineup fills every tier, and answers with the entry SUBMITTED', async () => {
    const { service, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });

    const view = await service.submitEntry(submitEntryInput());

    expect(writeStatus).toHaveBeenCalledWith(ENTRY_ID, ENTRY_SLOT_ID, 'SUBMITTED', expect.any(Date));
    expect(view.selectedEntryId).toBe(ENTRY_ID);
    expect(view.entries.find((row) => row.id === ENTRY_ID)?.status).toBe('SUBMITTED');
  });

  it('judges the lineup the entry lock reads, refusing a submit whose lineup an unselect left short after the room loaded it (#1300)', async () => {
    const { service, deps, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: [COMPLETE[1]] });
    // The room's read still shows the full lineup; under the lock only one pick is left.
    (deps.picks.findByEntriesInEvent as jest.Mock).mockResolvedValue(COMPLETE);

    await expect(service.submitEntry(submitEntryInput()))
      .rejects.toMatchObject({ code: 'ENTRY_LINEUP_INCOMPLETE' });
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it('sends the Entry submitted confirmation once, when a draft is submitted, and not on a repeat submit', async () => {
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    const first = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    first.deps.entryReceipts = { sendEntrySubmittedEmails };

    await first.service.submitEntry(submitEntryInput());
    expect(sendEntrySubmittedEmails).toHaveBeenCalledWith(expect.objectContaining({ entries: [expect.objectContaining({ id: ENTRY_ID })] }));

    const repeat = setup({ configuration: ONE_PER_TIER, picks: COMPLETE, entries: [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED')] });
    repeat.deps.entryReceipts = { sendEntrySubmittedEmails };
    await repeat.service.submitEntry(submitEntryInput());
    expect(sendEntrySubmittedEmails).toHaveBeenCalledTimes(1);
  });

  it('hands the confirmation the contest, event, rules, valuations and owners the submit already read, so the email reads none of them again', async () => {
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    const { service, deps } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    deps.entryReceipts = { sendEntrySubmittedEmails };

    await service.submitEntry(submitEntryInput());

    const [receipt] = expectDefined(sendEntrySubmittedEmails.mock.calls[0]);
    expect(receipt.contest.id).toBe(CONTEST_ID);
    expect(receipt.sportEventId).toBe(EVENT_ID);
    expect(receipt.configuration?.rules).toEqual(ONE_PER_TIER.rules);
    expect(receipt.valuations).toEqual(VALUATIONS);
    expect(receipt.squadMemberships).toEqual([squadMembership(SQUAD_ID, OWNER_USER_ID)]);
    expect(receipt.entries.map((row) => [row.id, row.squadName])).toEqual([[ENTRY_ID, `Team ${SQUAD_ID}`]]);
    // The room names no team, so the receipt reads the one team it names.
    expect(deps.entries.findByContest).toHaveBeenCalledTimes(1);
    expect(jest.mocked(deps.squads.findById).mock.calls).toEqual([[SQUAD_ID]]);
    expect(receipt.contestSeasonSlotId).toBe(ENTRY_SLOT_ID);
  });

  it('names the entry in the confirmation and the room by the name the submit carries', async () => {
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    const { service, deps } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    deps.entryReceipts = { sendEntrySubmittedEmails };
    deps.entryDetails = stubInstance(ContestService, { changeEntryDetails: async () => ({ ...entry(ENTRY_ID, SQUAD_ID), name: 'Sunday Charge' }) });

    const view = await service.submitEntry({ ...submitEntryInput(), entryName: 'Sunday Charge' });

    const [receipt] = expectDefined(sendEntrySubmittedEmails.mock.calls[0]);
    expect(receipt.entries.map((row) => row.name)).toEqual(['Sunday Charge']);
    expect(view.entries.find((row) => row.id === ENTRY_ID)).toMatchObject({ name: 'Sunday Charge', status: 'SUBMITTED' });
  });

  it.each([
    [new CodedError('CONTEST_ENTRY_NAME_DUPLICATE', 'You already have another entry with that name in this contest', { field: 'entryName' }), 409, { field: 'entryName' }],
    [new CodedError('CONTEST_TIEBREAKER_NOT_TAKEN', 'No tiebreaker', { field: 'tiebreakerValue' }), 409, { field: 'tiebreakerValue' }],
    [new CodedError('CONTEST_TIEBREAKER_OUT_OF_RANGE', 'Out of range', { field: 'tiebreakerValue' }), 422, { field: 'tiebreakerValue' }],
    [new CodedError('CONTEST_ENTRY_LOCKED', 'Locked'), 409, undefined],
  ])('refuses the submit with the entry owner\'s own code, words and field (%s), and sends no confirmation, when what it carries is refused', async (refused, statusCode, details) => {
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    const { service, deps } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    deps.entryReceipts = { sendEntrySubmittedEmails };
    deps.entryDetails = stubInstance(ContestService, { changeEntryDetails: () => Promise.reject(refused) });

    await expect(service.submitEntry({ ...submitEntryInput(), entryName: 'Sunday Charge', tiebreakerValue: 9 }))
      .rejects.toBe(refused);
    expect({ status: statusOf(refused.code), details: refused.details }).toEqual({ status: statusCode, details });
    expect(sendEntrySubmittedEmails).not.toHaveBeenCalled();
  });

  it('answers a fault while saving the name as that fault, never as a refusal', async () => {
    const { service, deps } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    const fault = new Error('database unavailable');
    deps.entryDetails = stubInstance(ContestService, { changeEntryDetails: () => Promise.reject(fault) });

    await expect(service.submitEntry({ ...submitEntryInput(), entryName: 'Sunday Charge' })).rejects.toBe(fault);
  });

  it('reads the event\'s picks once on a submit, and hands the same picks to the lineup check, the confirmation and the room (#1254)', async () => {
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    const { service, deps } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    deps.entryReceipts = { sendEntrySubmittedEmails };

    const view = await service.submitEntry(submitEntryInput());

    expect(deps.picks.findByEntriesInEvent).toHaveBeenCalledTimes(1);
    const [receipt] = expectDefined(sendEntrySubmittedEmails.mock.calls[0]);
    expect(receipt.picks.map((row) => row.id).sort()).toEqual(COMPLETE.map((row) => row.id).sort());
    expect(view.entries.find((row) => row.id === ENTRY_ID)?.pickCount).toBe(COMPLETE.length);
  });

  it('still answers with the submitted room when the confirmation cannot be queued, logging it, because the picks are already submitted (#1171)', async () => {
    const { service, deps, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    const logger = fakeLogger();
    deps.logger = logger;
    deps.entryReceipts = { sendEntrySubmittedEmails: jest.fn().mockRejectedValue(new Error('database unavailable')) };

    const view = await service.submitEntry(submitEntryInput());

    expect(writeStatus).toHaveBeenCalledTimes(1);
    expect(view.entries.find((row) => row.id === ENTRY_ID)?.pickCount).toBe(COMPLETE.length);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'selection.submitEntry.receiptFailed' }),
      expect.any(String),
    );
  });

  it('still answers with the submitted room when the entry\'s team cannot be read, sending no receipt and logging why, because the picks are already submitted (#3990)', async () => {
    const { service, deps, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    const logger = fakeLogger();
    deps.logger = logger;
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    deps.entryReceipts = { sendEntrySubmittedEmails };
    deps.squads = fakeSquadRepo({ findById: jest.fn(async () => null) });

    const view = await service.submitEntry(submitEntryInput());

    expect(writeStatus).toHaveBeenCalledTimes(1);
    expect(view.entries.find((row) => row.id === ENTRY_ID)?.pickCount).toBe(COMPLETE.length);
    expect(sendEntrySubmittedEmails).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'selection.submitEntry.receiptFailed' }),
      expect.any(String),
    );
  });

  it('refuses 409 ENTRY_LINEUP_INCOMPLETE naming the short tier, and leaves the entry a draft', async () => {
    const { service, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: [pick('pick-a', 'p-a', 'sep-a')] });

    await expect(service.submitEntry(submitEntryInput())).rejects.toMatchObject({
      code: 'ENTRY_LINEUP_INCOMPLETE',
      message: `Entry ${ENTRY_ID} cannot be submitted until every tier is filled: Tier 2 still need picks`,
    });
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it('refuses 409 ENTRY_LINEUP_INCOMPLETE for an entry with no picks at all', async () => {
    const { service, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: [] });

    await expect(service.submitEntry(submitEntryInput())).rejects.toMatchObject({
      code: 'ENTRY_LINEUP_INCOMPLETE',
    });
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it('changes nothing when the entry is already submitted, and answers with the room', async () => {
    const { service, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE, entries: [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED')] });

    const view = await service.submitEntry(submitEntryInput());

    expect(writeStatus).not.toHaveBeenCalled();
    expect(view.entries.find((row) => row.id === ENTRY_ID)?.status).toBe('SUBMITTED');
  });

  it('submits an entry\'s lineup on an ACTIVE contest for an event that has not started yet (#713)', async () => {
    const { service, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE, contest: { status: ContestStatus.ACTIVE } });

    const view = await service.submitEntry(submitEntryInput());

    expect(writeStatus).toHaveBeenCalledWith(ENTRY_ID, ENTRY_SLOT_ID, 'SUBMITTED', expect.any(Date));
    expect(view.entries.find((row) => row.id === ENTRY_ID)?.status).toBe('SUBMITTED');
  });

  describe('on a contest with a tiebreaker (#4323)', () => {
    const WITH_TIEBREAKER = { ...ONE_PER_TIER, tiebreaker: { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -40, max: 10 } };

    it('refuses 409 CONTEST_TIEBREAKER_MISSING naming tiebreakerValue when the entry has no guess and sends none, and leaves it a draft', async () => {
      const { service, writeStatus } = setup({ configuration: WITH_TIEBREAKER, picks: COMPLETE });

      await expect(service.submitEntry(submitEntryInput())).rejects.toMatchObject({
        code: 'CONTEST_TIEBREAKER_MISSING',
        details: { field: 'tiebreakerValue' },
      });
      expect(writeStatus).not.toHaveBeenCalled();
    });

    it('submits an entry whose saved guess is 0, level par, since 0 is a guess', async () => {
      const saved = entry(ENTRY_ID, SQUAD_ID);
      const { service, writeStatus } = setup({
        configuration: WITH_TIEBREAKER,
        picks: COMPLETE,
        entries: [{ ...saved, slots: saved.slots.map((slot) => ({ ...slot, tiebreakerValue: 0 })) }],
      });

      await service.submitEntry(submitEntryInput());

      expect(writeStatus).toHaveBeenCalledWith(ENTRY_ID, ENTRY_SLOT_ID, 'SUBMITTED', expect.any(Date));
    });

    it('reports a short lineup ahead of the missing guess', async () => {
      const { service } = setup({ configuration: WITH_TIEBREAKER, picks: [] });

      await expect(service.submitEntry(submitEntryInput())).rejects.toMatchObject({ code: 'ENTRY_LINEUP_INCOMPLETE' });
    });
  });

  it('refuses 409 CONTEST_ENTRY_LOCKED once the contest is COMPLETED', async () => {
    const { service, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE, contest: { status: ContestStatus.COMPLETED } });

    await expect(service.submitEntry(submitEntryInput())).rejects.toMatchObject({
      code: 'CONTEST_ENTRY_LOCKED',
      message: `Contest ${CONTEST_ID} is COMPLETED; entries can only be submitted while it is open`,
    });
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it('refuses 409 CONTEST_ENTRY_LOCKED once the event has teed off, even while the contest still says OPEN', async () => {
    const { service, writeStatus, setEvents } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    setEvents([eventStarting(new Date('2000-01-01T00:00:00.000Z'))]);

    await expect(service.submitEntry(submitEntryInput())).rejects.toMatchObject({
      code: 'CONTEST_ENTRY_LOCKED',
      message: `Contest ${CONTEST_ID}'s event has started; entries can no longer be submitted`,
    });
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it('answers on the room why a submit would be refused, first the closed picks, then the submitted entry, then the short lineup, and null when it would not', async () => {
    const refusalOf = async (options: SetupOptions, actorUserId = OWNER_USER_ID) =>
      (await setup({ configuration: ONE_PER_TIER, picks: COMPLETE, ...options }).service.getSelectionState({ contestId: CONTEST_ID, actorUserId })).submitRefusal;
    const submitted = [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED')];

    await expect(refusalOf({})).resolves.toBeNull();
    await expect(refusalOf({ picks: [COMPLETE[0]] })).resolves.toBe(PicksSubmitRefusal.PICKS_INCOMPLETE);
    await expect(refusalOf({ entries: submitted })).resolves.toBe(PicksSubmitRefusal.ALREADY_SUBMITTED);
    await expect(refusalOf({ entries: submitted, contest: { status: ContestStatus.COMPLETED } })).resolves.toBe(PicksSubmitRefusal.PICKS_CLOSED);
    await expect(refusalOf({}, 'someone-else')).resolves.toBe(PicksSubmitRefusal.PICKS_CLOSED);
  });

  it('refuses 404 CONTEST_ENTRY_NOT_FOUND, 401 AUTH_SESSION_REQUIRED and 403 ENTRY_ACCESS_DENIED in that order', async () => {
    const { service } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });

    await expect(service.submitEntry(submitEntryInput({ entryId: 'missing', actorUserId: undefined })))
      .rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND', });
    await expect(service.submitEntry(submitEntryInput({ actorUserId: undefined })))
      .rejects.toMatchObject({ code: 'AUTH_SESSION_REQUIRED', });
    await expect(service.submitEntry(submitEntryInput({ actorUserId: 'someone-else' })))
      .rejects.toMatchObject({ code: 'ENTRY_ACCESS_DENIED', });
  });
});

describe('EntryPickChangeService pick changes on a submitted entry (#481)', () => {
  const COMPLETE = [pick('pick-a', 'p-a', 'sep-a'), pick('pick-d', 'p-d', 'sep-d')];
  const ONE_PER_TIER = { rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 } };

  it('sends a submitted entry back to DRAFT when unselecting a golfer leaves its lineup short', async () => {
    const { pickChanges, writeStatus } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE, entries: [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED')] });

    const result = await pickChanges.unselectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    expect(writeStatus).toHaveBeenCalledWith(ENTRY_ID, ENTRY_SLOT_ID, 'DRAFT', expect.any(Date));
    expect(result.entryStatus).toBe('DRAFT');
    expect(result.returnedToDraft).toBe(true);
    expect(result.submitRefusal).toBe(PicksSubmitRefusal.PICKS_INCOMPLETE);
  });

  it('sends an entry back to DRAFT when a submit committed while the unselect waited, though the room loaded it a draft (#1300)', async () => {
    const { pickChanges, writeStatus, statuses } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    // The room loaded the entry a draft; under the lock it is SUBMITTED.
    statuses.set(`${ENTRY_ID}:${ENTRY_SLOT_ID}`, ContestEntryStatus.SUBMITTED);

    const result = await pickChanges.unselectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    expect(writeStatus).toHaveBeenCalledWith(ENTRY_ID, ENTRY_SLOT_ID, 'DRAFT', expect.any(Date));
    expect(result.entryStatus).toBe('DRAFT');
  });

  it('answers SUBMITTED when a co-owner\'s submit committed while a swap that keeps the lineup complete waited, though the room loaded it a draft', async () => {
    const { pickChanges, statuses } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });
    // The room loaded the entry a draft; under the lock it is SUBMITTED.
    statuses.set(`${ENTRY_ID}:${ENTRY_SLOT_ID}`, ContestEntryStatus.SUBMITTED);

    const result = await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-c' }));

    expect(result.entryStatus).toBe('SUBMITTED');
    expect(result.returnedToDraft).toBe(false);
    expect(result.submitRefusal).toBe(PicksSubmitRefusal.ALREADY_SUBMITTED);
  });

  it('keeps a submitted entry SUBMITTED when a swap within a full tier leaves the lineup complete', async () => {
    const { pickChanges, writeStatus, removePick } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE, entries: [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED')] });

    const result = await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-c' }));

    expect(removePick).toHaveBeenCalledWith('pick-a');
    expect(writeStatus).not.toHaveBeenCalled();
    expect(result.entryStatus).toBe('SUBMITTED');
    expect(result.returnedToDraft).toBe(false);
    expect(result.submitRefusal).toBe(PicksSubmitRefusal.ALREADY_SUBMITTED);
  });

  it('leaves a draft entry a draft without writing its status when a pick changes', async () => {
    const { pickChanges, writeStatus } = setup({ picks: [pick('pick-a', 'p-a', 'sep-a')] });

    const result = await pickChanges.unselectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    expect(writeStatus).not.toHaveBeenCalled();
    // A draft before and after: the change sent nothing back.
    expect(result).toMatchObject({ entryStatus: 'DRAFT', returnedToDraft: false });
  });
});

describe('SelectionService budget rooms (#93): the cap blocks submitting, never a pick', () => {
  // Valuation prices: sep-a $100, sep-b $90, sep-c $80, sep-d $40. Two golfers under a $150 cap.
  const BUDGET = {
    contest: { contestType: ContestType.BUDGET_PICK },
    configuration: {
      rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 },
    },
    salaryCap: 150,
  } satisfies SetupOptions;
  const UNDER = [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1 }), pick('pick-d', 'p-d', 'sep-d', { lineupSlot: 2 })];
  const OVER = [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1 }), pick('pick-b', 'p-b', 'sep-b', { lineupSlot: 2 })];
  const submitEntryInput = { contestId: CONTEST_ID, entryId: ENTRY_ID, contestSeasonSlotId: ENTRY_SLOT_ID, actorUserId: OWNER_USER_ID };

  it('reads the room and the pick sheet at the prices of the contest\'s own number of picks (#4428)', async () => {
    const { service, pickChanges, pickChangeDeps, deps } = setup({ ...BUDGET, configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 4, countedScores: 4 } } });

    await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });
    await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    expect(deps.tiers.roomPickSet).toHaveBeenCalledWith(EVENT_ID, FIELD, expect.anything(), 4);
    expect(pickChangeDeps.tiers.getPickSheet).toHaveBeenCalledWith(EVENT_ID, expect.anything(), 4);
  });

  it('submits a full lineup that costs no more than the cap', async () => {
    const { service, writeStatus } = setup({ ...BUDGET, picks: UNDER });

    await service.submitEntry(submitEntryInput);

    expect(writeStatus).toHaveBeenCalledWith(ENTRY_ID, ENTRY_SLOT_ID, 'SUBMITTED', expect.any(Date));
  });

  it('refuses 409 ENTRY_OVER_BUDGET for a full lineup over the cap, naming both amounts, and leaves the entry a draft', async () => {
    const { service, writeStatus } = setup({ ...BUDGET, picks: OVER });

    await expect(service.submitEntry(submitEntryInput)).rejects.toMatchObject({
      code: 'ENTRY_OVER_BUDGET',
      message: `Entry ${ENTRY_ID} cannot be submitted while its picks cost $190, over the $150 salary cap`,
    });
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it('reports a short lineup as incomplete ahead of the budget, even when it is already over the cap', async () => {
    const { service } = setup({
      ...BUDGET,
      salaryCap: 50,
      picks: [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1 })],
    });

    await expect(service.submitEntry(submitEntryInput)).rejects.toMatchObject({
      code: 'ENTRY_LINEUP_INCOMPLETE',
      message: `Entry ${ENTRY_ID} cannot be submitted until its lineup is complete: it holds 1 of 2 picks`,
    });
  });

  it('places a pick that takes the entry over the cap', async () => {
    const { pickChanges, addPick } = setup({ ...BUDGET, picks: [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1 })] });

    const result = await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-b' }));

    expect(addPick).toHaveBeenCalledWith(expect.objectContaining({ sportEventParticipantId: 'sep-b', lineupSlot: 2 }));
    expect(result.lineupSummary).toMatchObject({ spent: 190, remaining: -40, isOverBudget: true, openSlots: 0 });
    expect(result.submitRefusal).toBe(PicksSubmitRefusal.OVER_BUDGET);
  });

  it('refuses 409 PRICE_MISSING for a golfer with no price, placing nothing', async () => {
    const { pickChanges, addPick } = setup({
      ...BUDGET,
      valuations: VALUATIONS.map((valuation) =>
        (valuation as { sportEventParticipantId: string }).sportEventParticipantId === 'sep-d'
          ? { ...(valuation as object), price: null }
          : valuation),
    });

    await expect(pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-d' }))).rejects.toMatchObject({
      code: 'PRICE_MISSING',
    });
    expect(addPick).not.toHaveBeenCalled();
  });

  it('answers NO_PRICE on a budget room\'s row with no price, the reason its pick is refused by', async () => {
    const { service } = setup({
      ...BUDGET,
      valuations: VALUATIONS.map((valuation) =>
        (valuation as { sportEventParticipantId: string }).sportEventParticipantId === 'sep-d'
          ? { ...(valuation as object), price: null }
          : valuation),
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.selectionGroups.flatMap((group) => group.participants).filter((row) => row.pickRefusal !== null).map((row) => [row.sportEventParticipantId, row.pickRefusal]))
      .toEqual([['sep-d', 'NO_PRICE']]);
  });

  it('sends a submitted entry back to DRAFT when a swap takes its full lineup over the cap', async () => {
    const { pickChanges, deps, writeStatus } = setup({ ...BUDGET, entries: [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED')] });
    (deps.picks.findByEntriesInEvent as jest.Mock)
      .mockResolvedValueOnce([UNDER[0]])
      .mockResolvedValue(OVER);

    const result = await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-b' }));

    expect(writeStatus).toHaveBeenCalledWith(ENTRY_ID, ENTRY_SLOT_ID, 'DRAFT', expect.any(Date));
    expect(result.entryStatus).toBe('DRAFT');
  });

  it('lists the whole field as one group, dearest first, and summarises the viewed entry\'s spend', async () => {
    const { service } = setup({ ...BUDGET, picks: [pick('pick-b', 'p-b', 'sep-b', { lineupSlot: 1 })] });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.selectionGroups.map((group) => [group.groupName, group.participants.map((row) => [row.sportEventParticipantId, row.isSelected])]))
      .toEqual([['Field', [['sep-a', false], ['sep-b', true], ['sep-c', false], ['sep-d', false]]]]);
    expect(view.lineupSummary).toEqual({
      contestType: ContestType.BUDGET_PICK,
      salaryCap: 150,
      spent: 90,
      remaining: 60,
      isOverBudget: false,
      openSlots: 1,
      cheapestFill: 40,
    });
  });

  it('prices the cheapest fill with golfers another entry holds still in the open field', async () => {
    const { service } = setup({
      ...BUDGET,
      picks: [
        pick('pick-b', 'p-b', 'sep-b', { lineupSlot: 1 }),
        pick('pick-other', 'p-d', 'sep-d', { entryId: OTHER_ENTRY_ID, lineupSlot: 1 }),
      ],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.lineupSummary).toMatchObject({ openSlots: 1, cheapestFill: 40 });
  });
});

// A golfer one entry holds stays in every room's available ids, whichever engine serves it.
describe.each([
  { contestType: ContestType.TIERED, configuration: {}, salaryCap: null },
  {
    contestType: ContestType.BUDGET_PICK,
    configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 } },
    salaryCap: 500,
  },
])('SelectionService in a $contestType room', ({ contestType, configuration: typeConfiguration, salaryCap }) => {
  const takenByOtherEntry = [pick('pick-other', 'p-a', 'sep-a', { entryId: OTHER_ENTRY_ID })];
  const room = () =>
    setup({
      contest: { contestType },
      configuration: typeConfiguration,
      salaryCap,
      picks: takenByOtherEntry,
    });

  it('keeps a golfer another entry holds available', async () => {
    const view = await room().service.getSelectionState({ contestId: CONTEST_ID });

    expect(view.selectionGroups.flatMap((group) => group.participants).find((row) => row.sportEventParticipantId === 'sep-a')?.isAvailable).toBe(true);
  });
});

describe('SelectionService.runDraw — the random draw deals every entry its picks (#601)', () => {
  const DRAWN_AT = new Date('2026-04-01T12:00:00.000Z');
  const DRAW = {
    contest: { contestType: ContestType.RANDOM_DRAW },
    configuration: {
      contestType: ContestType.RANDOM_DRAW,
      rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 1 },
    },
    entries: [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-2')],
  } as const;
  const runDraw = { contestId: CONTEST_ID, actorUserId: 'user-commissioner' };

  it('deals each entry the contest\'s picks per entry from the field by the seed, and records the draw with who ran it', async () => {
    const { service, recordDraw } = setup({ ...DRAW, entries: [...DRAW.entries] });

    await service.runDraw(runDraw);

    const expected = dealRandomDraw({
      seed: 'seed-1',
      poolIds: ['sep-a', 'sep-b', 'sep-c', 'sep-d'],
      entryIds: [ENTRY_ID, OTHER_ENTRY_ID],
      picksPerEntry: 2,
    });
    expect(recordDraw).toHaveBeenCalledWith({
      contestId: CONTEST_ID,
      seed: 'seed-1',
      pool: RosterPickPool.EVENT_FIELD,
      fieldOrder: expected.fieldOrder,
      entryOrder: expected.entryOrder,
      drawnByUserId: 'user-commissioner',
      entries: expected.entries,
      jobs: [expect.objectContaining({ type: BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS, payload: { contestId: CONTEST_ID, sportEventId: EVENT_ID } })],
    });
    const dealt = expected.entries.flatMap((drawn) => drawn.dealtIds);
    expect(dealt).toHaveLength(4);
    expect(new Set(dealt).size).toBe(4);
  });

  it('lists a drawn field by name, asking for no tier set, with no tier or price on its rows or its dealt picks (#4080)', async () => {
    const dealt = [pick('pick-1', 'p-a', 'sep-a', { lineupSlot: 1 })];
    const { service, deps } = setup({ ...DRAW, entries: [...DRAW.entries], picks: dealt });

    const view = await service.runDraw(runDraw);

    expect(deps.tiers.roomPickSet).toHaveBeenCalledWith(EVENT_ID, FIELD, null, null);
    const rows = expectDefined(view.selectionGroups[0]).participants;
    const names = rows.map((row) => row.participantName);
    expect(names).toEqual([...names].sort((left, right) => left.localeCompare(right)));
    expect(rows).toHaveLength(FIELD.length);
    expect(rows.every((row) => row.orderIndex === undefined && row.tierNumber === null && row.price === undefined)).toBe(true);
    expect(view.picks.map((row) => [row.tierId, row.tierName, row.price])).toEqual([[undefined, undefined, undefined]]);
  });

  it('answers with the dealt room without sending any receipt, reading the dealt picks once: the next lifecycle sweep sends the receipts (#1171)', async () => {
    const dealt = [
      pick('pick-1', 'p-a', 'sep-a', { lineupSlot: 1 }),
      pick('pick-2', 'p-b', 'sep-b', { entryId: OTHER_ENTRY_ID, lineupSlot: 1 }),
    ];
    const context = setup({ ...DRAW, entries: [...DRAW.entries], picks: dealt });
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    context.deps.entryReceipts = { sendEntrySubmittedEmails };

    const view = await context.service.runDraw(runDraw);

    expect(sendEntrySubmittedEmails).not.toHaveBeenCalled();
    expect(context.deps.picks.findByEntriesInEvent).toHaveBeenCalledTimes(1);
    expect(view.entries.map((row) => row.pickCount)).toEqual([1, 1]);
  });

  it('answers with the room as dealt without reloading the contest: drawn at the recorded time, every entry submitted, picks closed and revealed', async () => {
    const dealt = [
      pick('pick-1', 'p-a', 'sep-a', { lineupSlot: 1 }),
      pick('pick-2', 'p-b', 'sep-b', { entryId: OTHER_ENTRY_ID, lineupSlot: 1 }),
    ];
    const { service, deps } = setup({ ...DRAW, entries: [...DRAW.entries], picks: dealt });

    const view = await service.runDraw(runDraw);

    expect(deps.contests.findWithDrawById).toHaveBeenCalledTimes(1);
    expect(deps.entries.findByContest).toHaveBeenCalledTimes(1);
    expect(deps.field.findBySportEvent).toHaveBeenCalledTimes(1);
    expect(view.contest.drawnAt).toEqual(RECORDED_DRAW_AT);
    expect(view.entries.map((row) => row.status)).toEqual(['SUBMITTED', 'SUBMITTED']);
    expect(view.acceptsPicks).toBe(false);
    expect(view.picks.map((row) => row.entryId)).toEqual([ENTRY_ID, OTHER_ENTRY_ID]);
  });

  it('never deals a golfer who is out of the field', async () => {
    const { service, recordDraw } = setup({
      ...DRAW,
      entries: [entry(ENTRY_ID, SQUAD_ID)],
      field: [fieldRow('sep-a', 'p-a'), fieldRow('sep-b', 'p-b'), fieldRow('sep-c', 'p-c'), fieldRow('sep-d', 'p-d', false)],
    });

    await service.runDraw(runDraw);

    const [[recorded]] = recordDraw.mock.calls;
    expect([...recorded.fieldOrder].sort()).toEqual(['sep-a', 'sep-b', 'sep-c']);
  });

  it('deals a whole-Season contest\'s draw from its Season\'s teams, recorded as Season team ids, never the first event\'s field rows (#2971)', async () => {
    const season = setup({ ...DRAW, entries: [...DRAW.entries], coverageMode: TemplateCoverageMode.SEASON, seasonTeamIds: ['st-1', 'st-2', 'st-3', 'st-4', 'st-5'] });

    await season.service.runDraw(runDraw);

    const [[recorded]] = season.recordDraw.mock.calls;
    expect(recorded.pool).toBe(RosterPickPool.SEASON_TEAMS);
    expect([...recorded.fieldOrder].sort()).toEqual(['st-1', 'st-2', 'st-3', 'st-4', 'st-5']);
    expect(recorded.entries.map((drawn) => drawn.dealtIds.length)).toEqual([2, 2]);
    expect(recorded.entries.flatMap((drawn) => drawn.dealtIds).every((id) => id.startsWith('st-'))).toBe(true);
    expect(season.deps.seasonTeams.findSeasonTeamIds).toHaveBeenCalledTimes(1);
  });

  it('refuses a whole-Season draw its Season\'s teams cannot deal with 409 CONTEST_DRAW_FIELD_TOO_SMALL, though the event\'s field could', async () => {
    const season = setup({ ...DRAW, entries: [...DRAW.entries], coverageMode: TemplateCoverageMode.SEASON, seasonTeamIds: ['st-1'] });

    await expect(season.service.runDraw(runDraw)).rejects.toMatchObject({ code: 'CONTEST_DRAW_FIELD_TOO_SMALL', });
    expect(season.recordDraw).not.toHaveBeenCalled();
  });

  it('refuses a whole-Season draw of a contest still a draft with 409 CONTEST_DRAW_NOT_OPEN, by the rule every coverage\'s draw has, dealing nothing and reading no Season team', async () => {
    const season = setup({ ...DRAW, entries: [...DRAW.entries], contest: { ...DRAW.contest, status: ContestStatus.DRAFT }, coverageMode: TemplateCoverageMode.SEASON, seasonTeamIds: ['st-1', 'st-2', 'st-3', 'st-4', 'st-5'] });

    await expect(season.service.runDraw(runDraw)).rejects.toMatchObject({ code: 'CONTEST_DRAW_NOT_OPEN', });
    expect(season.recordDraw).not.toHaveBeenCalled();
    expect(season.deps.seasonTeams.findSeasonTeamIds).not.toHaveBeenCalled();
  });

  it('deals an event\'s field, recorded as field rows, for every other coverage mode, and reads no Season team', async () => {
    const event = setup({ ...DRAW, entries: [entry(ENTRY_ID, SQUAD_ID)], coverageMode: TemplateCoverageMode.ALL_LISTED, seasonTeamIds: ['st-1', 'st-2'] });

    await event.service.runDraw(runDraw);

    const [[recorded]] = event.recordDraw.mock.calls;
    expect(recorded.pool).toBe(RosterPickPool.EVENT_FIELD);
    expect(recorded.entries.flatMap((drawn) => drawn.dealtIds).every((id) => id.startsWith('sep-'))).toBe(true);
    expect(event.deps.seasonTeams.findSeasonTeamIds).not.toHaveBeenCalled();
  });

  it('deals a seated event\'s draw only from the teams its seats hold, never a field team holding no seat, and refuses one its seated teams cannot deal (#2971)', async () => {
    // The field holds four teams; the bracket seats two of them (a tournament's knockout, whose field keeps its group-stage teams).
    const seated = setup({ ...DRAW, entries: [entry(ENTRY_ID, SQUAD_ID)] });
    (seated.deps.field.findSeatedTeams as jest.Mock).mockResolvedValue(new Set(['p-a', 'p-c']));

    await seated.service.runDraw(runDraw);

    const [[recorded]] = seated.recordDraw.mock.calls;
    expect([...recorded.fieldOrder].sort()).toEqual(['sep-a', 'sep-c']);
    expect(recorded.entries.flatMap((drawn) => drawn.dealtIds).sort()).toEqual(['sep-a', 'sep-c']);

    const tooFew = setup({ ...DRAW, entries: [...DRAW.entries] });
    (tooFew.deps.field.findSeatedTeams as jest.Mock).mockResolvedValue(new Set(['p-a', 'p-c']));
    await expect(tooFew.service.runDraw(runDraw)).rejects.toMatchObject({ code: 'CONTEST_DRAW_FIELD_TOO_SMALL', });
    expect(tooFew.recordDraw).not.toHaveBeenCalled();
  });

  it.each([
    ['CONTEST_NOT_RANDOM_DRAW for a contest of another contest type', { contest: { contestType: ContestType.TIERED }, configuration: {} }],
    ['CONTEST_DRAW_ALREADY_RUN for a contest already drawn', { contest: { ...DRAW.contest, drawnAt: DRAWN_AT } }],
    ['CONTEST_DRAW_NOT_OPEN for a draft contest', { contest: { ...DRAW.contest, status: ContestStatus.DRAFT } }],
    ['CONTEST_DRAW_NO_ENTRIES for a contest nobody has entered', { entries: [] }],
    ['CONTEST_DRAW_FIELD_TOO_SMALL when the field cannot deal every entry its picks', {
      entries: [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-2'), entry('entry-3', 'squad-3')],
    }],
  ])('refuses 409 %s, dealing nothing', async (expected, overrides) => {
    const { service, recordDraw } = setup({ ...DRAW, entries: [...DRAW.entries], ...overrides });

    await expect(service.runDraw(runDraw)).rejects.toMatchObject({
      code: expected.split(' ')[0],
    });
    expect(recordDraw).not.toHaveBeenCalled();
  });

  it('refuses 409 CONTEST_EVENT_ALREADY_STARTED once the event has teed off, dealing nothing', async () => {
    const { service, recordDraw, setEvents } = setup({ ...DRAW, entries: [...DRAW.entries] });
    setEvents([eventStarting(new Date('2020-01-01T00:00:00.000Z'))]);

    await expect(service.runDraw(runDraw)).rejects.toMatchObject({ code: 'CONTEST_EVENT_ALREADY_STARTED', });
    expect(recordDraw).not.toHaveBeenCalled();
  });

  it('reports the draw open in the room while the contest is an open random draw, not drawn, before its event, with an entry', async () => {
    const { service } = setup({ ...DRAW, entries: [...DRAW.entries] });

    const view = await service.getSelectionState({ contestId: CONTEST_ID });

    expect(view.drawOpen).toBe(true);
  });

  it.each([
    ['another contest type', { contest: { contestType: ContestType.TIERED }, configuration: {} }],
    ['a contest already drawn', { contest: { ...DRAW.contest, drawnAt: DRAWN_AT } }],
    ['a contest past its open window', { contest: { ...DRAW.contest, status: ContestStatus.ACTIVE } }],
    ['a contest nobody has entered', { entries: [] }],
  ])('reports the draw closed in the room for %s, the same rule the draw refuses by', async (_case, overrides) => {
    const { service } = setup({ ...DRAW, entries: [...DRAW.entries], ...overrides });

    const view = await service.getSelectionState({ contestId: CONTEST_ID });

    expect(view.drawOpen).toBe(false);
  });

  it('reports the draw closed in the room once the event has teed off', async () => {
    const { service, setEvents } = setup({ ...DRAW, entries: [...DRAW.entries] });
    setEvents([eventStarting(new Date('2020-01-01T00:00:00.000Z'))]);

    const view = await service.getSelectionState({ contestId: CONTEST_ID });

    expect(view.drawOpen).toBe(false);
  });

  it('reports the draw closed in the room it answers with once dealt', async () => {
    const { service } = setup({ ...DRAW, entries: [...DRAW.entries] });

    const view = await service.runDraw(runDraw);

    expect(view.drawOpen).toBe(false);
  });

  it.each<[Error, string]>([
    [new CodedError('CONTEST_DRAW_ALREADY_RUN', 'CONTEST_DRAW_ALREADY_RUN'), 'CONTEST_DRAW_ALREADY_RUN'],
    [new CodedError('CONTEST_DRAW_ENTRIES_CHANGED', 'CONTEST_DRAW_ENTRIES_CHANGED'), 'CONTEST_DRAW_ENTRIES_CHANGED'],
  ])('answers 409 %s when the write finds the contest drawn or its entries changed meanwhile', async (error, code) => {
    const { service, recordDraw } = setup({ ...DRAW, entries: [...DRAW.entries] });
    recordDraw.mockRejectedValue(error);

    await expect(service.runDraw(runDraw)).rejects.toMatchObject({ code, });
  });

  it('refuses 422 SELECTION_DEALT_BY_DRAW for a pick, before the draw and after it, placing nothing', async () => {
    const before = setup({ ...DRAW, entries: [...DRAW.entries] });
    const after = setup({ ...DRAW, contest: { ...DRAW.contest, drawnAt: DRAWN_AT }, entries: [...DRAW.entries] });

    for (const { pickChanges, addPick } of [before, after]) {
      await expect(pickChanges.selectPick(pickChange())).rejects.toMatchObject({ code: 'SELECTION_DEALT_BY_DRAW', });
      expect(addPick).not.toHaveBeenCalled();
    }
  });

  it('refuses 422 SELECTION_DEALT_BY_DRAW for unselecting a golfer the draw dealt, so a dealt lineup stays as dealt', async () => {
    const { pickChanges, removePick } = setup({
      ...DRAW,
      contest: { ...DRAW.contest, drawnAt: DRAWN_AT },
      entries: [...DRAW.entries],
      picks: [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1 })],
    });

    await expect(pickChanges.unselectPick(pickChange())).rejects.toMatchObject({ code: 'SELECTION_DEALT_BY_DRAW', });
    expect(removePick).not.toHaveBeenCalled();
  });

  it('refuses 422 SELECTION_DEALT_BY_DRAW for submitting an entry once the draw has dealt', async () => {
    const { service } = setup({ ...DRAW, contest: { ...DRAW.contest, drawnAt: DRAWN_AT }, entries: [...DRAW.entries] });

    await expect(service.submitEntry({ contestId: CONTEST_ID, entryId: ENTRY_ID, contestSeasonSlotId: ENTRY_SLOT_ID, actorUserId: OWNER_USER_ID }))
      .rejects.toMatchObject({ code: 'SELECTION_DEALT_BY_DRAW', });
  });

  it('shows every entry\'s dealt picks to the league once drawn, while the contest is still open', async () => {
    const { service } = setup({
      ...DRAW,
      contest: { ...DRAW.contest, drawnAt: DRAWN_AT },
      entries: [...DRAW.entries],
      picks: [pick('pick-other', 'p-a', 'sep-a', { entryId: OTHER_ENTRY_ID, lineupSlot: 1 })],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID, selectedEntryId: OTHER_ENTRY_ID });

    expect(view.picks.map((row) => row.entryId)).toEqual([OTHER_ENTRY_ID]);
    expect(view.selectedEntryId).toBe(OTHER_ENTRY_ID);
  });
});


describe('SelectionService.drawWhenDue — the automatic draw deals a Sweepstakes nobody drew at its lock (#3078)', () => {
  const DRAW = {
    contest: { contestType: ContestType.RANDOM_DRAW },
    configuration: {
      contestType: ContestType.RANDOM_DRAW,
      rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 1 },
    },
    entries: [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-2')],
  } as const;
  // The event's start, at which its test slot locks (`testSlotsLockedAtEventStart`).
  const lockedIn = (minutes: number) => eventStarting(new Date(Date.now() + minutes * 60_000));

  it('deals every entry its picks, with no one as its drawer, once its lock has passed, though picks closed there', async () => {
    const { service, recordDraw, deps } = setup({ ...DRAW, entries: [...DRAW.entries], sportEvent: lockedIn(-1) });

    const drawn = await service.drawWhenDue(CONTEST_ID);
    expect([drawn.outcome, 'sportEvent' in drawn ? drawn.sportEvent.id : null]).toEqual(['drawn', lockedIn(-1).id]);
    // The deal reads the entries with their slots and the field's row ids and status (#3973): no squad names or seeds.
    expect(deps.entries.findToDeal).toHaveBeenCalledWith(CONTEST_ID);
    expect(deps.field.findDrawRows).toHaveBeenCalledTimes(1);
    expect(deps.entries.findByContest).not.toHaveBeenCalled();
    expect(deps.field.findBySportEvent).not.toHaveBeenCalled();

    const [[recorded]] = recordDraw.mock.calls;
    expect(recorded.drawnByUserId).toBeNull();
    expect(recorded.entries.map((dealt) => dealt.entryId).sort()).toEqual([ENTRY_ID, OTHER_ENTRY_ID].sort());
    expect(recorded.entries.every((dealt) => dealt.dealtIds.length === 2)).toBe(true);
  });

  it('still deals a Sweepstakes the go-live job took live at its lock before the draw ran, since the two run at the same moment', async () => {
    const { service, recordDraw } = setup({ ...DRAW, contest: { ...DRAW.contest, status: ContestStatus.ACTIVE }, entries: [...DRAW.entries], sportEvent: lockedIn(-1) });

    expect((await service.drawWhenDue(CONTEST_ID)).outcome).toBe('drawn');
    expect(recordDraw).toHaveBeenCalledTimes(1);
  });

  it('draws nothing while its lock is still ahead, however close', async () => {
    const { service, recordDraw } = setup({ ...DRAW, entries: [...DRAW.entries], sportEvent: lockedIn(1) });

    expect(await service.drawWhenDue(CONTEST_ID)).toEqual({ outcome: 'notDue' });
    expect(recordDraw).not.toHaveBeenCalled();
  });

  it.each([
    ['alreadyDrawn for a Sweepstakes its commissioner already drew', { contest: { ...DRAW.contest, drawnAt: new Date('2026-04-01T12:00:00.000Z') } }, 'alreadyDrawn'],
    ['closed for a contest of another type', { contest: { contestType: ContestType.TIERED }, configuration: {} }, 'closed'],
    ['closed for a draft', { contest: { ...DRAW.contest, status: ContestStatus.DRAFT } }, 'closed'],
    ['closed for a Sweepstakes already final', { contest: { ...DRAW.contest, status: ContestStatus.COMPLETED } }, 'closed'],
    ['noEntries for a Sweepstakes nobody entered', { entries: [] }, 'noEntries'],
  ])('answers %s, drawing nothing', async (_name, overrides, outcome) => {
    const { service, recordDraw } = setup({ ...DRAW, entries: [...DRAW.entries], sportEvent: lockedIn(-1), ...overrides });

    expect(await service.drawWhenDue(CONTEST_ID)).toEqual({ outcome });
    expect(recordDraw).not.toHaveBeenCalled();
  });

  it('answers closed in an inactive league, which is read-only, though its lock has passed', async () => {
    const { service, recordDraw } = setup({ ...DRAW, contest: { ...DRAW.contest, leagueStatus: LeagueStatus.INACTIVE }, entries: [...DRAW.entries], sportEvent: lockedIn(-1) });

    expect(await service.drawWhenDue(CONTEST_ID)).toEqual({ outcome: 'closed' });
    expect(recordDraw).not.toHaveBeenCalled();
  });

  it('answers fieldTooSmall with its event when the field cannot deal every entry, recording nothing', async () => {
    const sportEvent = lockedIn(-1);
    const { service, recordDraw } = setup({
      ...DRAW,
      entries: [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-2'), entry('entry-3', 'squad-3')],
      sportEvent,
    });

    expect(await service.drawWhenDue(CONTEST_ID)).toEqual({ outcome: 'fieldTooSmall', sportEvent: sportEventRowOf(sportEvent), fieldSize: 4, entryCount: 3, picksPerEntry: 2 });
    expect(recordDraw).not.toHaveBeenCalled();
  });

  it('answers alreadyDrawn when its commissioner\'s draw is recorded first', async () => {
    const { service, recordDraw } = setup({ ...DRAW, entries: [...DRAW.entries], sportEvent: lockedIn(-1) });
    recordDraw.mockRejectedValue(new CodedError('CONTEST_DRAW_ALREADY_RUN', 'CONTEST_DRAW_ALREADY_RUN'));

    expect(await service.drawWhenDue(CONTEST_ID)).toEqual({ outcome: 'alreadyDrawn' });
  });
});

describe('SelectionService.sendDrawReceipts — the receipts job sends a drawn contest\'s receipts (#1171)', () => {
  const DRAWN = {
    contest: { contestType: ContestType.RANDOM_DRAW, drawnAt: RECORDED_DRAW_AT },
    configuration: {
      contestType: ContestType.RANDOM_DRAW,
      rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 1 },
    },
    entries: [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED'), entry(OTHER_ENTRY_ID, 'squad-2', 'Entry', 'SUBMITTED')],
    squadMemberships: [squadMembership(SQUAD_ID, OWNER_USER_ID), squadMembership('squad-2', 'user-2')],
    picks: [
      pick('pick-1', 'p-a', 'sep-a', { lineupSlot: 1 }),
      pick('pick-2', 'p-b', 'sep-b', { entryId: OTHER_ENTRY_ID, lineupSlot: 1 }),
    ],
  };

  it('hands every entry of the drawn contest to one receipt batch, with the drawn contest, the rules, the owners and the dealt picks read once', async () => {
    const { service, deps } = setup(DRAWN);
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    deps.entryReceipts = { sendEntrySubmittedEmails };

    expect(await service.sendDrawReceipts({ contestId: CONTEST_ID, sportEventId: EVENT_ID })).toBe('sent');

    expect(sendEntrySubmittedEmails).toHaveBeenCalledTimes(1);
    const [receipt] = expectDefined(sendEntrySubmittedEmails.mock.calls[0]);
    expect(receipt.contest).toMatchObject({ id: CONTEST_ID, drawnAt: RECORDED_DRAW_AT });
    expect(receipt.sportEventId).toBe(EVENT_ID);
    expect(receipt.configuration?.rules).toEqual(DRAWN.configuration.rules);
    expect(receipt.entries.map((row) => row.id)).toEqual([ENTRY_ID, OTHER_ENTRY_ID]);
    expect(receipt.squadMemberships).toEqual(DRAWN.squadMemberships);
    expect(receipt.picks.map((row) => row.id)).toEqual(['pick-1', 'pick-2']);
    expect(deps.picks.findByEntriesInEvent).toHaveBeenCalledTimes(1);
    expect(deps.squadMemberships.findBySquads).toHaveBeenCalledTimes(1);
    // The receipts never read the room's names or the whole field (#3973).
    expect(deps.participants.findByIds).not.toHaveBeenCalled();
    expect(deps.field.findBySportEvent).not.toHaveBeenCalled();
    // A draw picks from no tier set, so the receipts read none and name no tier or price (#4080).
    expect([receipt.valuations, receipt.salaryCap]).toEqual([[], null]);
  });

  it('sends the receipts of the event the draw recorded, with its picks, when its job runs after that event started and a later event is next', async () => {
    const { service, deps, setEvents } = setup({ ...DRAWN, contest: { ...DRAWN.contest, sportEventIds: [EVENT_ID, 'event-2'] } });
    setEvents([
      // The drawn event started just after the draw, before the job's clock.
      { ...eventStarting(new Date('2026-04-01T12:01:00.000Z')), status: 'IN_PROGRESS' },
      { ...eventStarting(new Date('2099-01-01T00:00:00.000Z')), id: 'event-2' },
    ]);
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    deps.entryReceipts = { sendEntrySubmittedEmails };

    await service.sendDrawReceipts({ contestId: CONTEST_ID, sportEventId: EVENT_ID });

    const [receipt] = expectDefined(sendEntrySubmittedEmails.mock.calls[0]);
    expect(receipt.sportEventId).toBe(EVENT_ID);
    expect(receipt.picks.map((row) => row.id)).toEqual(['pick-1', 'pick-2']);
  });

  it('sends nothing and logs a warning once the event the draw dealt is no longer one of the contest\'s, since no retry could send it', async () => {
    const { service, deps } = setup(DRAWN);
    const sendEntrySubmittedEmails = mockFn<ContestService['sendEntrySubmittedEmails']>(async () => undefined);
    deps.entryReceipts = { sendEntrySubmittedEmails };
    const logger = fakeLogger();
    deps.logger = logger;

    expect(await service.sendDrawReceipts({ contestId: CONTEST_ID, sportEventId: 'event-gone' })).toBe('eventGone');

    expect(sendEntrySubmittedEmails).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.drawReceipts.abandoned' }), expect.any(String));
  });

  it('throws when the receipts cannot be queued, so its job runs again', async () => {
    const { service, deps } = setup(DRAWN);
    deps.entryReceipts = { sendEntrySubmittedEmails: jest.fn().mockRejectedValue(new Error('database unavailable')) };

    await expect(service.sendDrawReceipts({ contestId: CONTEST_ID, sportEventId: EVENT_ID })).rejects.toThrow('database unavailable');
  });
});
describe('SelectionService Clutch Card rooms (#2030): one player per tier of the player set', () => {
  // The event's player rows stand in for its field: a Clutch Card picks from them alone.
  const CLUTCH: SetupOptions = { contest: { contestType: ContestType.CLUTCH_CARD }, configuration: { rules: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 1 } }, field: [], playerField: FIELD };

  it('reads the room from the event\'s player rows and the first covered slot\'s player set, a pick per tier, so its roster is the set\'s tier count', async () => {
    const { service, deps } = setup(CLUTCH);

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(deps.field.findBySportEvent).not.toHaveBeenCalled();
    expect(deps.tiers.roomPickSet).toHaveBeenCalledWith(EVENT_ID, FIELD, { coveredSlotDefinitionIds: ['def-tournament'], setKind: TierSetKind.PLAYER }, null);
    expect(view.rosterSize).toBe(2);
    expect(view.selectionGroups.map((group) => group.picksFromGroup)).toEqual([1, 1]);
  });

  it('takes a second pick from a tier as a swap for the first, never a second star of that tier', async () => {
    const { pickChanges, removePick } = setup({ ...CLUTCH, picks: [pick('pick-a', 'p-a', 'sep-a', { lineupSlot: 1 })] });

    await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-b' }));

    expect(removePick).toHaveBeenCalledWith('pick-a');
  });
});

describe('EntryPickChangeService — what one pick reads (#1196, #3973)', () => {
  it('reads the event\'s pick sheet once per pick, for the set the contest picks from, and never the room\'s whole field, names, every entry or the whole event (#3973)', async () => {
    const { pickChanges, deps, pickChangeDeps } = setup();

    await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    expect(pickChangeDeps.tiers.getPickSheet).toHaveBeenCalledTimes(1);
    expect(pickChangeDeps.tiers.getPickSheet).toHaveBeenCalledWith(EVENT_ID, { coveredSlotDefinitionIds: ['def-tournament'], setKind: TierSetKind.FIELD }, null);
    // The picked row by id before the lock, then the picked row and the entry's held rows under it: never the whole sheet.
    expect(pickChangeDeps.tiers.getPickSheetRows).toHaveBeenCalledTimes(2);
    expect(pickChangeDeps.tiers.getPickSheetRows).toHaveBeenNthCalledWith(1, expect.anything(), ['sep-a']);
    expect(pickChangeDeps.tiers.getPickSheetRows).toHaveBeenNthCalledWith(2, expect.anything(), ['sep-a']);
    expect(pickChangeDeps.entries.findById).toHaveBeenCalledWith(ENTRY_ID);
    expect(deps.field.findBySportEvent).not.toHaveBeenCalled();
    expect(deps.participants.findByIds).not.toHaveBeenCalled();
    expect(deps.entries.findByContest).not.toHaveBeenCalled();
    // The event's status and start alone, never the whole event read.
    expect(pickChangeDeps.sportEvents.findRowById).toHaveBeenCalledWith(EVENT_ID);
    expect(deps.sportEvents.findWithMatchFormats).not.toHaveBeenCalled();
  });

  it('asks for only the event\'s picks on every pick read, so other events\' picks are filtered in the query', async () => {
    const { pickChanges, deps } = setup({ entries: [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED')] });

    await pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-a' }));

    const reads = jest.mocked(deps.picks.findByEntriesInEvent).mock.calls;
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every(([, sportEventId]) => sportEventId === EVENT_ID)).toBe(true);
  });

  it('leaves another event\'s picks out of the room\'s pick history and pick counts', async () => {
    const { service } = setup({
      picks: [
        pick('pick-here', 'p-a', 'sep-a'),
        { ...pick('pick-elsewhere', 'p-b', 'sep-b'), sportEventId: 'event-elsewhere' },
      ],
    });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.picks.map((row) => row.sportEventParticipantId)).toEqual(['sep-a']);
    expect(view.entries.find((row) => row.id === ENTRY_ID)?.pickCount).toBe(1);
  });
});

describe('SelectionService.previewLineup: a roster setup\'s pick screen before it is saved', () => {
  const TIERED_ONE_EACH = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 } as const;
  const BUDGET_TWO = { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 } as const;

  const MEMBER = { isRootAdmin: false };

  /** The service, with the event priced against `salaryCap` (unpriced when null). */
  function previewSetup(salaryCap: number | null = 250) {
    return setup({ salaryCap });
  }

  it('groups the field by the unsaved tiered rules and marks the trial picks, a full lineup when each tier holds its pick', async () => {
    const { service } = previewSetup();

    const preview = await service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: TIERED_ONE_EACH, sportEventParticipantIds: ['sep-a', 'sep-d'] });

    expect(preview.rosterSize).toBe(2);
    expect(preview.selectionGroups.map((group) => [group.groupName, group.picksFromGroup])).toEqual([['Tier 1', 1], ['Tier 2', 1]]);
    expect(preview.selectionGroups.flatMap((group) => group.participants.filter((row) => row.isSelected).map((row) => row.sportEventParticipantId)))
      .toEqual(['sep-a', 'sep-d']);
    expect(preview.pickCount).toBe(2);
    expect(preview.isComplete).toBe(true);
    expect(preview.lineupSummary).toBeNull();
  });

  it('sends no salary on a tiered setup\'s preview rows, though the event is priced (#3450)', async () => {
    const { service } = previewSetup(250);

    const preview = await service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: TIERED_ONE_EACH, sportEventParticipantIds: [] });

    expect(preview.selectionGroups.flatMap((group) => group.participants).every((row) => row.price === undefined)).toBe(true);
  });

  it('sends each golfer\'s salary on a budget setup\'s preview rows', async () => {
    const { service } = previewSetup(250);

    const preview = await service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: BUDGET_TWO, sportEventParticipantIds: [] });

    expect(preview.selectionGroups.flatMap((group) => group.participants).map((row) => row.price)).toEqual(expect.arrayContaining([100, 90, 80, 40]));
  });

  it('calls a tiered lineup incomplete while a tier is short, even with the roster\'s number of picks', async () => {
    const { service } = previewSetup();

    const preview = await service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: TIERED_ONE_EACH, sportEventParticipantIds: ['sep-a', 'sep-b'] });

    expect(preview.isComplete).toBe(false);
  });

  it('shows the screen a member first sees when nothing is tapped: every row unselected, nothing complete', async () => {
    const { service } = previewSetup();

    const preview = await service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: TIERED_ONE_EACH, sportEventParticipantIds: [] });

    expect(preview.selectionGroups.flatMap((group) => group.participants).every((row) => !row.isSelected)).toBe(true);
    expect(preview.selectionGroups.flatMap((group) => group.participants).filter((row) => row.isAvailable).map((row) => row.sportEventParticipantId).sort()).toEqual(['sep-a', 'sep-b', 'sep-c', 'sep-d']);
    expect(preview.isComplete).toBe(false);
  });

  it('sums a budget setup\'s trial picks against the event\'s salary cap', async () => {
    const { service } = previewSetup(250);

    const preview = await service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: BUDGET_TWO, sportEventParticipantIds: ['sep-a', 'sep-b'] });

    expect(preview.rosterSize).toBe(2);
    expect(preview.lineupSummary).toMatchObject({ salaryCap: 250, spent: 190, remaining: 60, isOverBudget: false, openSlots: 0 });
    expect(preview.isComplete).toBe(true);
  });

  it('calls a budget lineup over the cap incomplete, as a member could not submit it', async () => {
    const { service } = previewSetup(150);

    const preview = await service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: BUDGET_TWO, sportEventParticipantIds: ['sep-a', 'sep-b'] });

    expect(preview.lineupSummary).toMatchObject({ isOverBudget: true, remaining: -40 });
    expect(preview.isComplete).toBe(false);
  });

  it('refuses a budget setup on an event never priced with 409 CONTEST_EVENT_NOT_PRICED', async () => {
    const { service } = previewSetup(null);

    await expect(service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: BUDGET_TWO, sportEventParticipantIds: [] }))
      .rejects.toMatchObject({ code: 'CONTEST_EVENT_NOT_PRICED', });
  });

  it('answers 404 SPORT_EVENT_NOT_FOUND for an unknown event', async () => {
    const { service, setEvents } = previewSetup();
    setEvents([]);

    await expect(service.previewLineup({ viewer: MEMBER, sportEventId: 'missing', rules: TIERED_ONE_EACH, sportEventParticipantIds: [] }))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND', });
  });

  it('answers 422 PARTICIPANT_NOT_IN_EVENT for a trial pick outside the event\'s field', async () => {
    const { service } = previewSetup();

    await expect(service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: TIERED_ONE_EACH, sportEventParticipantIds: ['sep-elsewhere'] }))
      .rejects.toMatchObject({ code: 'PARTICIPANT_NOT_IN_EVENT', });
  });

  const tap = (rules: typeof TIERED_ONE_EACH | typeof BUDGET_TWO, standing: string[], change: string) => previewSetup().service
    .previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules, sportEventParticipantIds: standing, change });

  it.each([
    { does: 'adds a tapped row to a tier with room', rules: TIERED_ONE_EACH, standing: ['sep-a'], change: 'sep-d', stands: ['sep-a', 'sep-d'] },
    { does: 'drops a tapped row it already holds', rules: TIERED_ONE_EACH, standing: ['sep-a', 'sep-d'], change: 'sep-a', stands: ['sep-d'] },
    { does: 'swaps the pick out of a full tier, as an entry\'s tap does', rules: TIERED_ONE_EACH, standing: ['sep-a', 'sep-d'], change: 'sep-b', stands: ['sep-d', 'sep-b'] },
    { does: 'takes no one new onto a full budget roster', rules: BUDGET_TWO, standing: ['sep-a', 'sep-b'], change: 'sep-c', stands: ['sep-a', 'sep-b'] },
  ])('$does', async ({ rules, standing, change, stands }) => {
    const preview = await tap(rules, standing, change);

    expect(preview.sportEventParticipantIds).toEqual(stands);
    expect(preview.pickCount).toBe(stands.length);
  });

  const TIERED_TWO_EACH = { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 2 } as const;

  it('swaps the newest pick out of a full tier of two, the newest by tap and not by its place in the field', async () => {
    const { service } = setup({ tierGroups: [{ ...TIER_GROUPS[0], participants: ['a', 'b', 'c'].map((letter, index) => ({ sportEventParticipantId: `sep-${letter}`, participantId: `p-${letter}`, tierOrderIndex: index + 1, price: 100 })) }] });

    const preview = await service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: TIERED_TWO_EACH, sportEventParticipantIds: ['sep-b', 'sep-a'], change: 'sep-c' });

    expect(preview.sportEventParticipantIds).toEqual(['sep-b', 'sep-c']);
  });

  it('changes nothing on a tap of a withdrawn row, and still drops a held one that has since withdrawn', async () => {
    const { service } = setup({ field: FIELD.map((row) => (row.id === 'sep-a' ? { ...row, status: SportEventParticipantStatus.WITHDRAWN } : row)) });
    const after = (standing: string[]) => service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: TIERED_ONE_EACH, sportEventParticipantIds: standing, change: 'sep-a' });

    expect((await after(['sep-d'])).sportEventParticipantIds).toEqual(['sep-d']);
    expect((await after(['sep-a', 'sep-d'])).sportEventParticipantIds).toEqual(['sep-d']);
  });

  it('answers 422 PARTICIPANT_NOT_IN_EVENT for a tapped row outside the event\'s field', async () => {
    await expect(tap(TIERED_ONE_EACH, [], 'sep-elsewhere')).rejects.toMatchObject({ code: 'PARTICIPANT_NOT_IN_EVENT' });
  });

  it('reads no contest and writes no pick, draw or status', async () => {
    const { service, deps, changeEntryPick, recordDraw, writeStatus } = previewSetup();

    await service.previewLineup({ viewer: MEMBER, sportEventId: EVENT_ID, rules: TIERED_ONE_EACH, sportEventParticipantIds: ['sep-a'] });

    expect(deps.contests.findWithDrawById).not.toHaveBeenCalled();
    expect(changeEntryPick).not.toHaveBeenCalled();
    expect(recordDraw).not.toHaveBeenCalled();
    expect(writeStatus).not.toHaveBeenCalled();
  });
});

describe('SelectionService — what follows an entry that moves status, from the domain event map (#1969, #3114)', () => {
  const COMPLETE = [pick('pick-a', 'p-a', 'sep-a'), pick('pick-d', 'p-d', 'sep-d')];
  const ONE_PER_TIER = { rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 } };
  const submit = { contestId: CONTEST_ID, entryId: ENTRY_ID, contestSeasonSlotId: ENTRY_SLOT_ID, actorUserId: OWNER_USER_ID };

  it('writes no job and wakes nothing with a submitted lineup, since a read computes the contest\'s board (#3114)', async () => {
    const { service, writtenJobs, wakes } = setup({ configuration: ONE_PER_TIER, picks: COMPLETE });

    await service.submitEntry(submit);
    await service.submitEntry(submit);

    expect(writtenJobs).toEqual([]);
    expect(wakes).not.toHaveBeenCalled();
  });

  it('writes no rebuild and wakes nothing for a submit the lineup refuses', async () => {
    const { service, writtenJobs, wakes } = setup({ configuration: ONE_PER_TIER, picks: [COMPLETE[0]] });

    await expect(service.submitEntry(submit)).rejects.toMatchObject({ code: 'ENTRY_LINEUP_INCOMPLETE' });

    expect(writtenJobs).toEqual([]);
    expect(wakes).not.toHaveBeenCalled();
  });

  it('writes no job with a pick change that sends a submitted lineup back to draft, nor with one that keeps it submitted (#3114)', async () => {
    const kept = setup({ configuration: ONE_PER_TIER, picks: COMPLETE, entries: [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED')] });
    await kept.pickChanges.selectPick(pickChange({ sportEventParticipantId: 'sep-c' }));
    expect(kept.writtenJobs).toEqual([]);
    expect(kept.wakes).not.toHaveBeenCalled();

    const reopened = setup({ configuration: ONE_PER_TIER, picks: COMPLETE, entries: [entry(ENTRY_ID, SQUAD_ID, 'Entry', 'SUBMITTED')] });
    await reopened.pickChanges.unselectPick(pickChange({ sportEventParticipantId: 'sep-a' }));
    expect(reopened.writtenJobs).toEqual([]);
    expect(reopened.wakes).not.toHaveBeenCalled();
  });

  it('writes only the receipts job with a random draw, though it submits every entry (#3114)', async () => {
    const { service, writtenJobs } = setup({
      contest: { contestType: ContestType.RANDOM_DRAW },
      configuration: { rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 1 } },
      entries: [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-2')],
    });

    await service.runDraw({ contestId: CONTEST_ID, actorUserId: 'user-commissioner' });

    expect(writtenJobs).toEqual([expect.objectContaining({ type: BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS })]);
  });
});

describe('SelectionService pick window: the contest\'s covered slots, not its event\'s start (#2615)', () => {
  // A knockout whose play-in is one slot of the event: the event went under way at the play-in,
  // while the round the contest starts at is days away.
  const PLAY_IN_UNDER_WAY = { ...eventStarting(new Date('2026-03-17T23:00:00.000Z')), status: SportEventStatus.IN_PROGRESS } as SportEvent;
  const roundOf64 = (status: SeasonSlotStatus, startsAt = new Date('2099-03-19T16:00:00.000Z')) => ({
    coveredSlots: [buildCoveredSlot({
      seasonSlotId: 'season-slot-round-64',
      slotDefinitionId: 'def-round-64',
      sportEventId: EVENT_ID,
      status,
      startsAt,
    })],
  });

  it('takes a pick and a submit on a contest whose first covered round is still to start while the event is under way at its play-in', async () => {
    const { service, pickChanges, addPick } = setup({ contest: roundOf64(SeasonSlotStatus.SCHEDULED), sportEvent: PLAY_IN_UNDER_WAY });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });
    await pickChanges.selectPick(pickChange());

    expect(view.acceptsPicks).toBe(true);
    expect(addPick).toHaveBeenCalledTimes(1);
  });

  it('[late-data] locks picks once the contest\'s first covered round reaches its posted start, though the feed still calls it scheduled (#3010)', async () => {
    const { service, pickChanges } = setup({ contest: roundOf64(SeasonSlotStatus.SCHEDULED, new Date('2026-03-19T16:00:00.000Z')), sportEvent: PLAY_IN_UNDER_WAY });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });

    expect(view.acceptsPicks).toBe(false);
    await expect(pickChanges.selectPick(pickChange())).rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED' });
  });

  it('still takes picks on a first covered round the feed calls under way before its posted start (#3010)', async () => {
    const { service, pickChanges, addPick } = setup({ contest: roundOf64(SeasonSlotStatus.IN_PROGRESS), sportEvent: PLAY_IN_UNDER_WAY });

    const view = await service.getSelectionState({ contestId: CONTEST_ID, actorUserId: OWNER_USER_ID });
    await pickChanges.selectPick(pickChange());

    expect(view.acceptsPicks).toBe(true);
    expect(addPick).toHaveBeenCalledTimes(1);
  });

  it('runs a sweepstakes draw while the event is under way at its play-in and the covered round is still to start', async () => {
    const { service, recordDraw } = setup({
      contest: withTypeDefinition({ ...roundOf64(SeasonSlotStatus.SCHEDULED), contestType: ContestType.RANDOM_DRAW }),
      configuration: { rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 1 } },
      entries: [entry(ENTRY_ID, SQUAD_ID), entry(OTHER_ENTRY_ID, 'squad-2')],
      sportEvent: PLAY_IN_UNDER_WAY,
    });

    await service.runDraw({ contestId: CONTEST_ID, actorUserId: 'user-commissioner' });

    expect(recordDraw).toHaveBeenCalledTimes(1);
  });
});
