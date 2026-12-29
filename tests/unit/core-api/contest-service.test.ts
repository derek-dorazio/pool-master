import { gameReadersOver, inMemoryMatchReads, noGames } from '../../support/in-memory-match-reads';
import { EventGamesReader } from '../../../packages/core-api/src/modules/events/event-games-reader';
import { NO_BRACKET_SEATS } from '../../support/no-bracket-seats';
import { NO_POLLS } from '../../support/week-polls';
import { sportPlay } from '../../support/sport-play';
import { legacyMatch, squaresGameOf } from '../../support/match-sides';
import { slotOfRound } from '../../support/round-slots';
import type { ContestEntryCreateLimits } from '@poolmaster/shared/db';
import * as SharedDomainEnums from '@poolmaster/contract';
import {
  ContestService,
  ContestNotFoundError,

  type ContestServiceDeps,
  type ComputedLeaderboard,
  type EntrySubmittedReceiptInput,
} from '../../../packages/core-api/src/modules/contests/service';
import type { ParticipantValuationView } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import type {
  ContestConfigurationRepository,
  ContestRepository,
  ContestEntryRepository,
  ContestEntrySlotStandingResult,
  LeagueMembershipRepository,
  SquadMembershipRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import { SquadStatus,
  ContestStatus,
  LeagueMembershipStatus,
  LeaguePlan,
  LeagueRole,
  MatchStatus,
  ContestType,
  Sport,
  SeasonSlotStatus,
  SlotKind,
  SportEventStatus,
  SquadMembershipStatus,
  TeamIconKey,
  type Contest,
  type ContestConfiguration,
  type SportEvent,
  type SportEventRoundMatchResults,
  TierSetKind,
  EmailSubjectKind,
} from '@poolmaster/shared/domain';
import { buildContest, buildCoveredSlot, buildMembership, buildUser, buildSportEvent } from '../../factories';
import {
  fakeContestConfigurationRepo,
  fakeContestEntryPickRepo,
  fakeContestEntryRepo,
  fakeContestEntrySlotStandingRepo,
  fakeContestEntryStandingRepo,
  fakeContestRepo,
  fakeLeagueMembershipRepo,
  fakeLeagueRepo,
  fakeSportEventRepo,
  fakeSquadMembershipRepo,
  fakeSquadRepo,
  fakeUserRepo,
  statusSourceOf,
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';
import { CORRECT_PICK_SCORING, TEST_SCORING } from '../../support/scoring-fixtures';
import { fakeLogger } from '../../support/fake-logger';
import { InMemoryLeaderboardStore } from '../../../packages/core-api/src/modules/contests/leaderboard-cache';
import { LeaderboardKind } from '@poolmaster/contract';
import { DEFAULT_BOARD } from '../../../packages/core-api/src/modules/contests/leaderboard-kinds';
import type { MailDeliveryProvider } from '../../../packages/core-api/src/modules/email/mail-delivery';
import { expectDefined } from '../../support/expect-defined';
import { takenKeyError } from '../../support/unique-key-taken';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { deliverQueuedEmail, emailServiceOver } from '../../support/email-service';
import { platinumEntitlements } from '../../support/plan-entitlements';
import { contestEntriesCap } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { fieldReads } from '../../support/field-reads';
import { golfRound, golfStanding } from '../../support/golf-rounds';
import { GameSideStatus, type ParticipantStandingStatus } from '../../../packages/shared/domain';
import { stubInstance } from '../../support/stub-instance';
import { EmailService } from '../../../packages/core-api/src/modules/email';
import { z } from 'zod';
import { sportEventRowOf } from '../../support/sport-event-reads';
import { flatMyEntries } from '../../support/my-entries';
import { scoreOfText } from '../../support/score-text';

function createMockContestRepo(overrides: Partial<ContestRepository> = {}): ContestRepository {
  return fakeContestRepo({
    ...overrides,
  });
}

function createMockContestConfigurationRepo(
  overrides: Partial<ContestConfigurationRepository> = {},
): ContestConfigurationRepository {
  return fakeContestConfigurationRepo({
    // Every contest is written with its configuration (#2626): unlimited entries unless a test says.
    findForEditByContest: jest.fn().mockResolvedValue({
      id: 'config-1', contestId: 'contest-1', templateId: 'template-1', tiebreaker: null, scoring: TEST_SCORING,
      rules: { contestType: SharedDomainEnums.ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
      maxEntriesPerSquad: null, createdAt: new Date(), updatedAt: new Date(),
    }),
    ...overrides,
  });
}

function createMockMembershipRepo(
  overrides: Partial<LeagueMembershipRepository> = {},
): LeagueMembershipRepository {
  return fakeLeagueMembershipRepo({
    create: jest.fn().mockResolvedValue(buildMembership()),
    ...overrides,
  });
}

const DEFAULT_ENTRY_WITH_SQUAD = {
  id: 'entry-1',
  contestId: 'contest-1',
  squadId: 'squad-1',
  entryNumber: 1,
  name: "Derek's Squad 1",
  slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' as const }],
  tiebreakerValue: undefined,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  squadName: "Derek's Squad",
};

/** An event's one covered slot, the contest's row for it named after the event (#2016). */
/** A live contest's covered slot locked on this day, so its picks are revealed (#3706). */
const LOCKED_BEFORE_THE_TEST = new Date('2026-01-01T12:00:00.000Z');

/** The contest's covered slot on the event, locked at `locksAt` (none yet by default). */
function coveredSlotOfEvent(sportEventId: string, locksAt: Date | null = null) {
  return { ...buildCoveredSlot({ sportEventId, locksAt }), contestSeasonSlotId: `slot-of-${sportEventId}` };
}

function createMockEntryRepo(overrides: Partial<ContestEntryRepository> = {}): ContestEntryRepository {
  return fakeContestEntryRepo({
    findByIdWithSquad: jest.fn().mockResolvedValue(DEFAULT_ENTRY_WITH_SQUAD),
    findByContestWithSquad: jest.fn().mockResolvedValue([DEFAULT_ENTRY_WITH_SQUAD]),
    findSummariesListedTo: jest.fn().mockResolvedValue([{ id: 'entry-1', name: "Derek's Squad 1", squadId: 'squad-1', squadName: "Derek's Squad", hasEntered: true }]),
    create: mockFn<ContestEntryRepository['create']>(async ({ contestSeasonSlotIds, tiebreakerValue: _tiebreaker, nameOf, ...input }) => ({
      status: 'created',
      entry: {
        ...input,
        entryNumber: 1,
        name: nameOf(1),
        slots: contestSeasonSlotIds.map((contestSeasonSlotId) => ({ contestSeasonSlotId, status: 'DRAFT' as const })),
        id: 'entry-1',
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      },
    })),
    edit: mockFn<ContestEntryRepository['edit']>(async (id, { tiebreakerValue, ...updates }) => ({
      id,
      contestId: 'contest-1',
      squadId: 'squad-1',
      entryNumber: 1,
      name: 'Ace Squad Entry 1',
      // The adapter keeps a roster entry's tiebreaker on its one slot row (#2016).
      slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED', ...(tiebreakerValue !== undefined && tiebreakerValue !== null && { tiebreakerValue }) }],
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
      ...updates,
    })),
    ...overrides,
  });
}

function createMockSquadRepo(overrides: Partial<SquadRepository> = {}): SquadRepository {
  return fakeSquadRepo({
    findById: jest.fn().mockResolvedValue({
      id: 'squad-1',
      leagueId: 'league-1',
      createdBy: 'user-1',
      name: "Derek's Squad",
      iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
      status: SquadStatus.ACTIVE,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    }),
    create: jest.fn().mockResolvedValue({
      id: 'squad-1',
      leagueId: 'league-1',
      createdBy: 'user-1',
      name: "Derek's Squad",
      iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
      status: SquadStatus.ACTIVE,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    }),
    ...overrides,
  });
}

function createMockSquadMembershipRepo(
  overrides: Partial<SquadMembershipRepository> = {},
): SquadMembershipRepository {
  return fakeSquadMembershipRepo({
    create: jest.fn().mockResolvedValue({
      id: 'squad-membership-1',
      squadId: 'squad-1',
      leagueId: 'league-1',
      userId: 'user-1',
      status: SquadMembershipStatus.ACTIVE,
      joinedAt: new Date('2026-01-01'),
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    }),
    ...overrides,
  });
}

/** The default contest event: a golf event already under way, so a live contest's picks are revealed. */
const STARTED_EVENT = {
  id: 'event-1',
  name: 'The Masters',
  sportLeagueId: 'pga-tour',
  sport: Sport.GOLF,
  ...sportPlay(Sport.GOLF),
  status: SportEventStatus.IN_PROGRESS,
  startDate: new Date('2026-01-01T12:00:00.000Z'),
  slotDefinitions: [] as SportEvent['slotDefinitions'],
} as SportEvent;

/** The two game readers over these matches, the pick windows' reads of them spied on. */
function watchedGames(matches: readonly SportEventRoundMatchResults[]) {
  const readers = gameReadersOver(inMemoryMatchReads(async () => matches));
  return { readers, gameLocks: jest.spyOn(readers.eventGames, 'gameLocks'), gameTimes: jest.spyOn(readers.eventGames, 'gameTimes'), slotsWithMatchupsKnown: jest.spyOn(readers.eventGames, 'slotsWithMatchupsKnown') };
}

/**
 * A ContestService on port fakes. The defaults stand in for an event with a loaded field, a
 * user who can be emailed, and a league; a test passes the ports its behaviour depends on.
 */
function buildService(deps: Partial<ContestServiceDeps> = {}): ContestService {
  return new ContestService({
    now: () => new Date(),
    seats: NO_BRACKET_SEATS,
    polls: NO_POLLS,
    compositeTotals: { findCompositeTotals: async () => [] },
    fieldGames: { findFieldRounds: async () => [] },
    ...noGames(),
    contests: createMockContestRepo(),
    configurations: createMockContestConfigurationRepo(),
    entries: createMockEntryRepo(),
    expansions: { findHighestBands: async () => new Map() },
    picks: fakeContestEntryPickRepo(),
    predictions: { findByEntriesAndEvent: jest.fn().mockResolvedValue([]), findByEntriesAndEvents: jest.fn().mockResolvedValue([]), findInSeasonSlots: jest.fn().mockResolvedValue([]), findMissedInSettledSlots: jest.fn().mockResolvedValue([]) },
    participants: { findByIds: jest.fn().mockResolvedValue([]) },
    fieldRows: { findByIds: jest.fn().mockResolvedValue([]) },
    standings: fakeContestEntryStandingRepo(),
    slotStandings: fakeContestEntrySlotStandingRepo(),
    memberships: createMockMembershipRepo(),
    squads: createMockSquadRepo(),
    squadMemberships: createMockSquadMembershipRepo(),
    leagues: fakeLeagueRepo({
      findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Big Dawgs', leagueCode: 'BIGDAWGS' }),
    }),
    planEntitlements: platinumEntitlements(),
    users: fakeUserRepo({
      findById: jest.fn().mockResolvedValue(buildUser({ id: 'user-1', firstName: 'Derek', lastName: 'Dorazio' })),
    }),
    sportEvents: fakeSportEventRepo({
      findContestEvents: jest.fn().mockImplementation(async (ids: readonly string[]) => (ids.includes(STARTED_EVENT.id) ? [STARTED_EVENT] : [])),
      findRowsByIds: jest.fn().mockImplementation(async (ids: readonly string[]) => (ids.includes(STARTED_EVENT.id) ? [sportEventRowOf(STARTED_EVENT)] : [])),
      findNoticeEvents: jest.fn().mockImplementation(async (ids: readonly string[]) => (ids.includes(STARTED_EVENT.id) ? [{ ...STARTED_EVENT, sportLeagueName: 'PGA Tour' }] : [])),
      countParticipants: jest.fn().mockImplementation(async (ids: readonly string[]) => new Map(ids.map((id) => [id, 1]))),
    }),
    eventField: fieldReads(jest.fn().mockResolvedValue([])),
    tiers: { tierSetSlots: jest.fn().mockResolvedValue(new Map()), pickValuesForSportEvents: jest.fn().mockResolvedValue(new Map()) },
    // A fake key read reports newer results each time (repo-fakes), so with no late board sent every read computes.
    leaderboardStore: new InMemoryLeaderboardStore<ComputedLeaderboard>(100),
    leaderboardCacheMaxStaleMs: 0,
    contestStatusCache: new ReadCache(0),
    ...deps,
  });
}

const ACTIVE_SQUAD_MEMBERSHIP = {
  id: 'squad-membership-1',
  squadId: 'squad-1',
  leagueId: 'league-1',
  userId: 'user-1',
  status: SquadMembershipStatus.ACTIVE,
  joinedAt: new Date('2026-01-01'),
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};

const RECEIPT_USER = buildUser({
  id: 'user-1',
  email: 'derek@example.com',
  firstName: 'Derek',
  lastName: 'Dorazio',
  username: 'derek',
});

/** The squad's entry before the tiebreaker is saved. */
const UNSUBMITTED_ENTRY = {
  id: 'entry-1',
  contestId: 'contest-1',
  squadId: 'squad-1',
  entryNumber: 1,
  name: "Derek's Squad 1",
  slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' as const }],
  tiebreakerValue: undefined,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};

/** The same entry once the tiebreaker is saved, as the receipt reads it. */
function submittedEntry(tiebreakerValue?: number) {
  return {
    ...DEFAULT_ENTRY_WITH_SQUAD,
    // A roster entry's tiebreaker and submit time sit on its one slot row (#2016, #2600).
    slots: [{ ...DEFAULT_ENTRY_WITH_SQUAD.slots[0], submittedAt: new Date('2026-01-02T12:00:00.000Z'), tiebreakerValue }],
  };
}

/** A pick with its golfer, as `ContestEntryPickRepository.findByEntriesWithParticipant` returns it. */
function buildReceiptPick(
  id: string,
  sportEventParticipantId: string,
  participantId: string,
  participantName: string,
  pickedAt: string,
) {
  return {
    id,
    entryId: 'entry-1',
    sportEventId: 'event-1',
    sportEventParticipantId,
    isAutoPicked: false,
    pickedAt: new Date(pickedAt),
    createdAt: new Date(pickedAt),
    updatedAt: new Date(pickedAt),
    participant: {
      participantId,
      participantName,
      status: 'ACTIVE' as const,
    },
  };
}

/** An effective valuation as `SportEventTierService` resolves one: untiered and unpriced unless given. */
function receiptValuation(
  sportEventParticipantId: string,
  overrides: { tierNumber?: number; price?: number } = {},
): ParticipantValuationView {
  return {
    sportEventParticipantId,
    participantId: `participant-of-${sportEventParticipantId}`,
    tierId: null,
    tierKey: null,
    tierNumber: overrides.tierNumber ?? null,
    tierOrderIndex: null,
    price: overrides.price ?? null,
  };
}

/** A contest configuration holding the given typed rules. */
function receiptConfiguration(rules: NonNullable<ContestConfiguration['rules']>): ContestConfiguration {
  return {
    id: 'configuration-1',
    contestId: 'contest-1',
    rules,
  } as ContestConfiguration;
}

/**
 * What the selection room hands the receipt for entry-1 in event-1, as its submit left it: the
 * contest, the event, no configuration, no valuations and the squad's one owner, unless given.
 */
function receiptInput(contest: Contest, overrides: Partial<EntrySubmittedReceiptInput> = {}): EntrySubmittedReceiptInput {
  return {
    contest,
    sportEventId: STARTED_EVENT.id,
    configuration: null,
    salaryCap: null,
    valuations: [],
    squadMemberships: [ACTIVE_SQUAD_MEMBERSHIP],
    contestSeasonSlotId: 'slot-of-event-1',
    entries: [submittedEntry()],
    picks: [],
    ...overrides,
  };
}

/** A golf contest's configuration whose tiebreaker is the winning score to par, from -30 to 10. */
const GOLF_TIEBREAKER_CONFIGURATION: ContestConfiguration = {
  id: 'config-1',
  contestId: 'contest-1',
  templateId: 'template-1',
  coverageMode: SharedDomainEnums.TemplateCoverageMode.ONE_SLOT,
  tiebreaker: { kind: SharedDomainEnums.TiebreakerKind.WINNING_SCORE_TO_PAR, min: -30, max: 10 },
  scoring: TEST_SCORING,
  rules: { contestType: SharedDomainEnums.ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};

/** One golfer as the shown event's field returns them. */
function buildGolfFieldView(input: {
  id: string;
  participantName: string;
  eventScoreToPar: number;
  eventStrokes: number;
  status: string;
  rounds?: Array<{
    round: number;
    strokes: number;
    scoreToPar: number;
    thru: number | null;
    status: string;
  }>;
}) {
  return {
    entry: {
      id: input.id,
      participantId: `participant-${input.id}`,
      status: 'ACTIVE' as const,
      ranking: undefined,
      oddsToWin: undefined,
      seedNumber: undefined,
      sportEventId: 'event-1',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    participant: {
      id: `participant-${input.id}`,
      name: input.participantName,
      shortName: undefined,
      sportId: 'golf',
      participantType: 'INDIVIDUAL',
      status: 'ACTIVE',
      externalIds: {},
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    valuation: null,
    handValues: { tierOverrideId: null, priceOverrideId: null },
    standing: golfStanding({
      sportEventParticipantId: input.id,
      status: input.status as ParticipantStandingStatus,
      scoreToPar: input.eventScoreToPar,
      total: input.eventStrokes,
    }),
    fieldResults: (input.rounds ?? []).map((round) => golfRound({
      roundNumber: round.round,
      strokes: round.strokes,
      scoreToPar: round.scoreToPar,
      thru: round.thru ?? undefined,
      status: round.status === 'IN_PROGRESS' ? null : GameSideStatus.FINISHED,
    })),
    affiliatedWithSportLeague: true,
  };
}

/** The board `event-…` shows (the contest's default one with none named), and the lineups kept beside it for opening a row. */
async function shownWithLineups(service: ContestService, sportEventId?: string) {
  const { board } = await service.getLeaderboard('contest-1', 'user-1', sportEventId);
  const { detail } = await service.keptBoardOf('contest-1', LeaderboardKind.ROSTER, sportEventId === undefined ? DEFAULT_BOARD : `slot-of-${sportEventId}`);
  return { board, detail, lineupOf: (entryId: string) => expectDefined(detail.lineupsByEntry.get(entryId)) };
}

function buildGolfLeaderboardPick(id: string, entryId: string, sportEventParticipantId: string) {
  return {
    id,
    entryId,
    sportEventId: 'event-1',
    sportEventParticipantId,
    pickedAt: new Date(`2026-05-30T12:00:0${id.slice(-1)}.000Z`),
    slot: undefined,
    tier: undefined,
    createdAt: new Date('2026-05-30T12:00:00.000Z'),
  };
}

describe('ContestService', () => {
  describe('deleteContest', () => {
    it('deletes a DRAFT contest', async () => {
      const contest = buildContest({ id: 'c-1', status: ContestStatus.DRAFT });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo(),
      });
      await service.deleteContest('c-1');
      expect(contestRepo.delete).toHaveBeenCalledWith('c-1');
    });

    it('throws when contest is ACTIVE', async () => {
      const contest = buildContest({ id: 'c-1', status: ContestStatus.ACTIVE });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo(),
      });
      await expect(service.deleteContest('c-1')).rejects.toThrow(
        'DRAFT status',
      );
    });
  });

  describe('getContest', () => {
    it.each([
      ['a member', LeagueRole.MEMBER, false],
      ['a commissioner', LeagueRole.COMMISSIONER, true],
    ] as const)('reads a draft contest as missing for anyone but its commissioners: %s finds it = %s', async (_who, role, found) => {
      const service = buildService({
        contests: createMockContestRepo({
          findWithSportById: jest.fn().mockResolvedValue(buildContest({ id: 'draft', status: ContestStatus.DRAFT })),
        }),
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ role })),
        }),
      });

      const result = await service.getContest('draft', { userId: 'user-1', isRootAdmin: false });

      expect(result !== null).toBe(found);
    });
  });

  describe('getContestStatus (#4095)', () => {
    const LOCK = new Date('2026-04-09T11:35:00.000Z');
    const member = { userId: 'user-1', isRootAdmin: false };
    const beforeLock = (seconds: number) => new Date(LOCK.getTime() - seconds * 1000);

    /** The service over one contest, keeping its status facts 30 seconds, with a clock the test moves. */
    function watched(contest: Contest, memberships = createMockMembershipRepo()) {
      const findStatusSourceById = jest.fn().mockImplementation(async () => statusSourceOf(contest));
      const findWithSportById = jest.fn().mockResolvedValue(contest);
      const clock = { now: beforeLock(600) };
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById, findStatusSourceById }),
        memberships,
        contestStatusCache: new ReadCache(30_000),
        now: () => clock.now,
      });
      return { service, clock, findStatusSourceById, findWithSportById };
    }
    const open = buildContest({ id: 'c-1', status: ContestStatus.OPEN, sportEventIds: ['event-1'], coveredSlots: [coveredSlotOfEvent('event-1', LOCK)] });

    it('reads the contest once for two viewers in the same half minute, and works out when to check again for each request, never keeping it', async () => {
      const { service, clock, findStatusSourceById } = watched(open);

      const first = await service.getContestStatus('c-1', member);
      clock.now = beforeLock(580);
      const second = await service.getContestStatus('c-1', { userId: 'user-2', isRootAdmin: false });

      expect(findStatusSourceById).toHaveBeenCalledTimes(1);
      expect([first, second].map((check) => [check?.answeredAt, check?.checkAgainAt])).toEqual([
        [beforeLock(600), beforeLock(570)],
        [beforeLock(580), beforeLock(550)],
      ]);
    });

    it('reads the contest again once half a minute has passed', async () => {
      const { service, clock, findStatusSourceById } = watched(open);

      await service.getContestStatus('c-1', member);
      clock.now = beforeLock(570);
      await service.getContestStatus('c-1', member);

      expect(findStatusSourceById).toHaveBeenCalledTimes(2);
    });

    it('answers a contest that went live within the kept half minute as live, with its new last change and no further check', async () => {
      const { service, clock, findWithSportById } = watched(open);
      const updatedAt = beforeLock(0);

      const before = await service.getContestStatus('c-1', member);
      clock.now = beforeLock(-1);
      findWithSportById.mockResolvedValue({ ...open, status: ContestStatus.ACTIVE, updatedAt });
      const after = await service.getContestStatus('c-1', member);

      expect(before).toMatchObject({ status: ContestStatus.OPEN, checkAgainAt: beforeLock(570) });
      expect(after).toMatchObject({ status: ContestStatus.ACTIVE, updatedAt, checkAgainAt: null });
    });

    it('answers a member a draft as missing even after its commissioner\'s check was kept', async () => {
      const findByLeagueAndUser = mockFn<LeagueMembershipRepository['findByLeagueAndUser']>(async (_leagueId, userId) => buildMembership({ role: userId === 'boss' ? LeagueRole.COMMISSIONER : LeagueRole.MEMBER }));
      const { service } = watched({ ...open, status: ContestStatus.DRAFT }, createMockMembershipRepo({ findByLeagueAndUser }));

      const asCommissioner = await service.getContestStatus('c-1', { userId: 'boss', isRootAdmin: false });
      const asMember = await service.getContestStatus('c-1', member);

      expect([asCommissioner?.status, asMember]).toEqual([ContestStatus.DRAFT, null]);
    });

    it('answers a contest that is not there as missing', async () => {
      await expect(buildService().getContestStatus('gone', member)).resolves.toBeNull();
    });

    it('answers a contest deleted while its status was being read as missing', async () => {
      const service = buildService({ contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(open), findStatusSourceById: jest.fn().mockResolvedValue(null) }) });

      await expect(service.getContestStatus('c-1', member)).resolves.toBeNull();
    });
  });

  describe('findTierSetSeasonSlots', () => {
    it('gives a tiered contest\'s events the Season slot of the first slot it covers holding a set, read from the contest\'s covered slots, and reads nothing for a pick\'em contest (#2044)', async () => {
      const tierSetSlots = jest.fn().mockResolvedValue(new Map([['event-1', { seasonSlotId: 'season-slot-r32' }]]));
      const service = buildService({ tiers: { tierSetSlots, pickValuesForSportEvents: jest.fn().mockResolvedValue(new Map()) } });

      const tiered = await service.findTierSetSeasonSlots(buildContest({ id: 'c-1', contestType: SharedDomainEnums.ContestType.TIERED, sportEventIds: ['event-1'], coveredSlotDefinitionIds: ['def-r32'] }));
      const pickEm = await service.findTierSetSeasonSlots(buildContest({ id: 'c-2', contestType: SharedDomainEnums.ContestType.PICK_EM, sportEventIds: ['event-1'] }));

      expect([tiered, pickEm]).toEqual([new Map([['event-1', 'season-slot-r32']]), new Map()]);
      expect(tierSetSlots.mock.calls).toEqual([[['event-1'], { coveredSlotDefinitionIds: ['def-r32'], setKind: TierSetKind.FIELD }]]);
    });
  });

  describe('findCurrentSlotIds', () => {
    it('gives each contest the covered slot its pages open on at the service\'s clock, its first not yet locked, and leaves out a contest that covers none (#2014, #3078)', () => {
      const now = new Date('2026-12-10T12:00:00.000Z');
      const service = buildService({ now: () => now });
      const weeks = [
        buildCoveredSlot({ seasonSlotId: 'week-14', sportEventId: 'event-14', status: SharedDomainEnums.SeasonSlotStatus.COMPLETED, locksAt: new Date('2026-12-03T18:00:00.000Z') }),
        // Its posted start is ahead, but its lock has passed: it is no longer the one being picked.
        buildCoveredSlot({ seasonSlotId: 'week-15', sportEventId: 'event-15', startsAt: new Date('2026-12-10T18:00:00.000Z'), locksAt: new Date('2026-12-10T11:00:00.000Z') }),
        buildCoveredSlot({ seasonSlotId: 'week-16', sportEventId: 'event-16', locksAt: new Date('2026-12-17T18:00:00.000Z') }),
      ];

      const current = service.findCurrentSlotIds([buildContest({ id: 'pickem', coveredSlots: weeks }), buildContest({ id: 'empty', coveredSlots: [] })]);

      expect(current).toEqual(new Map([['pickem', 'week-16']]));
    });
  });

  describe('findOpenPickSlots', () => {
    it('gives each live contest picked slot by slot the covered week taking picks now, from one read of the matchups of the weeks not closed yet, and none for a bracket or a contest with no week open', async () => {
      const now = new Date('2026-12-10T12:00:00.000Z');
      const week14Start = new Date('2026-12-06T18:00:00.000Z');
      const week15Start = new Date('2026-12-13T18:00:00.000Z');
      const weeks = [
        buildCoveredSlot({ seasonSlotId: 'week-14', slotDefinitionId: 'def-14', sportEventId: 'event-14', startsAt: week14Start, status: SharedDomainEnums.SeasonSlotStatus.COMPLETED }),
        buildCoveredSlot({ seasonSlotId: 'week-15', slotDefinitionId: 'def-15', sportEventId: 'event-15', startsAt: week15Start }),
      ];
      const game = (sportEventId: string, seasonSlotId: string) => legacyMatch({ id: `game-${seasonSlotId}`, sportEventId, status: MatchStatus.SCHEDULED, homeSportEventParticipantId: 'home', awaySportEventParticipantId: 'away', slot: { ...slotOfRound(1), seasonSlotId } });
      const { readers, slotsWithMatchupsKnown, gameLocks } = watchedGames([game('event-14', 'week-14'), game('event-15', 'week-15')]);
      const service = buildService({ ...readers, now: () => now });
      const eventOf = (id: string, startDate: Date, definitionId: string, status: SharedDomainEnums.SportEventStatus) => ({
        id, status, startDate, slotDefinitions: [{ id: definitionId, matchFormat: SharedDomainEnums.MatchFormat.HEAD_TO_HEAD }],
      });
      const eventsById = new Map<string, unknown>([
        ['event-14', eventOf('event-14', week14Start, 'def-14', SharedDomainEnums.SportEventStatus.COMPLETED)],
        ['event-15', eventOf('event-15', week15Start, 'def-15', SharedDomainEnums.SportEventStatus.SCHEDULED)],
      ]) as Parameters<typeof service.findOpenPickSlots>[1];
      const survivor = buildContest({ id: 'survivor', contestType: ContestType.SURVIVOR, status: ContestStatus.ACTIVE, sportEventIds: ['event-14', 'event-15'], coveredSlots: weeks });
      const weekOnly = buildContest({ id: 'week-14-only', contestType: ContestType.PICK_EM, status: ContestStatus.ACTIVE, sportEventIds: ['event-14'], coveredSlots: [weeks[0]] });
      const bracket = buildContest({ id: 'bracket', contestType: ContestType.BRACKET, status: ContestStatus.ACTIVE, sportEventIds: ['event-15'], coveredSlots: [weeks[1]] });

      const open = await service.findOpenPickSlots([survivor, weekOnly, bracket], eventsById);

      expect(open).toEqual(new Map([['survivor', weeks[1].contestSeasonSlotId]]));
      expect(slotsWithMatchupsKnown.mock.calls).toEqual([[['event-15'], ['week-15']]]);
      expect(gameLocks).not.toHaveBeenCalled();
    });

    it('names the first open covered slot of a live weekly contest from its windows, and none for an open contest, a bracket or a week with none open', () => {
      const service = buildService();
      const weeks = [buildCoveredSlot({ seasonSlotId: 'w1' }), buildCoveredSlot({ seasonSlotId: 'w2' }), buildCoveredSlot({ seasonSlotId: 'w3' })];
      const windows = new Map([[weeks[0].contestSeasonSlotId, { isOpen: false }], [weeks[1].contestSeasonSlotId, { isOpen: true }], [weeks[2].contestSeasonSlotId, { isOpen: true }]]);
      const of = (contestType: ContestType, status: ContestStatus) => service.openPickSlotOf(buildContest({ contestType, status, coveredSlots: weeks }), windows);

      expect(of(ContestType.SURVIVOR, ContestStatus.ACTIVE)).toBe(weeks[1].contestSeasonSlotId);
      expect(of(ContestType.SURVIVOR, ContestStatus.OPEN)).toBeNull();
      expect(of(ContestType.BRACKET, ContestStatus.ACTIVE)).toBeNull();
      expect(service.openPickSlotOf(buildContest({ contestType: ContestType.PICK_EM, status: ContestStatus.ACTIVE, coveredSlots: weeks }), new Map())).toBeNull();
    });

    it('leaves out a live weekly contest whose next week no event plays yet, or whose week has no games placed, and reads no games for one with no event at all', async () => {
      const { readers, slotsWithMatchupsKnown } = watchedGames([]);
      const service = buildService({ ...readers, now: () => new Date('2026-12-10T12:00:00.000Z') });
      const unplayed = buildCoveredSlot({ seasonSlotId: 'week-16', sportEventId: null });
      const noGames = buildCoveredSlot({ seasonSlotId: 'week-15', slotDefinitionId: 'def-15', sportEventId: 'event-15', startsAt: new Date('2026-12-13T18:00:00.000Z') });
      const event15 = { id: 'event-15', status: SharedDomainEnums.SportEventStatus.SCHEDULED, startDate: new Date('2026-12-13T18:00:00.000Z'), slotDefinitions: [{ id: 'def-15', matchFormat: SharedDomainEnums.MatchFormat.HEAD_TO_HEAD }] };
      const eventsById = new Map<string, unknown>([['event-15', event15]]) as Parameters<typeof service.findOpenPickSlots>[1];

      const open = await service.findOpenPickSlots([
        buildContest({ id: 'waiting', contestType: ContestType.SURVIVOR, status: ContestStatus.ACTIVE, sportEventIds: ['event-15'], coveredSlots: [noGames, unplayed] }),
      ], eventsById);
      const none = await service.findOpenPickSlots([
        buildContest({ id: 'eventless', contestType: ContestType.PICK_EM, status: ContestStatus.ACTIVE, sportEventIds: [], coveredSlots: [unplayed] }),
      ], new Map());

      expect([open, none]).toEqual([new Map(), new Map()]);
      expect(slotsWithMatchupsKnown.mock.calls).toEqual([[['event-15'], ['week-15']]]);
    });

    it('reads nothing when no listed contest is live and picked slot by slot', async () => {
      const { readers, slotsWithMatchupsKnown } = watchedGames([]);
      const service = buildService({ ...readers });

      const open = await service.findOpenPickSlots([buildContest({ id: 'open', contestType: ContestType.PICK_EM, status: ContestStatus.OPEN })], new Map());

      expect(open).toEqual(new Map());
      expect(slotsWithMatchupsKnown).not.toHaveBeenCalled();
    });
  });

  describe('findSlotPickWindows', () => {
    it('gives each covered week its own pick window from one ask of whether the matchups of the week not closed yet are known, with picking not over while a week is still to come (#2016)', async () => {
      const now = new Date('2026-12-10T12:00:00.000Z');
      const week14Start = new Date('2026-12-06T18:00:00.000Z');
      const week15Start = new Date('2026-12-13T18:00:00.000Z');
      const weeks = [
        buildCoveredSlot({ seasonSlotId: 'week-14', slotDefinitionId: 'def-14', sportEventId: 'event-14', startsAt: week14Start, status: SharedDomainEnums.SeasonSlotStatus.COMPLETED }),
        buildCoveredSlot({ seasonSlotId: 'week-15', slotDefinitionId: 'def-15', sportEventId: 'event-15', startsAt: week15Start }),
      ];
      const slotsWithMatchupsKnown = jest.fn().mockResolvedValue(new Set(['week-14', 'week-15']));
      const gameLocks = jest.fn();
      const service = buildService({ eventGames: stubInstance(EventGamesReader, { slotsWithMatchupsKnown, gameLocks }), now: () => now });
      const eventOf = (id: string, startDate: Date, definitionId: string, status: SharedDomainEnums.SportEventStatus) => ({
        id, status, startDate, slotDefinitions: [{ id: definitionId, matchFormat: SharedDomainEnums.MatchFormat.HEAD_TO_HEAD }],
      });
      const eventsById = new Map<string, unknown>([
        ['event-14', eventOf('event-14', week14Start, 'def-14', SharedDomainEnums.SportEventStatus.COMPLETED)],
        ['event-15', eventOf('event-15', week15Start, 'def-15', SharedDomainEnums.SportEventStatus.SCHEDULED)],
      ]) as Parameters<typeof service.findSlotPickWindows>[1];
      const contest = buildContest({ id: 'pickem', contestType: ContestType.PICK_EM, status: ContestStatus.ACTIVE, sportEventIds: ['event-14', 'event-15'], coveredSlots: weeks });

      const { pickWindows, isPickingOver } = await service.findSlotPickWindows(contest, eventsById);

      // Week 14 has closed, so its matchups decide nothing and are not asked about; and no Game's lock: the cutoff is no one Game's.
      expect(slotsWithMatchupsKnown.mock.calls).toEqual([[['event-15'], ['week-15']]]);
      expect(gameLocks).not.toHaveBeenCalled();
      expect(pickWindows).toEqual(new Map([
        [weeks[0].contestSeasonSlotId, { closesAt: week14Start, isOpen: false, isRevealed: true, hasClosed: true }],
        [weeks[1].contestSeasonSlotId, { closesAt: week15Start, isOpen: true, isRevealed: false, hasClosed: false }],
      ]));
      expect(isPickingOver).toBe(false);
    });

    it('says picking is not over in the last week while a later game of it can still be picked, then over once that game locks, asking of the week under way alone (#4110)', async () => {
      const [week14Lock, week15Lock, lastGame] = ['2026-12-06T18:00:00.000Z', '2026-12-13T18:00:00.000Z', '2026-12-14T01:20:00.000Z'].map((at) => new Date(at));
      const weeks = [
        buildCoveredSlot({ seasonSlotId: 'week-14', slotDefinitionId: 'def-14', sportEventId: 'event-14', startsAt: week14Lock, status: SharedDomainEnums.SeasonSlotStatus.COMPLETED }),
        buildCoveredSlot({ seasonSlotId: 'week-15', slotDefinitionId: 'def-15', sportEventId: 'event-15', startsAt: week15Lock }),
      ];
      const eventOf = (id: string, startDate: Date, definitionId: string, status: SharedDomainEnums.SportEventStatus) => buildSportEvent({
        id, sport: Sport.FOOTBALL, status, startDate,
        slotDefinitions: [{ id: definitionId, slotKind: SlotKind.WEEK, canEndTied: true, periods: null, matchFormat: SharedDomainEnums.MatchFormat.HEAD_TO_HEAD }],
      });
      const eventsById = new Map([
        ['event-14', eventOf('event-14', week14Lock, 'def-14', SharedDomainEnums.SportEventStatus.COMPLETED)],
        ['event-15', eventOf('event-15', week15Lock, 'def-15', SharedDomainEnums.SportEventStatus.IN_PROGRESS)],
      ]);
      const slotsStillToLock = jest.fn(async (_events: readonly string[], _slots: readonly string[], now: Date) => new Set(now < lastGame ? ['week-15'] : []));
      const contest = buildContest({ id: 'pickem', contestType: ContestType.PICK_EM, status: ContestStatus.ACTIVE, sportEventIds: ['event-14', 'event-15'], coveredSlots: weeks });
      const pickingOverAt = async (now: Date) => (await buildService({
        eventGames: stubInstance(EventGamesReader, { slotShapes: jest.fn().mockResolvedValue([]), gameLocks: jest.fn(), slotsStillToLock }), now: () => now,
      }).findSlotPickWindows(contest, eventsById)).isPickingOver;

      const before = new Date(lastGame.getTime() - 60_000);
      expect(await pickingOverAt(before)).toBe(false);
      expect(await pickingOverAt(lastGame)).toBe(true);
      expect(slotsStillToLock.mock.calls).toEqual([[['event-15'], ['week-15'], before], [['event-15'], ['week-15'], lastGame]]);
    });

    it('gives every round of a four-round bracket the contest\'s one window: open on the first round\'s matchups at Open, closed everywhere once the first game kicks off', async () => {
      const firstKickoff = new Date('2027-01-10T18:00:00.000Z');
      const definitions = ['def-wc', 'def-div', 'def-conf', 'def-sb'];
      const rounds = definitions.map((slotDefinitionId, index) => buildCoveredSlot({
        seasonSlotId: `round-${index + 1}`, slotDefinitionId, sportEventId: 'playoffs', startsAt: new Date(firstKickoff.getTime() + index * 7 * 24 * 60 * 60_000),
      }));
      const playoffs = buildSportEvent({
        id: 'playoffs', sport: Sport.FOOTBALL, status: SharedDomainEnums.SportEventStatus.SCHEDULED, startDate: firstKickoff,
        slotDefinitions: definitions.map((id) => ({ id, slotKind: SlotKind.FINAL, canEndTied: false, periods: null, matchFormat: SharedDomainEnums.MatchFormat.HEAD_TO_HEAD })),
      });
      const bracket = buildContest({ id: 'bracket', contestType: ContestType.BRACKET, status: ContestStatus.OPEN, sportEventIds: ['playoffs'], coveredSlots: rounds });
      // Only the first round's matchups are known; the second round's are never asked about.
      const slotsWithMatchupsKnown = jest.fn().mockResolvedValue(new Set(['round-1']));
      const windowsAt = async (now: Date) => buildService({
        eventGames: stubInstance(EventGamesReader, { slotsWithMatchupsKnown, gameLocks: jest.fn() }),
        now: () => now,
      }).findSlotPickWindows(bracket, new Map([['playoffs', playoffs]]));

      const atOpen = await windowsAt(new Date(firstKickoff.getTime() - 60 * 60_000));
      expect([...atOpen.pickWindows.values()]).toEqual(rounds.map(() => ({ closesAt: firstKickoff, isOpen: true, isRevealed: false, hasClosed: false })));
      expect(atOpen.isPickingOver).toBe(false);
      // A contest picked once asks for its first slot's matchups alone.
      expect(slotsWithMatchupsKnown.mock.calls).toEqual([[['playoffs'], ['round-1']]]);

      const afterKickoff = await windowsAt(new Date(firstKickoff.getTime() + 60_000));
      // Its one window has closed, so no matchup is asked for again.
      expect(slotsWithMatchupsKnown).toHaveBeenCalledTimes(1);
      expect([...afterKickoff.pickWindows.values()].map((window) => window.isOpen)).toEqual([false, false, false, false]);
      expect(afterKickoff.isPickingOver).toBe(true);
    });

    it('closes a squares contest\'s window at its one Game\'s lock, read by that Game\'s id alone', async () => {
      const lock = new Date('2027-02-14T23:30:00.000Z');
      const slot = buildCoveredSlot({ seasonSlotId: 'final', slotDefinitionId: 'def-final', sportEventId: 'title-game', startsAt: lock });
      const titleGame = buildSportEvent({
        id: 'title-game', sport: Sport.FOOTBALL, status: SharedDomainEnums.SportEventStatus.SCHEDULED, startDate: new Date('2027-02-01T00:00:00.000Z'),
        slotDefinitions: [{ id: 'def-final', slotKind: SlotKind.FINAL, canEndTied: false, periods: null, matchFormat: SharedDomainEnums.MatchFormat.HEAD_TO_HEAD }],
      });
      const squares = buildContest({ id: 'squares', contestType: ContestType.SQUARES, status: ContestStatus.OPEN, sportEventIds: ['title-game'], coveredSlots: [slot], squaresGame: squaresGameOf('final-1') });
      const gameLocks = jest.fn().mockResolvedValue([{ id: 'final-1-g1', sportEventId: 'title-game', locksAt: lock }]);
      const windowsAt = async (now: Date) => buildService({
        configurations: createMockContestConfigurationRepo({ findForEditByContest: jest.fn().mockResolvedValue({ contestId: 'squares', rules: { contestType: ContestType.SQUARES } }) }),
        eventGames: stubInstance(EventGamesReader, { slotsWithMatchupsKnown: jest.fn().mockResolvedValue(new Set(['final'])), gameLocks }),
        now: () => now,
      }).findSlotPickWindows(squares, new Map([['title-game', titleGame]]));

      const before = await windowsAt(new Date(lock.getTime() - 60_000));
      const after = await windowsAt(new Date(lock.getTime() + 60_000));

      expect([...before.pickWindows.values()].map((window) => [window.closesAt, window.isOpen])).toEqual([[lock, true]]);
      expect([...after.pickWindows.values()].map((window) => window.isOpen)).toEqual([false]);
      expect(gameLocks.mock.calls).toEqual([[['final-1-g1']], [['final-1-g1']]]);
    });

    it('gives a two-slot tiered contest one window, closing at its first slot\'s start', async () => {
      const firstStart = new Date('2027-04-08T12:00:00.000Z');
      const slots = [
        buildCoveredSlot({ seasonSlotId: 'round-1', slotDefinitionId: 'def-r1', sportEventId: 'masters', startsAt: firstStart }),
        buildCoveredSlot({ seasonSlotId: 'round-2', slotDefinitionId: 'def-r2', sportEventId: 'masters', startsAt: new Date(firstStart.getTime() + 24 * 60 * 60_000) }),
      ];
      const masters = buildSportEvent({
        id: 'masters', status: SharedDomainEnums.SportEventStatus.SCHEDULED, startDate: firstStart,
        slotDefinitions: ['def-r1', 'def-r2'].map((id) => ({ id, slotKind: SlotKind.TOURNAMENT, canEndTied: true, periods: null, matchFormat: SharedDomainEnums.MatchFormat.FIELD })),
      });
      const service = buildService({ eventGames: stubInstance(EventGamesReader, { slotsWithMatchupsKnown: jest.fn().mockResolvedValue(new Set()), gameLocks: jest.fn() }), now: () => new Date(firstStart.getTime() - 60_000) });

      const { pickWindows } = await service.findSlotPickWindows(
        buildContest({ id: 'tiered', contestType: ContestType.TIERED, status: ContestStatus.OPEN, sportEventIds: ['masters'], coveredSlots: slots }),
        new Map([['masters', masters]]),
      );

      expect([...pickWindows.values()]).toEqual([
        { closesAt: firstStart, isOpen: true, isRevealed: false, hasClosed: false },
        { closesAt: firstStart, isOpen: true, isRevealed: false, hasClosed: false },
      ]);
    });

    it('reads no games for a contest no event plays yet, and gives its slot no window', async () => {
      const slotsWithMatchupsKnown = jest.fn();
      const service = buildService({ eventGames: stubInstance(EventGamesReader, { slotsWithMatchupsKnown, gameLocks: jest.fn() }) });
      const slot = buildCoveredSlot({ seasonSlotId: 'wild-card', sportEventId: null });

      const { pickWindows } = await service.findSlotPickWindows(buildContest({ id: 'waiting', sportEventIds: [], coveredSlots: [slot] }), new Map());

      expect(slotsWithMatchupsKnown).not.toHaveBeenCalled();
      expect(pickWindows).toEqual(new Map([[slot.contestSeasonSlotId, { closesAt: null, isOpen: false, isRevealed: false, hasClosed: false }]]));
    });
  });

  it('gives a contest that covers nothing yet no lock, no start and no pick window, reading no Game, whatever kind of picks it takes', async () => {
    // A gameTimes, gameLocks or matchups read would throw: the stub holds none.
    const service = buildService({ eventGames: stubInstance(EventGamesReader, {}) });

    for (const contestType of [ContestType.TIERED, ContestType.BRACKET, ContestType.PICK_EM]) {
      const contest = buildContest({ id: 'uncovered', contestType, status: ContestStatus.OPEN, sportEventIds: [], coveredSlots: [] });

      expect(await service.findContestTimes([contest], new Map())).toEqual(new Map([['uncovered', { locksAt: null, startsAt: null }]]));
      expect((await service.findSlotPickWindows(contest, new Map())).pickWindows).toEqual(new Map());
    }
  });

  describe('listByLeague', () => {
    it('lists the current contests as of now by default (#1161)', async () => {
      const now = new Date('2026-06-10T12:00:00.000Z');
      const contestRepo = createMockContestRepo({
        findCurrentByLeague: jest.fn().mockResolvedValue([buildContest(), buildContest()]),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo(),
        now: () => now,
      });

      const result = await service.listByLeague('league-1', { userId: 'user-1', isRootAdmin: true });

      expect(result).toHaveLength(2);
      expect(contestRepo.findCurrentByLeague).toHaveBeenCalledWith('league-1', now);
    });

    it.each([
      ['a member', LeagueRole.MEMBER, false, ['open']],
      ['a commissioner', LeagueRole.COMMISSIONER, false, ['draft', 'open']],
      ['a root admin who is not a member', null, true, ['draft', 'open']],
    ] as const)('lists draft contests only to their commissioners: %s sees %j', async (_who, role, isRootAdmin, expected) => {
      const contestRepo = createMockContestRepo({
        findCurrentByLeague: jest.fn().mockResolvedValue([
          buildContest({ id: 'draft', status: ContestStatus.DRAFT }),
          buildContest({ id: 'open', contestType: 'PICK_EM', status: ContestStatus.OPEN }),
        ]),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(
            role === null ? null : buildMembership({ role }),
          ),
        }),
      });

      const result = await service.listByLeague('league-1', { userId: 'user-1', isRootAdmin });

      expect(result.map((contest) => contest.id)).toEqual(expected);
    });

    it('counts the listed contests\' submitted entries in one grouped read, never reading entries one contest at a time (#1161)', async () => {
      const entryRepo = createMockEntryRepo({
        countSubmittedByContests: jest.fn().mockResolvedValue(new Map([['contest-1', 2], ['contest-2', 1]])),
      });
      const service = buildService({
        contests: createMockContestRepo(),
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo(),
        entries: entryRepo,
      });

      const counts = await service.countEntriesByContest(['contest-1', 'contest-2']);

      expect(counts).toEqual(new Map([['contest-1', 2], ['contest-2', 1]]));
      expect(entryRepo.countSubmittedByContests).toHaveBeenCalledTimes(1);
      expect(entryRepo.findByContest).not.toHaveBeenCalled();
    });

    it('counts every entry the listed contests hold, drafts included, in one grouped read (#1781)', async () => {
      const entryRepo = createMockEntryRepo({ countByContests: jest.fn().mockResolvedValue(new Map([['contest-1', 10]])) });
      const service = buildService({ entries: entryRepo });

      await expect(service.countAllEntriesByContest(['contest-1'])).resolves.toEqual(new Map([['contest-1', 10]]));
      expect(entryRepo.countByContests).toHaveBeenCalledTimes(1);
    });

    it('gives each live contest its progress over its covered slots, counting games once for every one-slot pick\'em among them and never for a season or a roster contest (#1782, #2515)', async () => {
      const slotGamesPlayed = jest.fn().mockResolvedValue([
        { sportEventId: 'week-12', seasonSlotId: 'slot-12', games: 2, played: 1 },
        { sportEventId: 'week-13', seasonSlotId: 'slot-13', games: 2, played: 1 },
      ]);
      const service = buildService({ eventGames: stubInstance(EventGamesReader, { slotGamesPlayed }) });
      const week = (seasonSlotId: string, sportEventId: string, status: SeasonSlotStatus) => buildCoveredSlot({ seasonSlotId, sportEventId, status, slotKind: SlotKind.WEEK });
      const contests = [
        buildContest({ id: 'one-week', contestType: 'PICK_EM', status: 'ACTIVE', coveredSlots: [week('slot-12', 'week-12', SeasonSlotStatus.IN_PROGRESS)] }),
        buildContest({ id: 'other-week', contestType: 'PICK_EM', status: 'ACTIVE', coveredSlots: [week('slot-13', 'week-13', SeasonSlotStatus.IN_PROGRESS)] }),
        buildContest({ id: 'season', contestType: 'PICK_EM', status: 'ACTIVE', coveredSlots: [week('w1', 'w1', SeasonSlotStatus.COMPLETED), week('w2', 'w2', SeasonSlotStatus.IN_PROGRESS)] }),
        buildContest({ id: 'golf', status: 'ACTIVE', coveredSlots: [buildCoveredSlot({ sportEventId: 'masters', status: SeasonSlotStatus.IN_PROGRESS })] }),
        buildContest({ id: 'open', status: 'OPEN', coveredSlots: [week('slot-12', 'week-12', SeasonSlotStatus.SCHEDULED)] }),
      ];

      const progress = await service.findLiveProgress(contests);

      expect(progress).toEqual(new Map([
        ['one-week', { played: 1, total: 2, unit: 'GAMES' }],
        ['other-week', { played: 1, total: 2, unit: 'GAMES' }],
        ['season', { played: 1, total: 2, unit: 'WEEKS' }],
      ]));
      expect(slotGamesPlayed).toHaveBeenCalledTimes(1);
      expect(slotGamesPlayed).toHaveBeenCalledWith(['week-12', 'week-13'], ['slot-12', 'slot-13']);
    });

    it('counts no games when no listed contest counts them', async () => {
      const slotGamesPlayed = jest.fn();
      const service = buildService({ eventGames: stubInstance(EventGamesReader, { slotGamesPlayed }) });

      await expect(service.findLiveProgress([buildContest({ id: 'open', status: 'OPEN', coveredSlots: [buildCoveredSlot({ sportEventId: 'e1' })] })])).resolves.toEqual(new Map());
      expect(slotGamesPlayed).not.toHaveBeenCalled();
    });
  });

  describe('getContest', () => {
    it('returns the contest', async () => {
      const contest = buildContest({ id: 'c-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo(),
      });
      const result = await service.getContest('c-1');
      expect(expectDefined(result).id).toBe('c-1');
    });

    it('returns null for missing contest', async () => {
      const service = buildService({
        contests: createMockContestRepo(),
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo(),
      });
      const result = await service.getContest('missing');
      expect(result).toBeNull();
    });
  });

  describe('contest entries', () => {
    it('creates a real contest entry for the current league member', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([]),
      });
      const squadMembershipRepo = createMockSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({
          id: 'squad-membership-1',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date('2026-01-01'),
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        }),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: squadMembershipRepo,
        entries: entryRepo,
      });

      const result = await service.createEntry('contest-1', 'user-1');

      expect(result.id).toBe('entry-1');
      expect(entryRepo.create).toHaveBeenCalledWith(expect.objectContaining({
        contestId: 'contest-1',
        squadId: 'squad-1',
      }), expect.objectContaining({ entriesPerSquad: null }));
      // The repository numbers the entry under the contest's lock; the service names it from its number.
      expect(jest.mocked(entryRepo.create).mock.calls[0][0].nameOf(1)).toBe("Derek's Squad 1");
      // A Platinum league's contest takes 500 entries, or more once expanded past that.
      const limits: ContestEntryCreateLimits = jest.mocked(entryRepo.create).mock.calls[0][1];
      expect([limits.entriesPerContest(null), limits.entriesPerContest(200), limits.entriesPerContest(1000)]).toEqual([500, 500, 1000]);
    });

    it('refuses an entry in a DRAFT contest with CONTEST_ENTRY_LOCKED and writes nothing, until the commissioner opens it', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.DRAFT });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([]),
      });
      const service = buildService({
        contests: createMockContestRepo({
          findWithSportById: jest.fn().mockResolvedValue(contest),
        }),
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(
            buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' }),
          ),
        }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue({
            id: 'squad-membership-1',
            squadId: 'squad-1',
            leagueId: 'league-1',
            userId: 'user-1',
            status: SquadMembershipStatus.ACTIVE,
            joinedAt: new Date('2026-01-01'),
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          }),
        }),
        entries: entryRepo,
      });

      await expect(service.createEntry('contest-1', 'user-1'))
        .rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED' });
      expect(entryRepo.create).not.toHaveBeenCalled();
    });

    describe('when a random draw closes the contest while the write is on its way', () => {
      const activeSquadMembership = {
        id: 'squad-membership-1',
        squadId: 'squad-1',
        leagueId: 'league-1',
        userId: 'user-1',
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date('2026-01-01'),
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      };

      function serviceWithEntries(entries: ContestEntryRepository) {
        return buildService({
          contests: createMockContestRepo({
            findWithSportById: jest.fn().mockResolvedValue(
              buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN }),
            ),
          }),
          configurations: createMockContestConfigurationRepo(),
          memberships: createMockMembershipRepo({
            findByLeagueAndUser: jest.fn().mockResolvedValue(
              buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' }),
            ),
          }),
          squads: createMockSquadRepo(),
          squadMemberships: createMockSquadMembershipRepo({
            findByLeagueAndUser: jest.fn().mockResolvedValue(activeSquadMembership),
          }),
          entries,
        });
      }

      it('refuses the new entry with CONTEST_ENTRY_LOCKED when the repository finds the contest drawn', async () => {
        const service = serviceWithEntries(createMockEntryRepo({
          findByContestAndSquad: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockResolvedValue({ status: 'contestDrawn' }),
        }));

        await expect(service.createEntry('contest-1', 'user-1'))
          .rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED' });
      });

      it('refuses to leave with CONTEST_ENTRY_LOCKED when the repository finds the contest drawn', async () => {
        const service = serviceWithEntries(createMockEntryRepo({
          findByContestAndSquad: jest.fn().mockResolvedValue([{
            id: 'entry-1',
            contestId: 'contest-1',
            squadId: 'squad-1',
            entryNumber: 1,
            name: "Derek's Squad 1",
            status: 'DRAFT',
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          }]),
          delete: jest.fn().mockResolvedValue({ status: 'contestDrawn' }),
        }));

        await expect(service.withdrawEntry('contest-1', 'entry-1', 'user-1'))
          .rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED' });
      });
    });

    it('fails as a fault (a 500), writing no entry, when an active league member has no active team', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(null),
        }),
        entries: createMockEntryRepo(),
      });

      await expect(service.createEntry('contest-1', 'user-1')).rejects.toThrow(/with no active team/);
    });

    it('refuses with CONTEST_ENTRY_LIMIT_REACHED an entry the repository finds past the team\'s configured entry cap, handing it that cap', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const squadMembershipRepo = createMockSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({
          id: 'squad-membership-1',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date('2026-01-01'),
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        }),
      });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([
          {
            id: 'entry-1',
            contestId: 'contest-1',
            squadId: 'squad-1',
            entryNumber: 1,
            name: "Derek's Squad 1",
            slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          },
        ]),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo({
          findForEditByContest: jest.fn().mockResolvedValue({ maxEntriesPerSquad: 1 }),
        }),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: squadMembershipRepo,
        entries: entryRepo,
      });
      jest.mocked(entryRepo.create).mockResolvedValue({ status: 'squadLimitReached', entriesPerSquad: 1 });

      await expect(service.createEntry('contest-1', 'user-1')).rejects.toMatchObject({
        code: 'CONTEST_ENTRY_LIMIT_REACHED',
      });
      expect(entryRepo.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ entriesPerSquad: 1 }));
    });

    it('refuses with SQUAD_NOT_FOUND an entry whose team the repository finds deleted while the entry waited on it (#3532)', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const squadMembershipRepo = createMockSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({
          id: 'squad-membership-1',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date('2026-01-01'),
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        }),
      });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([
          {
            id: 'entry-1',
            contestId: 'contest-1',
            squadId: 'squad-1',
            entryNumber: 1,
            name: "Derek's Squad 1",
            slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          },
        ]),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo({
          findForEditByContest: jest.fn().mockResolvedValue({ maxEntriesPerSquad: 1 }),
        }),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: squadMembershipRepo,
        entries: entryRepo,
      });
      jest.mocked(entryRepo.create).mockResolvedValue({ status: 'squadGone' });

      await expect(service.createEntry('contest-1', 'user-1')).rejects.toMatchObject({
        code: 'SQUAD_NOT_FOUND',
      });
    });

    it.each([
      { name: 'counts none of its field', counts: new Map([['sport-event-1', 0]]) },
      { name: 'has no count for it', counts: new Map<string, number>() },
    ])('refuses a contest entry with CONTEST_ENTRY_FIELD_NOT_LOADED while the event field has not synced (the event $name)', async ({ counts }) => {
      const contest = buildContest({
        id: 'contest-1',
        leagueId: 'league-1',
        sportEventIds: ['sport-event-1'],
        status: ContestStatus.OPEN,
      });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const squadMembershipRepo = createMockSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({
          id: 'squad-membership-1',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date('2026-01-01'),
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        }),
      });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([]),
      });
      const sportEventRepo = fakeSportEventRepo({
        countParticipants: jest.fn().mockResolvedValue(counts),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: squadMembershipRepo,
        entries: entryRepo,
        sportEvents: sportEventRepo,
      });

      await expect(service.createEntry('contest-1', 'user-1')).rejects.toMatchObject({
        code: 'CONTEST_ENTRY_FIELD_NOT_LOADED',
        message: 'Contest entries are not available until the event participant field has loaded.',
      });
      expect(sportEventRepo.countParticipants).toHaveBeenCalledWith(['sport-event-1']);
      expect(entryRepo.create).not.toHaveBeenCalled();
    });

    it("hands the repository no team limit when the contest configuration is unlimited, answering the entry it numbered", async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const squadMembershipRepo = createMockSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({
          id: 'squad-membership-1',
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: SquadMembershipStatus.ACTIVE,
          joinedAt: new Date('2026-01-01'),
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        }),
      });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([
          {
            id: 'entry-1',
            contestId: 'contest-1',
            squadId: 'squad-1',
            entryNumber: 1,
            name: "Derek's Squad 1",
            slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          },
        ]),
      });
      entryRepo.findByIdWithSquad = jest.fn().mockResolvedValue({
        ...DEFAULT_ENTRY_WITH_SQUAD,
        id: 'entry-2',
        entryNumber: 2,
        name: "Derek's Squad 2",
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo({
          findForEditByContest: jest.fn().mockResolvedValue({
            rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
            maxEntriesPerSquad: null,
          }),
        }),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: squadMembershipRepo,
        entries: entryRepo,
      });

      await service.createEntry('contest-1', 'user-1');

      expect(entryRepo.create).toHaveBeenCalledWith(expect.objectContaining({
        contestId: 'contest-1',
        squadId: 'squad-1',
      }), expect.objectContaining({ entriesPerSquad: null }));
      expect(jest.mocked(entryRepo.create).mock.calls[0][0].nameOf(2)).toBe("Derek's Squad 2");
      // A Platinum league's contest takes 500 entries, or more once expanded past that.
      const limits: ContestEntryCreateLimits = jest.mocked(entryRepo.create).mock.calls[0][1];
      expect([limits.entriesPerContest(null), limits.entriesPerContest(200), limits.entriesPerContest(1000)]).toEqual([500, 500, 1000]);
    });

    it('lists the entries shown to the reader\'s squad, each as its id, its name and its team, reading no pick', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.DRAFT });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const entries = createMockEntryRepo();
      const picks = fakeContestEntryPickRepo({ findByEntriesWithParticipant: jest.fn() });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue({
            id: 'squad-membership-1',
            squadId: 'squad-1',
            leagueId: 'league-1',
            userId: 'user-1',
            status: SquadMembershipStatus.ACTIVE,
            joinedAt: new Date('2026-01-01'),
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          }),
        }),
        entries,
        picks,
      });

      const result = await service.listEntries('contest-1', 'user-1');

      expect(result).toEqual({
        entries: [{ id: 'entry-1', name: "Derek's Squad 1", squadId: 'squad-1', squadName: "Derek's Squad", hasEntered: true }],
        enteredTeamCount: 1,
        leagueTeamCount: 0,
      });
      expect(entries.findSummariesListedTo).toHaveBeenCalledWith('contest-1', 'squad-1');
      expect(picks.findByEntriesWithParticipant).not.toHaveBeenCalled();
    });

    it('counts a team as entered in a squares contest once it holds a box, though no entry there is submitted before the draw', async () => {
      const entries = createMockEntryRepo({
        findSummariesOnGrid: jest.fn().mockResolvedValue([
          { id: 'entry-1', name: 'No box yet', squadId: 'squad-1', squadName: 'Mine', hasEntered: false },
          { id: 'entry-2', name: 'One box', squadId: 'squad-2', squadName: 'Theirs', hasEntered: true },
        ]),
      });
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(buildContest({ id: 'contest-1', leagueId: 'league-1', contestType: ContestType.SQUARES, status: ContestStatus.OPEN })) }),
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' })) }),
        squads: createMockSquadRepo({ countActiveByLeague: jest.fn().mockResolvedValue(3) }),
        squadMemberships: createMockSquadMembershipRepo(),
        entries,
      });

      await expect(service.listEntries('contest-1', 'user-1')).resolves.toMatchObject({ enteredTeamCount: 1, leagueTeamCount: 3, entries: [{ id: 'entry-1' }, { id: 'entry-2' }] });
      expect(entries.findSummariesListedTo).not.toHaveBeenCalled();
    });

    it('places every entry of a live board with no score yet level, sharing 1st as "T1" with the level score, the one place every screen reads (#1768, #2632)', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', sportEventIds: ['event-1'], coveredSlots: [coveredSlotOfEvent('event-1', LOCKED_BEFORE_THE_TEST)], status: ContestStatus.ACTIVE });
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
        configurations: createMockContestConfigurationRepo({
          findForEditByContest: jest.fn().mockResolvedValue({ id: 'config-1', contestId: 'contest-1', rules: { countedScores: 2 }, scoring: TEST_SCORING }),
        }),
        memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' })) }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        entries: createMockEntryRepo({
          findByContestWithSquad: jest.fn().mockResolvedValue([
            { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-1', entryNumber: 1, name: 'First', squadId: 'squad-1', squadName: 'One' },
            { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-2', entryNumber: 2, name: 'Second', squadId: 'squad-2', squadName: 'Two' },
          ]),
        }),
        picks: fakeContestEntryPickRepo({
          findByEntriesAndEvents: jest.fn().mockResolvedValue([buildGolfLeaderboardPick('pick-1', 'entry-1', 'sep-1'), buildGolfLeaderboardPick('pick-2', 'entry-2', 'sep-2')]),
        }),
        // No golfer has a score yet.
        eventField: fieldReads(jest.fn().mockResolvedValue([])),
      });

      const { board } = await service.getLeaderboard('contest-1', 'user-1');

      expect(board.standsLevel).toBe(true);
      expect(board.entries.map((entry) => [entry.id, entry.position, entry.tied, entry.displayPosition, entry.totalText]))
        .toEqual([['entry-1', 1, true, 'T1', 'E'], ['entry-2', 1, true, 'T1', 'E']]);
    });

    it('lists a whole-Season entry\'s team the shown event\'s field holds no row for as out once that event is released, apart from the picks that score, the entry\'s total and place the same with it as without', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', sportEventIds: ['event-1'], coveredSlots: [coveredSlotOfEvent('event-1', LOCKED_BEFORE_THE_TEST)], status: ContestStatus.ACTIVE });
      const pickedAt = new Date('2026-05-30T12:00:00.000Z');
      const eliminated = { id: 'pick-9', entryId: 'entry-2', sportEventId: 'event-1', sportEventParticipantId: null, pickedAt, seasonTeam: { sportLeagueSeasonTeamId: 'season-team-9', participantId: 'team-9', participantName: 'Erie' } };
      const boardWith = async (picks: unknown[], event = STARTED_EVENT) => {
        const service = buildService({
          contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
          configurations: createMockContestConfigurationRepo({
            findForEditByContest: jest.fn().mockResolvedValue({ id: 'config-1', contestId: 'contest-1', rules: { countedScores: 2 }, scoring: TEST_SCORING }),
          }),
          memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' })) }),
          squads: createMockSquadRepo(),
          squadMemberships: createMockSquadMembershipRepo(),
          entries: createMockEntryRepo({
            findByContestWithSquad: jest.fn().mockResolvedValue([
              { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-1', entryNumber: 1, name: 'First', squadId: 'squad-1', squadName: 'One' },
              { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-2', entryNumber: 2, name: 'Second', squadId: 'squad-2', squadName: 'Two' },
            ]),
          }),
          picks: fakeContestEntryPickRepo({ findByEntriesAndEvents: jest.fn().mockResolvedValue(picks) }),
          sportEvents: fakeSportEventRepo({
            findContestEvents: jest.fn().mockResolvedValue([event]),
            countParticipants: jest.fn().mockResolvedValue(new Map([[event.id, 1]])),
          }),
          eventField: fieldReads(jest.fn().mockResolvedValue([])),
        });
        return shownWithLineups(service);
      };
      const totals = ({ board, lineupOf }: Awaited<ReturnType<typeof boardWith>>) => board.entries.map((entry) => [entry.id, entry.totalText, entry.position, entry.displayPosition, lineupOf(entry.id).picks.length]);

      const without = await boardWith([buildGolfLeaderboardPick('pick-1', 'entry-1', 'sep-1')]);
      const released = await boardWith([buildGolfLeaderboardPick('pick-1', 'entry-1', 'sep-1'), eliminated]);
      const draft = await boardWith([buildGolfLeaderboardPick('pick-1', 'entry-1', 'sep-1'), eliminated], { ...STARTED_EVENT, status: SharedDomainEnums.SportEventStatus.DRAFT });

      expect(released.board.entries.map((entry) => [entry.id, released.lineupOf(entry.id).picksOutsideField])).toEqual([
        ['entry-1', []],
        ['entry-2', [{ pickId: 'pick-9', participantId: 'team-9', participantName: 'Erie', isAlive: false }]],
      ]);
      expect(totals(released)).toEqual(totals(without));
      // While the event's field is not known whole, nobody reads out.
      expect(draft.board.entries.flatMap((entry) => draft.lineupOf(entry.id).picksOutsideField.map((pick) => pick.isAlive))).toEqual([true]);
    });

    it('narrows one kept board to the viewer\'s team for My entries and to matching entries for a search, each under its own tag (#3173, #3114)', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', sportEventIds: ['event-1'], coveredSlots: [coveredSlotOfEvent('event-1', LOCKED_BEFORE_THE_TEST)], status: ContestStatus.ACTIVE });
      const entries = jest.fn().mockResolvedValue([
        { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-1', entryNumber: 1, name: 'First', squadId: 'squad-1', squadName: 'One' },
        { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-2', entryNumber: 2, name: 'Second', squadId: 'squad-2', squadName: 'Two' },
      ]);
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
        configurations: createMockContestConfigurationRepo({
          findForEditByContest: jest.fn().mockResolvedValue({ id: 'config-1', contestId: 'contest-1', rules: { countedScores: 2 }, scoring: TEST_SCORING }),
        }),
        memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' })) }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue({ squadId: 'squad-2', status: SquadMembershipStatus.ACTIVE }),
        }),
        entries: createMockEntryRepo({ findByContestWithSquad: entries }),
        picks: fakeContestEntryPickRepo({
          findByEntriesAndEvents: jest.fn().mockResolvedValue([buildGolfLeaderboardPick('pick-1', 'entry-1', 'sep-1'), buildGolfLeaderboardPick('pick-2', 'entry-2', 'sep-2')]),
        }),
        eventField: fieldReads(jest.fn().mockResolvedValue([])),
      });

      const whole = await service.getLeaderboard('contest-1', 'user-1');
      const mine = await service.getLeaderboard('contest-1', 'user-1', undefined, { mine: true });
      const searched = await service.getLeaderboard('contest-1', 'user-1', undefined, { search: ' first ' });

      expect([whole, mine, searched].map(({ board }) => board.entries.map((entry) => entry.id))).toEqual([['entry-1', 'entry-2'], ['entry-2'], ['entry-1']]);
      expect(new Set([whole.etag, mine.etag, searched.etag]).size).toBe(3);
    });

    it('pool-master-eux.4: computes the Golf leaderboard from event standings instead of ContestEntry totals', async () => {
      const contest = buildContest({
        id: 'contest-1',
        leagueId: 'league-1',
        sportEventIds: ['event-1'],
        coveredSlots: [coveredSlotOfEvent('event-1', LOCKED_BEFORE_THE_TEST)],
        status: ContestStatus.ACTIVE,
      });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(
          buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' }),
        ),
      });
      const configurationRepo = createMockContestConfigurationRepo({
        findForEditByContest: jest.fn().mockResolvedValue({
          id: 'config-1',
          contestId: 'contest-1',
          rules: { countedScores: 2 },
          // Every configuration carries its scoring (#246, #2018); there is no golf fallback.
          scoring: TEST_SCORING,
        }),
      });
      const leaderboardField = jest.fn().mockResolvedValue([
        buildGolfFieldView({
          id: 'sep-1',
          participantName: 'Rory McIlroy',
          eventScoreToPar: -5,
          eventStrokes: 139,
          status: 'IN_PROGRESS',
          rounds: [
            { round: 1, strokes: 69, scoreToPar: -3, thru: null, status: 'COMPLETED' },
            { round: 2, strokes: 47, scoreToPar: -2, thru: 9, status: 'IN_PROGRESS' },
          ],
        }),
        buildGolfFieldView({
          id: 'sep-2',
          participantName: 'Scottie Scheffler',
          eventScoreToPar: -2,
          eventStrokes: 142,
          status: 'COMPLETE',
        }),
        buildGolfFieldView({
          id: 'sep-3',
          participantName: 'Jordan Spieth',
          eventScoreToPar: 1,
          eventStrokes: 145,
          status: 'COMPLETE',
        }),
        buildGolfFieldView({
          id: 'sep-4',
          participantName: 'Ludvig Aberg',
          eventScoreToPar: -7,
          eventStrokes: 137,
          status: 'COMPLETE',
        }),
      ]);
      const entryRepo = createMockEntryRepo({
        findByContestWithSquad: jest.fn().mockResolvedValue([
          {
            ...DEFAULT_ENTRY_WITH_SQUAD,
            id: 'entry-1',
            entryNumber: 1,
            name: 'Legacy Inflated Entry',
            squadId: 'squad-1',
            squadName: 'Ryans Gonna Win',
          },
          {
            ...DEFAULT_ENTRY_WITH_SQUAD,
            id: 'entry-2',
            entryNumber: 2,
            name: 'Live Standing Entry',
            squadId: 'squad-2',
            squadName: 'Lets Go Cam!',
          },
          {
            ...DEFAULT_ENTRY_WITH_SQUAD,
            id: 'entry-3',
            entryNumber: 3,
            name: 'Never Submitted Entry',
            squadId: 'squad-3',
            squadName: 'Still Drafting',
            slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'DRAFT' as const }],
          },
        ]),
      });
      const pickRepo = fakeContestEntryPickRepo({
        findByEntriesAndEvents: jest.fn().mockResolvedValue([
          buildGolfLeaderboardPick('pick-1', 'entry-1', 'sep-1'),
          buildGolfLeaderboardPick('pick-2', 'entry-1', 'sep-2'),
          buildGolfLeaderboardPick('pick-3', 'entry-1', 'sep-3'),
          buildGolfLeaderboardPick('pick-4', 'entry-2', 'sep-4'),
          buildGolfLeaderboardPick('pick-5', 'entry-2', 'sep-2'),
          buildGolfLeaderboardPick('pick-6', 'entry-2', 'sep-3'),
        ]),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: configurationRepo,
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        entries: entryRepo,
        picks: pickRepo,
        eventField: fieldReads(leaderboardField),
      });

      const { board: result, detail, lineupOf } = await shownWithLineups(service);

      expect(result.countingRule).toEqual({ type: 'BEST_N', count: 2, pickCount: null });
      expect(result.entries.map((entry) => [entry.id, scoreOfText(entry.totalText), entry.position])).toEqual([
        ['entry-2', -9, 1],
        ['entry-1', -7, 2],
      ]);
      expect(lineupOf('entry-2').picks.map((pick) => ({
        pickId: pick.pickId,
        isDropped: pick.isDropped,
      }))).toEqual([
        { pickId: 'pick-4', isDropped: false },
        { pickId: 'pick-5', isDropped: false },
        { pickId: 'pick-6', isDropped: true },
      ]);
      // The field's rounds are kept with the lineups, for a row's opening: strokes once complete, to par while in progress.
      expect(detail.field.get('sep-1')?.rounds.map((round) => round.golf?.scoreText)).toEqual(['69', '-2']);
      // The board is computed from the field as read now, not a copy kept for 30 seconds (#1435).
      expect(leaderboardField).toHaveBeenCalledWith('event-1');
    });

    it('ranks a Clutch Card\'s leaderboard by its players\' summed Game scores, shows each pick\'s points, Games and stat line, and sizes its lineup by the player set\'s tiers', async () => {
      const contest = buildContest({
        id: 'contest-1', leagueId: 'league-1', sportEventIds: ['event-1'], contestType: ContestType.CLUTCH_CARD,
        coveredSlots: [coveredSlotOfEvent('event-1', LOCKED_BEFORE_THE_TEST)], status: ContestStatus.ACTIVE,
      });
      const player = (id: string, name: string, tierId: string) => ({
        ...buildGolfFieldView({ id, participantName: name, eventScoreToPar: 0, eventStrokes: 0, status: 'COMPLETE' }),
        valuation: { sportEventSlotTierId: tierId },
      });
      const leaderboardPlayers = jest.fn().mockResolvedValue([player('sep-qb', 'Quinn Barr', 'tier-1'), player('sep-wr', 'Wes Rowe', 'tier-2'), player('sep-te', 'Ty Ellis', 'tier-2')]);
      const leaderboardField = jest.fn().mockResolvedValue([]);
      const findCompositeTotals = jest.fn().mockResolvedValue([
        { participantId: 'participant-sep-qb', total: 31, gameCount: 1, asOf: new Date('2027-01-10T23:00:00.000Z'), stats: [{ weight: { stat: 'PASSING_TOUCHDOWNS', points: 6, perUnits: 1 }, value: 3 }] },
        { participantId: 'participant-sep-wr', total: 18, gameCount: 1, asOf: new Date('2027-01-10T23:00:00.000Z'), stats: [{ weight: { stat: 'RECEPTIONS', points: 1, perUnits: 1 }, value: 6 }] },
      ]);
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
        configurations: createMockContestConfigurationRepo({
          findForEditByContest: jest.fn().mockResolvedValue({
            id: 'config-1', contestId: 'contest-1',
            rules: { contestType: 'CLUTCH_CARD', picksPerTier: 1, countedScores: 2 },
            scoring: { scoringDefinition: 'COMPOSITE_TOTAL', settings: {} },
          }),
        }),
        memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' })) }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        entries: createMockEntryRepo({
          findByContestWithSquad: jest.fn().mockResolvedValue([
            { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-1', entryNumber: 1, name: 'Tight End', squadId: 'squad-1', squadName: 'One' },
            { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-2', entryNumber: 2, name: 'Quarterback', squadId: 'squad-2', squadName: 'Two' },
          ]),
        }),
        picks: fakeContestEntryPickRepo({
          findByEntriesAndEvents: jest.fn().mockResolvedValue([
            buildGolfLeaderboardPick('pick-1', 'entry-1', 'sep-wr'),
            buildGolfLeaderboardPick('pick-2', 'entry-1', 'sep-te'),
            buildGolfLeaderboardPick('pick-3', 'entry-2', 'sep-qb'),
            buildGolfLeaderboardPick('pick-4', 'entry-2', 'sep-wr'),
          ]),
        }),
        eventField: fieldReads(leaderboardField, leaderboardPlayers),
        compositeTotals: { findCompositeTotals },
      });

      await service.getLeaderboard('contest-1', 'user-1');
      // One read of the slot's box score totals scores the whole board.
      expect(findCompositeTotals).toHaveBeenCalledTimes(1);
      const { board, lineupOf } = await shownWithLineups(service);

      expect(board.countingRule).toEqual({ type: 'BEST_N', count: 2, pickCount: 2 });
      expect(board.entries.map((entry) => [entry.id, scoreOfText(entry.totalText), entry.position])).toEqual([['entry-2', 49, 1], ['entry-1', 18, 2]]);
      expect(lineupOf('entry-2').picks.map((pick) => [pick.pickId, pick.totalText, pick.detail])).toEqual([
        ['pick-3', '31', { scoringDefinition: 'COMPOSITE_TOTAL', gameCount: 1, stats: [{ stat: 'PASSING_TOUCHDOWNS', value: 3, points: 18 }] }],
        ['pick-4', '18', { scoringDefinition: 'COMPOSITE_TOTAL', gameCount: 1, stats: [{ stat: 'RECEPTIONS', value: 6, points: 6 }] }],
      ]);
      expect(lineupOf('entry-1').picks.find((pick) => pick.pickId === 'pick-2')).toMatchObject({ totalText: null, detail: { gameCount: 0, stats: [] } });
      expect(leaderboardPlayers).toHaveBeenCalledWith('event-1', [contest.coveredSlots[0]?.seasonSlotId]);
      expect(leaderboardField).not.toHaveBeenCalled();
    });

    it('renames a team-owned contest entry while the contest is still open', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([
          {
            id: 'entry-1',
            contestId: 'contest-1',
            squadId: 'squad-1',
            entryNumber: 1,
            name: "Derek's Squad 1",
            slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          },
          {
            id: 'entry-2',
            contestId: 'contest-1',
            squadId: 'squad-1',
            entryNumber: 2,
            name: "Derek's Squad 2",
            slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          },
        ]),
        edit: mockFn<ContestEntryRepository['edit']>(async (id, updates) => ({
          id,
          contestId: 'contest-1',
          squadId: 'squad-1',
          entryNumber: id === 'entry-1' ? 1 : 2,
          name: updates.name ?? "Derek's Squad 1",
          slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-02'),
        })),
      });
      entryRepo.findByIdWithSquad = jest.fn().mockResolvedValue({
        ...DEFAULT_ENTRY_WITH_SQUAD,
        name: 'Renamed Entry',
        updatedAt: new Date('2026-01-02'),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue({
            id: 'squad-membership-1',
            squadId: 'squad-1',
            leagueId: 'league-1',
            userId: 'user-1',
            status: SquadMembershipStatus.ACTIVE,
            joinedAt: new Date('2026-01-01'),
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          }),
        }),
        entries: entryRepo,
      });

      const result = await service.updateEntry('contest-1', 'entry-1', 'user-1', {
        name: '  Renamed Entry  ',
      });

      expect(entryRepo.edit).toHaveBeenCalledWith('entry-1', { name: 'Renamed Entry' });
      expect(result.name).toBe('Renamed Entry');
    });

    it('rejects renaming a contest entry to a name another of the team\'s entries holds with CONTEST_ENTRY_NAME_DUPLICATE, from the repository\'s taken name key', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([
          {
            id: 'entry-1',
            contestId: 'contest-1',
            squadId: 'squad-1',
            entryNumber: 1,
            name: "Derek's Squad 1",
            slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
            tiebreakerValue: null,
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          },
          {
            id: 'entry-2',
            contestId: 'contest-1',
            squadId: 'squad-1',
            entryNumber: 2,
            name: 'Second Bullet',
            slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
            tiebreakerValue: null,
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          },
        ]),
        edit: jest.fn().mockRejectedValue(await takenKeyError(UniqueKey.CONTEST_ENTRY_NAME)),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue({
            id: 'squad-membership-1',
            squadId: 'squad-1',
            leagueId: 'league-1',
            userId: 'user-1',
            status: SquadMembershipStatus.ACTIVE,
            joinedAt: new Date('2026-01-01'),
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          }),
        }),
        entries: entryRepo,
      });

      await expect(service.updateEntry('contest-1', 'entry-1', 'user-1', {
        name: ' second bullet ',
      })).rejects.toMatchObject({
        code: 'CONTEST_ENTRY_NAME_DUPLICATE',
      });
      expect(entryRepo.edit).toHaveBeenCalledWith('entry-1', { name: 'second bullet' });
    });

    it('rejects renaming a contest entry once the contest is live', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.ACTIVE });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo(),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue({
            id: 'squad-membership-1',
            squadId: 'squad-1',
            leagueId: 'league-1',
            userId: 'user-1',
            status: SquadMembershipStatus.ACTIVE,
            joinedAt: new Date('2026-01-01'),
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          }),
        }),
        entries: createMockEntryRepo(),
      });

      await expect(service.updateEntry('contest-1', 'entry-1', 'user-1', {
        name: 'Renamed Entry',
      })).rejects.toMatchObject({
        code: 'CONTEST_ENTRY_LOCKED',
      });
    });

    it('updates the contest-entry tiebreaker prediction without renaming the entry', async () => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN, coveredSlots: [coveredSlotOfEvent('event-1')] });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const contestRepo = createMockContestRepo({
        findWithSportById: jest.fn().mockResolvedValue(contest),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
      });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([
          {
            id: 'entry-1',
            contestId: 'contest-1',
            squadId: 'squad-1',
            entryNumber: 1,
            name: "Derek's Squad 1",
            slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
            tiebreakerValue: null,
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-01'),
          },
        ]),
      });
      entryRepo.findByIdWithSquad = jest.fn().mockResolvedValue({
        ...submittedEntry(-12),
        updatedAt: new Date('2026-01-02'),
      });
      const service = buildService({
        contests: contestRepo,
        configurations: createMockContestConfigurationRepo({ findForEditByContest: jest.fn().mockResolvedValue(GOLF_TIEBREAKER_CONFIGURATION) }),
        memberships: membershipRepo,
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(ACTIVE_SQUAD_MEMBERSHIP),
        }),
        entries: entryRepo,
      });

      const result = await service.updateEntry('contest-1', 'entry-1', 'user-1', {
        tiebreakerValue: -12,
      });

      expect(entryRepo.edit).toHaveBeenCalledWith('entry-1', { tiebreakerValue: -12 });
      expect(result.tiebreakerValue).toBe(-12);
    });

    it.each([
      ['a guess below the contest tiebreaker\'s range', GOLF_TIEBREAKER_CONFIGURATION, -31, 'CONTEST_TIEBREAKER_OUT_OF_RANGE'],
      ['a guess above the contest tiebreaker\'s range', GOLF_TIEBREAKER_CONFIGURATION, 11, 'CONTEST_TIEBREAKER_OUT_OF_RANGE'],
      ['a guess in a contest with no tiebreaker', { ...GOLF_TIEBREAKER_CONFIGURATION, tiebreaker: null }, -12, 'CONTEST_TIEBREAKER_NOT_TAKEN'],
    ])('refuses %s and saves nothing', async (_case, configuration, tiebreakerValue, code) => {
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN, coveredSlots: [coveredSlotOfEvent('event-1')] });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([{
          id: 'entry-1',
          contestId: 'contest-1',
          squadId: 'squad-1',
          entryNumber: 1,
          name: "Derek's Squad 1",
          slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'SUBMITTED' }],
          tiebreakerValue: null,
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        }]),
      });
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
        configurations: createMockContestConfigurationRepo({ findForEditByContest: jest.fn().mockResolvedValue(configuration) }),
        memberships: createMockMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' })),
        }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(ACTIVE_SQUAD_MEMBERSHIP),
        }),
        entries: entryRepo,
      });

      await expect(service.updateEntry('contest-1', 'entry-1', 'user-1', { tiebreakerValue })).rejects.toMatchObject({ code });
      expect(entryRepo.edit).not.toHaveBeenCalled();
    });

    it('sends the Entry submitted confirmation with each tier\'s golfer, the tiebreaker and a link to the entry', async () => {
      const picks = fakeContestEntryPickRepo();
      const contest = buildContest({
        id: 'contest-1',
        leagueId: 'league-1',
        sportEventIds: ['event-1'],
        coveredSlots: [coveredSlotOfEvent('event-1')],
        name: 'Masters Pick 2',
        status: ContestStatus.OPEN,
      });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
      };
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
        leagues: fakeLeagueRepo({
          findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Mathworks', leagueCode: 'MATHWORKS', plan: LeaguePlan.PLATINUM }),
        }),
        users: fakeUserRepo({ findByIds: jest.fn().mockResolvedValue([RECEIPT_USER]) }),
        memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(membership) }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(ACTIVE_SQUAD_MEMBERSHIP),
          findBySquad: jest.fn().mockResolvedValue([ACTIVE_SQUAD_MEMBERSHIP]),
        }),
        entries: createMockEntryRepo({
          findByContestAndSquad: jest.fn().mockResolvedValue([UNSUBMITTED_ENTRY]),
        }),
        picks,
        email: emailServiceOver(mailDelivery),
        appBaseUrl: 'https://app.primetimecommissioner.com',
      });

      // The event's effective tiers and the entry's picks, as the selection room already holds them.
      await service.sendEntrySubmittedEmails(receiptInput(contest, {
        entries: [submittedEntry(-12)],
        configuration: GOLF_TIEBREAKER_CONFIGURATION,
        valuations: [
          receiptValuation('sport-event-participant-1', { tierNumber: 1 }),
          receiptValuation('sport-event-participant-2', { tierNumber: 2 }),
        ],
        picks: [
          buildReceiptPick('pick-1', 'sport-event-participant-1', 'participant-1', 'Rory McIlroy', '2026-01-01T12:00:00.000Z'),
          buildReceiptPick('pick-2', 'sport-event-participant-2', 'participant-2', 'Tommy Fleetwood', '2026-01-01T12:01:00.000Z'),
        ],
      }));

      // The receipt reads no picks of its own (#1254).
      expect(picks.findByEntriesWithParticipant).not.toHaveBeenCalled();
      await deliverQueuedEmail();
      expect(mailDelivery.send).toHaveBeenCalledTimes(1);
      expect(mailDelivery.send).toHaveBeenCalledWith(expect.objectContaining({
        to: 'derek@example.com',
        subject: 'Entry submitted: Masters Pick 2',
        metadata: {
          templateKey: 'CONTEST_ENTRY_COMPLETED',
          leagueId: 'league-1',
          contestId: 'contest-1',
          entryId: 'entry-1',
        },
      }), expect.any(AbortSignal));
      const sentMessage = mailDelivery.send.mock.calls[0][0];
      expect(sentMessage.text).toContain('Tier 1: Rory McIlroy');
      expect(sentMessage.text).toContain('Tier 2: Tommy Fleetwood');
      expect(sentMessage.text).toContain('Tiebreaker: -12');
      expect(sentMessage.text).toContain(
        'Review entry: https://app.primetimecommissioner.com/league/MATHWORKS/contests/contest-1/entries/entry-1',
      );
      expect(sentMessage.html).toContain('Primetime Commissioner');
    });

    it('adds the salary a budget lineup spent to its confirmation, and no tiebreaker line where the sport has none', async () => {
      const contest = buildContest({
        id: 'contest-1',
        leagueId: 'league-1',
        sportEventIds: ['event-1'],
        name: 'Daytona Budget',
        status: ContestStatus.OPEN,
      });
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
      };
      const service = buildService({
        sportEvents: fakeSportEventRepo({
          findNoticeEvents: jest.fn().mockResolvedValue([{ ...STARTED_EVENT, sportLeagueName: 'NASCAR Cup Series', sport: Sport.AUTO_RACING, ...sportPlay(Sport.AUTO_RACING) }]),
        }),
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
        leagues: fakeLeagueRepo({
          findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Mathworks', leagueCode: 'MATHWORKS', plan: LeaguePlan.PLATINUM }),
        }),
        users: fakeUserRepo({ findByIds: jest.fn().mockResolvedValue([RECEIPT_USER]) }),
        squadMemberships: createMockSquadMembershipRepo({
          findBySquad: jest.fn().mockResolvedValue([ACTIVE_SQUAD_MEMBERSHIP]),
        }),
        email: emailServiceOver(mailDelivery),
        appBaseUrl: 'https://app.primetimecommissioner.com',
      });

      await service.sendEntrySubmittedEmails(receiptInput(contest, {
        entries: [submittedEntry(150)],
        configuration: receiptConfiguration({
          contestType: SharedDomainEnums.ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2,
        }),
        // The cap the room read with the event's set (#2050), not the rules'.
        salaryCap: 50_000,
        valuations: [
          receiptValuation('sport-event-participant-1', { price: 26_000 }),
          receiptValuation('sport-event-participant-2', { price: 22_500 }),
        ],
        picks: [
          buildReceiptPick('pick-1', 'sport-event-participant-1', 'participant-1', 'Kyle Larson', '2026-01-01T12:00:00.000Z'),
          buildReceiptPick('pick-2', 'sport-event-participant-2', 'participant-2', 'Chase Elliott', '2026-01-01T12:01:00.000Z'),
        ],
      }));

      await deliverQueuedEmail();
      const sentMessage = mailDelivery.send.mock.calls[0][0];
      expect(sentMessage.text).toContain('- Salary: $48,500 of $50,000');
      expect(sentMessage.text).not.toContain('Tiebreaker');
    });

    it('sends a sweepstakes entry its dealt picks with no submit time and no tiebreaker line it never gave', async () => {
      const contest = buildContest({
        id: 'contest-1',
        leagueId: 'league-1',
        sportEventIds: ['event-1'],
        name: 'Masters Sweepstakes',
        status: ContestStatus.OPEN,
      });
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
      };
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
        leagues: fakeLeagueRepo({
          findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Mathworks', leagueCode: 'MATHWORKS', plan: LeaguePlan.PLATINUM }),
        }),
        users: fakeUserRepo({ findByIds: jest.fn().mockResolvedValue([RECEIPT_USER]) }),
        squadMemberships: createMockSquadMembershipRepo({
          findBySquad: jest.fn().mockResolvedValue([ACTIVE_SQUAD_MEMBERSHIP]),
        }),
        email: emailServiceOver(mailDelivery),
        appBaseUrl: 'https://app.primetimecommissioner.com',
      });

      await service.sendEntrySubmittedEmails(receiptInput(contest, {
        configuration: receiptConfiguration({
          contestType: SharedDomainEnums.ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 2,
        }),
        picks: [
          buildReceiptPick('pick-1', 'sport-event-participant-1', 'participant-1', 'Rory McIlroy', '2026-01-01T12:00:00.000Z'),
          buildReceiptPick('pick-2', 'sport-event-participant-2', 'participant-2', 'Tommy Fleetwood', '2026-01-01T12:01:00.000Z'),
        ],
      }));

      await deliverQueuedEmail();
      const sentMessage = mailDelivery.send.mock.calls[0][0];
      expect(sentMessage.subject).toBe('Your sweepstakes picks: Masters Sweepstakes');
      expect(sentMessage.text).toContain('- Pick 1: Rory McIlroy');
      expect(sentMessage.text).toContain('- Pick 2: Tommy Fleetwood');
      expect(sentMessage.text).not.toContain('Submitted:');
      expect(sentMessage.text).not.toContain('Tiebreaker');
    });

    it('sends a draw\'s every entry its own receipt to its own owners, reading the league and the owners once for all of them and no entries or picks', async () => {
      const contest = buildContest({
        id: 'contest-1',
        leagueId: 'league-1',
        sportEventIds: ['event-1'],
        name: 'Masters Sweepstakes',
        status: ContestStatus.OPEN,
      });
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
      };
      const otherOwner = buildUser({ id: 'user-2', email: 'olive@example.com', firstName: 'Olive', lastName: 'Owner', username: 'olive' });
      const users = fakeUserRepo({ findByIds: jest.fn().mockResolvedValue([RECEIPT_USER, otherOwner]) });
      const entries = createMockEntryRepo();
      const leagues = fakeLeagueRepo({
        findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Mathworks', leagueCode: 'MATHWORKS', plan: LeaguePlan.PLATINUM }),
      });
      const picks = fakeContestEntryPickRepo();
      const service = buildService({
        entries,
        leagues,
        picks,
        users,
        email: emailServiceOver(mailDelivery),
        appBaseUrl: 'https://app.primetimecommissioner.com',
      });

      await service.sendEntrySubmittedEmails(receiptInput(contest, {
        configuration: receiptConfiguration({
          contestType: SharedDomainEnums.ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 1,
        }),
        squadMemberships: [ACTIVE_SQUAD_MEMBERSHIP, { ...ACTIVE_SQUAD_MEMBERSHIP, id: 'squad-membership-2', squadId: 'squad-2', userId: 'user-2' }],
        entries: [
          submittedEntry(),
          { ...submittedEntry(), id: 'entry-2', squadId: 'squad-2', name: "Olive's Entry", squadName: "Olive's Squad" },
        ],
        picks: [
          buildReceiptPick('pick-1', 'sport-event-participant-1', 'participant-1', 'Rory McIlroy', '2026-01-01T12:00:00.000Z'),
          { ...buildReceiptPick('pick-2', 'sport-event-participant-2', 'participant-2', 'Tommy Fleetwood', '2026-01-01T12:00:00.000Z'), entryId: 'entry-2' },
        ],
      }));

      expect(entries.findByContestWithSquad).not.toHaveBeenCalled();
      expect(entries.findByIdWithSquad).not.toHaveBeenCalled();
      expect(leagues.findById).toHaveBeenCalledTimes(1);
      expect(users.findByIds).toHaveBeenCalledTimes(1);
      expect(users.findByIds).toHaveBeenCalledWith(['user-1', 'user-2']);
      expect(users.findById).not.toHaveBeenCalled();
      expect(picks.findByEntriesWithParticipant).not.toHaveBeenCalled();
      await deliverQueuedEmail();
      const sent = mailDelivery.send.mock.calls.map(([message]) => [message.to, message.text.includes('Rory McIlroy'), message.text.includes('Tommy Fleetwood')]);
      expect(sent).toEqual([
        ['derek@example.com', true, false],
        ['olive@example.com', false, true],
      ]);
    });

    it('resolves rather than throwing when confirmation delivery fails, so the submit it follows still succeeds', async () => {
      const contest = buildContest({
        id: 'contest-1',
        leagueId: 'league-1',
        name: 'Masters Pick 1',
        status: ContestStatus.OPEN,
      });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([UNSUBMITTED_ENTRY]),
        findByIdWithSquad: jest.fn().mockResolvedValue(submittedEntry(-12)),
      });
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: jest.fn().mockRejectedValue(new Error('SES rejected request')),
      };
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
        configurations: createMockContestConfigurationRepo(),
        leagues: fakeLeagueRepo({
          findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Mathworks', leagueCode: 'MATHWORKS', plan: LeaguePlan.PLATINUM }),
        }),
        users: fakeUserRepo({ findByIds: jest.fn().mockResolvedValue([RECEIPT_USER]) }),
        memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(membership) }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(ACTIVE_SQUAD_MEMBERSHIP),
          findBySquad: jest.fn().mockResolvedValue([ACTIVE_SQUAD_MEMBERSHIP]),
        }),
        entries: entryRepo,
        email: emailServiceOver(mailDelivery),
      });

      await expect(service.sendEntrySubmittedEmails(receiptInput(contest, {
        picks: [buildReceiptPick('pick-1', 'sport-event-participant-1', 'participant-1', 'Rory McIlroy', '2026-01-01T12:00:00.000Z')],
      }))).resolves.toBeUndefined();
      await deliverQueuedEmail();
      expect(mailDelivery.send).toHaveBeenCalledTimes(1);
      expect(entryRepo.edit).not.toHaveBeenCalled();
    });

    it('sends no confirmation when a complete entry\'s tiebreaker is saved: only submitting the entry sends it', async () => {
      const contest = buildContest({
        id: 'contest-1',
        leagueId: 'league-1',
        name: 'Masters Pick 1',
        status: ContestStatus.OPEN,
      });
      const membership = buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' });
      const entryRepo = createMockEntryRepo({
        findByContestAndSquad: jest.fn().mockResolvedValue([UNSUBMITTED_ENTRY]),
        findByIdWithSquad: jest.fn().mockResolvedValue(submittedEntry(-12)),
      });
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'ses', messageId: 'mail-1' })),
      };
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(contest) }),
        configurations: createMockContestConfigurationRepo({ findForEditByContest: jest.fn().mockResolvedValue(GOLF_TIEBREAKER_CONFIGURATION) }),
        leagues: fakeLeagueRepo({
          findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Mathworks', leagueCode: 'MATHWORKS', plan: LeaguePlan.PLATINUM }),
        }),
        users: fakeUserRepo({ findById: jest.fn().mockResolvedValue(RECEIPT_USER) }),
        memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(membership) }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(ACTIVE_SQUAD_MEMBERSHIP),
        }),
        entries: entryRepo,
        picks: fakeContestEntryPickRepo({
          findByEntriesWithParticipant: jest.fn().mockResolvedValue([
            buildReceiptPick('pick-1', 'sport-event-participant-1', 'participant-1', 'Rory McIlroy', '2026-01-01T12:00:00.000Z'),
          ]),
        }),
        email: emailServiceOver(mailDelivery),
      });

      await service.updateEntry('contest-1', 'entry-1', 'user-1', { tiebreakerValue: -12 });

      expect(entryRepo.edit).toHaveBeenCalledWith('entry-1', { tiebreakerValue: -12 });
      await deliverQueuedEmail();
      expect(mailDelivery.send).not.toHaveBeenCalled();
    });
  });

  describe('entry lineups (#3140)', () => {
    function lineupService(contestType: ContestType, pickValuesForSportEvents: jest.Mock) {
      return buildService({
        contests: createMockContestRepo({
          findWithSportById: jest.fn().mockResolvedValue(buildContest({ id: 'contest-1', leagueId: 'league-1', contestType, sportEventIds: ['event-1'], coveredSlotDefinitionIds: ['def-1'], status: ContestStatus.ACTIVE })),
        }),
        configurations: createMockContestConfigurationRepo(),
        memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership()) }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(ACTIVE_SQUAD_MEMBERSHIP) }),
        entries: createMockEntryRepo({
          findByIdWithSquad: jest.fn().mockResolvedValue(DEFAULT_ENTRY_WITH_SQUAD),
        }),
        picks: fakeContestEntryPickRepo({
          findByEntriesWithParticipant: jest.fn().mockResolvedValue([
            buildReceiptPick('pick-1', 'sep-1', 'participant-1', 'Rory McIlroy', '2026-05-01T00:00:00.000Z'),
            buildReceiptPick('pick-2', 'sep-2', 'participant-2', 'Scottie Scheffler', '2026-05-01T00:00:00.000Z'),
          ]),
        }),
        tiers: { tierSetSlots: jest.fn().mockResolvedValue(new Map()), pickValuesForSportEvents },
      });
    }

    it('gives an entry\'s picks their tiers from the set the contest picks from, tier 1 first, in one read of the set', async () => {
      const pickValuesForSportEvents = jest.fn().mockResolvedValue(new Map([['event-1', {
        salaryCap: null,
        byRowId: new Map([['sep-1', { tierNumber: 2, price: null }], ['sep-2', { tierNumber: 1, price: null }]]),
      }]]));
      const service = lineupService(ContestType.TIERED, pickValuesForSportEvents);

      const { entry } = await service.getEntryDetail('contest-1', 'entry-1', 'user-1');

      expect(entry.participants.map((pick) => [pick.participantName, pick.tierNumber])).toEqual([['Scottie Scheffler', 1], ['Rory McIlroy', 2]]);
      expect(entry.spends).toEqual([]);
      expect(pickValuesForSportEvents).toHaveBeenCalledTimes(1);
      expect(pickValuesForSportEvents).toHaveBeenCalledWith(['event-1'], { coveredSlotDefinitionIds: ['def-1'], setKind: TierSetKind.FIELD });
    });

    it('lists a budget entry\'s picks dearest first with its spend against the cap', async () => {
      const pickValuesForSportEvents = jest.fn().mockResolvedValue(new Map([['event-1', {
        salaryCap: 50_000,
        byRowId: new Map([['sep-1', { tierNumber: null, price: 12_000 }], ['sep-2', { tierNumber: null, price: 9_500 }]]),
      }]]));
      const service = lineupService(ContestType.BUDGET_PICK, pickValuesForSportEvents);

      const { entry } = await service.getEntryDetail('contest-1', 'entry-1', 'user-1');

      expect(entry.participants.map((pick) => [pick.participantName, pick.price])).toEqual([['Rory McIlroy', 12_000], ['Scottie Scheffler', 9_500]]);
      expect(entry.spends).toEqual([{ sportEventId: 'event-1', spent: 21_500, salaryCap: 50_000 }]);
      expect(pickValuesForSportEvents).toHaveBeenCalledTimes(1);
    });

    it('reads no set for a contest whose picks show neither tier nor price', async () => {
      const pickValuesForSportEvents = jest.fn();
      const service = lineupService(ContestType.RANDOM_DRAW, pickValuesForSportEvents);

      const { entry } = await service.getEntryDetail('contest-1', 'entry-1', 'user-1');

      expect(entry.participants.map((pick) => [pick.participantName, pick.tierNumber, pick.price])).toEqual([['Rory McIlroy', null, null], ['Scottie Scheffler', null, null]]);
      expect(pickValuesForSportEvents).not.toHaveBeenCalled();
    });
  });

  /**
   * #291 — getEntryContext is the one resolver behind every entry operation, and it hands out only
   * ACTIVE memberships. Leaving a league keeps both rows as INACTIVE, so before this a removed
   * member could still rename or delete their former squad's entries.
   */
  describe('entry access resolves only ACTIVE memberships (#291)', () => {
    const openContest = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN });

    function serviceFor(options: {
      league: ReturnType<typeof buildMembership> | null;
      squad: Awaited<ReturnType<SquadMembershipRepository['findByLeagueAndUser']>>;
      entries?: ContestEntryRepository;
    }) {
      return buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(openContest) }),
        memberships: createMockMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(options.league),
        }),
        squadMemberships: createMockSquadMembershipRepo({
          findByLeagueAndUser: jest.fn().mockResolvedValue(options.squad),
        }),
        entries: options.entries ?? createMockEntryRepo({
          findByContestAndSquad: jest.fn().mockResolvedValue([UNSUBMITTED_ENTRY]),
        }),
      });
    }

    const inactiveLeague = buildMembership({ status: LeagueMembershipStatus.INACTIVE });
    const inactiveSquad = { ...ACTIVE_SQUAD_MEMBERSHIP, status: SquadMembershipStatus.INACTIVE as SquadMembershipStatus };

    it('refuses with 403 LEAGUE_MEMBERSHIP_INACTIVE, writing nothing, a member whose leave commits between the league and team membership reads', async () => {
      // The leave ends both rows in one transaction: the league row was read before it committed,
      // the team row after.
      const findLeagueMembership = jest.fn()
        .mockResolvedValueOnce(buildMembership())
        .mockResolvedValue(inactiveLeague);
      const entries = createMockEntryRepo({ findByContestAndSquad: jest.fn().mockResolvedValue([UNSUBMITTED_ENTRY]) });
      const service = buildService({
        contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(openContest) }),
        memberships: createMockMembershipRepo({ findByLeagueAndUser: findLeagueMembership }),
        squadMemberships: createMockSquadMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(inactiveSquad) }),
        entries,
      });

      await expect(service.createEntry('contest-1', 'user-1')).rejects.toMatchObject({
        name: 'ContestEntryAccessError',
        code: 'LEAGUE_MEMBERSHIP_INACTIVE',
      });
      expect(entries.create).not.toHaveBeenCalled();
    });

    it.each([
      ['updateEntry', (service: ContestService) => service.updateEntry('contest-1', 'entry-1', 'user-1', { name: 'Renamed' })],
      ['withdrawEntry', (service: ContestService) => service.withdrawEntry('contest-1', 'entry-1', 'user-1')],
      ['createEntry', (service: ContestService) => service.createEntry('contest-1', 'user-1')],
    ])('%s refuses a former league member with LEAGUE_MEMBERSHIP_INACTIVE and writes nothing', async (_name, act) => {
      const entries = createMockEntryRepo({ findByContestAndSquad: jest.fn().mockResolvedValue([UNSUBMITTED_ENTRY]) });
      const service = serviceFor({ league: inactiveLeague, squad: inactiveSquad, entries });

      await expect(act(service)).rejects.toMatchObject({
        name: 'ContestEntryAccessError',
        code: 'LEAGUE_MEMBERSHIP_INACTIVE',
      });
      expect(entries.edit).not.toHaveBeenCalled();
      expect(entries.delete).not.toHaveBeenCalled();
      expect(entries.create).not.toHaveBeenCalled();
    });

    it('refuses a non-member with LEAGUE_MEMBERSHIP_REQUIRED, a different code from an ended membership', async () => {
      const service = serviceFor({ league: null, squad: null });

      await expect(service.updateEntry('contest-1', 'entry-1', 'user-1', { name: 'Renamed' }))
        .rejects.toMatchObject({ name: 'ContestEntryAccessError', code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
    });

    it('fails as a fault (a 500), changing no entry, for an active league member whose team membership has ended', async () => {
      const entries = createMockEntryRepo({ findByContestAndSquad: jest.fn().mockResolvedValue([UNSUBMITTED_ENTRY]) });
      const service = serviceFor({ league: buildMembership(), squad: inactiveSquad, entries });

      await expect(service.updateEntry('contest-1', 'entry-1', 'user-1', { name: 'Renamed' }))
        .rejects.toThrow(/with no active team/);
      expect(entries.edit).not.toHaveBeenCalled();
    });

    it('fails as a fault (a 500) for an active league member with no team at all, on a change and on a create alike', async () => {
      await expect(serviceFor({ league: buildMembership(), squad: null })
        .updateEntry('contest-1', 'entry-1', 'user-1', { name: 'Renamed' }))
        .rejects.toThrow(/with no active team/);
      await expect(serviceFor({ league: buildMembership(), squad: null })
        .createEntry('contest-1', 'user-1'))
        .rejects.toThrow(/with no active team/);
    });
  });
});

// The contest leaderboard refuses what it cannot rank honestly, and a settled contest answers from
// its frozen standings.
describe('ContestService.getLeaderboard — refusals and the settled read', () => {
  const member = () => createMockMembershipRepo({
    findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' })),
  });
  const contestRepoFor = (overrides: Parameters<typeof buildContest>[0] = {}) => createMockContestRepo({
    findWithSportById: jest.fn().mockResolvedValue(buildContest({
      id: 'contest-1',
      leagueId: 'league-1',
      sportEventIds: ['event-1'],
      // Each event's one covered slot (#2016), locked already; a roster entry's row sits on the first.
      coveredSlots: (overrides.sportEventIds ?? ['event-1']).map((sportEventId) => coveredSlotOfEvent(sportEventId, LOCKED_BEFORE_THE_TEST)),
      status: ContestStatus.ACTIVE,
      ...overrides,
    })),
  });
  const configuration = (overrides: Record<string, unknown> = {}) => createMockContestConfigurationRepo({
    findForEditByContest: jest.fn().mockResolvedValue({
      id: 'config-1',
      contestId: 'contest-1',
      rules: { countedScores: 2 },
      scoring: TEST_SCORING,
      ...overrides,
    }),
  });

  it.each([ContestStatus.DRAFT, ContestStatus.OPEN])('refuses to show a %s contest\'s leaderboard while picks are hidden', async (status) => {
    const service = buildService({ contests: contestRepoFor({ status }), memberships: member() });

    await expect(service.getLeaderboard('contest-1', 'user-1'))
      .rejects.toMatchObject({ code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' });
  });

  it('answers a leaderboard for a contest that does not exist with ContestNotFoundError', async () => {
    const service = buildService({ contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(null) }), memberships: member() });

    await expect(service.getLeaderboard('contest-1', 'user-1')).rejects.toThrow(ContestNotFoundError);
  });

  it('answers ContestNotFoundError when the contest is deleted between reading its row and reading it whole to build the board', async () => {
    const contests = contestRepoFor();
    contests.findRowById = jest.fn().mockResolvedValue({ id: 'contest-1', leagueId: 'league-1', updatedAt: new Date() });
    contests.findWithDrawById = jest.fn().mockResolvedValue(null);
    const service = buildService({ contests, memberships: member() });

    await expect(service.getLeaderboard('contest-1', 'user-1')).rejects.toThrow(ContestNotFoundError);
  });

  it('fails as a fault (a 500) for a contest that covers no sport event', async () => {
    const service = buildService({ contests: contestRepoFor({ sportEventIds: [] }), memberships: member() });

    await expect(service.getLeaderboard('contest-1', 'user-1'))
      .rejects.toThrow(/covers no event/);
  });

  it('fails as a fault (a 500) for a contest whose sport event no longer exists', async () => {
    const service = buildService({
      contests: contestRepoFor(),
      memberships: member(),
      sportEvents: fakeSportEventRepo({ findContestEvents: jest.fn().mockResolvedValue([]) }),
    });

    await expect(service.getLeaderboard('contest-1', 'user-1'))
      .rejects.toThrow(/covers no event/);
  });

  it('fails as a fault (a 500) for a roster contest whose configuration sets no count of golfers to score', async () => {
    const service = buildService({
      contests: contestRepoFor(),
      memberships: member(),
      configurations: configuration({ rules: {} }),
    });

    await expect(service.getLeaderboard('contest-1', 'user-1'))
      .rejects.toThrow(/has no counting rule/);
  });

  it('refuses a contest whose scoring scores no participant with CONTEST_LEADERBOARD_SCORING_MISMATCH, rather than guessing a direction', async () => {
    const service = buildService({
      contests: contestRepoFor(),
      memberships: member(),
      configurations: configuration({ scoring: CORRECT_PICK_SCORING }),
    });

    await expect(service.getLeaderboard('contest-1', 'user-1'))
      .rejects.toMatchObject({ code: 'CONTEST_LEADERBOARD_SCORING_MISMATCH' });
  });

  it('answers a COMPLETED contest from its frozen standings, not from the live scores, counting picks under the rule as configured', async () => {
    const entryRepo = createMockEntryRepo({
      findByContestWithSquad: jest.fn().mockResolvedValue([
        { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-1', entryNumber: 1, name: 'Live Leader' },
        { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-2', entryNumber: 2, name: 'Settled Winner' },
      ]),
    });
    const settledAt = new Date('2026-05-31T22:00:00.000Z');
    const standingRow = (contestEntryId: string, position: number, score: number) => ({
      id: `standing-${contestEntryId}`,
      contestId: 'contest-1',
      contestEntryId,
      position,
      displayPosition: String(position),
      scoredPickCount: 4,
      asOf: settledAt,
      settledAt,
      totalScore: score,
    });
    const service = buildService({
      contests: contestRepoFor({ status: ContestStatus.COMPLETED, coveredSlots: [{ ...coveredSlotOfEvent('event-1', LOCKED_BEFORE_THE_TEST), status: SeasonSlotStatus.COMPLETED }] }),
      memberships: member(),
      configurations: configuration(),
      entries: entryRepo,
      standings: fakeContestEntryStandingRepo({
        findByContest: jest.fn().mockResolvedValue([standingRow('entry-2', 1, -9), standingRow('entry-1', 2, -4)]),
      }),
      // Settlement froze the event's standings with the contest's (#713).
      slotStandings: fakeContestEntrySlotStandingRepo({
        findByContest: jest.fn().mockResolvedValue([
          { ...standingRow('entry-2', 1, -9), contestSeasonSlotId: 'slot-of-event-1' },
          { ...standingRow('entry-1', 2, -4), contestSeasonSlotId: 'slot-of-event-1' },
        ]),
      }),
    });

    const { board: result } = await service.getLeaderboard('contest-1', 'user-1');

    // Picks count under the counting rule as configured (#2016): no N is frozen with the standings.
    expect(result.countingRule).toEqual({ type: 'BEST_N', count: 2, pickCount: null });
    expect(result.entries.map((entry) => [entry.id, entry.position, scoreOfText(entry.totalText)])).toEqual([
      ['entry-2', 1, -9],
      ['entry-1', 2, -4],
    ]);
  });

  describe('a contest of several events', () => {
    const event = (id: string, status: SportEventStatus, startDate: string) => ({ ...STARTED_EVENT, id, status, startDate: new Date(startDate) });
    const SETTLED = event('event-1', SportEventStatus.COMPLETED, '2026-01-01T12:00:00.000Z');
    const CANCELLED = event('event-2', SportEventStatus.CANCELLED, '2026-01-15T12:00:00.000Z');
    const LIVE = event('event-3', SportEventStatus.IN_PROGRESS, '2026-02-01T12:00:00.000Z');
    const NEXT = event('event-4', SportEventStatus.SCHEDULED, '2099-06-01T12:00:00.000Z');
    const LATER = event('event-5', SportEventStatus.SCHEDULED, '2099-07-01T12:00:00.000Z');
    const entry = (id: string, entryNumber: number, submittedIn: string[]) => ({
      ...DEFAULT_ENTRY_WITH_SQUAD,
      id,
      entryNumber,
      name: `Entry ${entryNumber}`,
      squadId: `squad-${entryNumber}`,
      squadName: `Team ${entryNumber}`,
      // A roster entry keeps one row, on the first event's slot (#2016): submitted once it submitted any event.
      slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: submittedIn.length > 0 ? 'SUBMITTED' as const : 'DRAFT' as const }],
    });
    const settledRow = (contestEntryId: string, sportEventId: string, position: number, score: number) => ({
      id: `standing-${contestEntryId}-${sportEventId}`,
      contestId: 'contest-1',
      contestEntryId,
      contestSeasonSlotId: `slot-of-${sportEventId}`,
      position,
      displayPosition: String(position),
      scoredPickCount: 2,
      asOf: new Date('2026-01-04T22:00:00.000Z'),
      settledAt: new Date('2026-01-04T22:00:00.000Z'),
      totalScore: score,
    });
    const golfer = (id: string, eventScoreToPar: number, asOf: Date | undefined) => {
      const view = buildGolfFieldView({ id, participantName: `Golfer ${id}`, eventScoreToPar, eventStrokes: 140, status: 'ACTIVE' });
      return { ...view, entry: { ...view.entry, sportEventId: 'event-3' }, standing: { ...view.standing, asOf: asOf ?? null } };
    };
    const pick = (id: string, entryId: string, sportEventParticipantId: string) => ({ ...buildGolfLeaderboardPick(id, entryId, sportEventParticipantId), sportEventId: 'event-3' });

    /** A contest covering the events, each event's covered slot locking at its start (#3706). */
    const coverageOfEvents = (events: SportEvent[], status: ContestStatus = ContestStatus.ACTIVE) => ({
      sportEventIds: events.map(({ id }) => id),
      coveredSlots: events.map((covered) => ({ ...coveredSlotOfEvent(covered.id, covered.startDate), status: covered.status === SportEventStatus.CANCELLED ? SeasonSlotStatus.CANCELLED : covered.status === SportEventStatus.COMPLETED ? SeasonSlotStatus.COMPLETED : SeasonSlotStatus.SCHEDULED })),
      status,
    });
    /** The events each entry has a result in, by entry id, as the leaderboard is worked out: its total sums these. */
    const resultsByEntry = async (service: ContestService, events: SportEvent[], shown?: string) => {
      const { entries } = await service.leaderboardOf(buildContest({ id: 'contest-1', leagueId: 'league-1', ...coverageOfEvents(events) }), shown);
      return Object.fromEntries(entries.map((row) => [row.entryId, row.events.map((result) => result.sportEventId)]));
    };

    function multiEventService(options: {
      events: SportEvent[];
      entries: ReturnType<typeof entry>[];
      slotStandings: ReturnType<typeof settledRow>[];
      status?: ContestStatus;
      boards?: InMemoryLeaderboardStore<ComputedLeaderboard>;
    }) {
      return buildService({
        contests: contestRepoFor(coverageOfEvents(options.events, options.status)),
        memberships: member(),
        configurations: configuration(),
        sportEvents: fakeSportEventRepo({
          findContestEvents: jest.fn().mockImplementation(async (ids: readonly string[]) => options.events.filter(({ id }) => ids.includes(id))),
        }),
        // Each entry's one row sits on the contest's first covered slot.
        entries: createMockEntryRepo({
          findByContestWithSquad: jest.fn().mockResolvedValue(options.entries.map((row) => ({
            ...row,
            slots: row.slots.map((slot) => ({ ...slot, contestSeasonSlotId: `slot-of-${expectDefined(options.events[0]).id}` })),
          }))),
        }),
        slotStandings: fakeContestEntrySlotStandingRepo({ findByContest: jest.fn().mockResolvedValue(options.slotStandings) }),
        standings: fakeContestEntryStandingRepo({ findByContest: jest.fn().mockResolvedValue([]) }),
        picks: fakeContestEntryPickRepo({
          findByEntriesAndEvents: jest.fn().mockResolvedValue([pick('pick-1', 'entry-1', 'sep-1'), pick('pick-2', 'entry-1', 'sep-2')]),
        }),
        eventField: fieldReads(jest.fn().mockResolvedValue([
          golfer('sep-1', -4, new Date('2026-02-02T18:00:00.000Z')),
          // A golfer with no standing time yet leaves the board's time to the others.
          golfer('sep-2', -2, undefined),
        ])),
        ...(options.boards && { leaderboardStore: options.boards }),
      });
    }

    it('shows the latest live event: a settled event from its frozen standings, nothing from a cancelled one, and an entry with no picks in the live event unscored there, until the next event locks', async () => {
      const boards = new InMemoryLeaderboardStore<ComputedLeaderboard>(10);
      const service = multiEventService({
        events: [SETTLED, CANCELLED, LIVE, NEXT, LATER],
        entries: [entry('entry-1', 1, ['event-1', 'event-3']), entry('entry-2', 2, ['event-1'])],
        slotStandings: [settledRow('entry-1', 'event-1', 1, -5), settledRow('entry-2', 'event-1', 2, -3)],
        boards,
      });

      const { board } = await service.getLeaderboard('contest-1', 'user-1');

      expect(board.sportEventId).toBe('event-3');
      const first = expectDefined(board.entries.find((row) => row.id === 'entry-1'));
      expect(first).toMatchObject({ squad: { id: 'squad-1', name: 'Team 1' }, totalText: '-11' });
      const skipped = expectDefined(board.entries.find((row) => row.id === 'entry-2'));
      // A roster entry's one row enters it for every event (#2016): with no picks in the live event it scores nothing there.
      expect(await resultsByEntry(service, [SETTLED, CANCELLED, LIVE, NEXT, LATER])).toEqual({ 'entry-1': ['event-1', 'event-3'], 'entry-2': ['event-1', 'event-3'] });
      expect(scoreOfText(skipped.totalText)).toBe(-3);
      // The board is kept only until the next event starts and reveals its picks (#3114).
      expect((await boards.find({ contestId: 'contest-1', kind: LeaderboardKind.ROSTER, shownSlot: DEFAULT_BOARD }))?.validUntil).toEqual(NEXT.startDate);
    });

    it('shows a settled event asked for by its frozen standings, and the live event still counts toward the totals', async () => {
      const service = multiEventService({
        events: [SETTLED, CANCELLED, LIVE],
        entries: [entry('entry-1', 1, ['event-1', 'event-3']), entry('entry-2', 2, ['event-1']), entry('entry-3', 3, ['event-3'])],
        slotStandings: [settledRow('entry-1', 'event-1', 1, -5), settledRow('entry-2', 'event-1', 2, -3)],
      });

      const { board, lineupOf } = await shownWithLineups(service, 'event-1');

      expect(board.sportEventId).toBe('event-1');
      // Entry 3 played only the live event: it has no row on the settled one, so no picks or score there.
      expect(lineupOf('entry-3')).toMatchObject({ slotResult: null, picks: [] });
      expect((await resultsByEntry(service, [SETTLED, CANCELLED, LIVE], 'event-1'))['entry-3']).toEqual(['event-3']);
    });

    it('lists an entry that played only a cancelled event with no results, and one that missed every event it has a standing for by that standing alone', async () => {
      const service = multiEventService({
        events: [SETTLED, CANCELLED],
        entries: [entry('entry-1', 1, ['event-1']), entry('entry-4', 4, []), entry('entry-5', 5, ['event-2'])],
        slotStandings: [settledRow('entry-1', 'event-1', 1, -5), settledRow('entry-4', 'event-1', 2, 3)],
      });

      const { board } = await service.getLeaderboard('contest-1', 'user-1');

      expect(board.sportEventId).toBe('event-2');
      expect(await resultsByEntry(service, [SETTLED, CANCELLED])).toEqual({ 'entry-1': ['event-1'], 'entry-4': ['event-1'], 'entry-5': [] });
    });

    it('refuses an event the contest does not cover with CONTEST_EVENT_NOT_IN_CONTEST', async () => {
      const service = multiEventService({ events: [SETTLED, LIVE], entries: [], slotStandings: [] });

      await expect(service.getLeaderboard('contest-1', 'user-1', 'event-elsewhere')).rejects.toMatchObject({ code: 'CONTEST_EVENT_NOT_IN_CONTEST' });
    });

    it('refuses the standings emails\' board for an event the contest does not cover with CONTEST_EVENT_NOT_IN_CONTEST', async () => {
      const service = multiEventService({ events: [SETTLED, LIVE], entries: [], slotStandings: [] });
      const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', sportEventIds: [SETTLED.id, LIVE.id], status: ContestStatus.ACTIVE });

      await expect(service.leaderboardOf(contest, 'event-elsewhere')).rejects.toMatchObject({ code: 'CONTEST_EVENT_NOT_IN_CONTEST' });
    });

    it('refuses an event of the contest that has not started with CONTEST_LEADERBOARD_PICKS_HIDDEN', async () => {
      const service = multiEventService({ events: [SETTLED, NEXT], entries: [], slotStandings: [] });

      await expect(service.getLeaderboard('contest-1', 'user-1', 'event-4')).rejects.toMatchObject({ code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' });
    });

    it('lists a COMPLETED contest whose every event was cancelled with its entries unscored', async () => {
      const service = multiEventService({
        events: [CANCELLED, { ...LIVE, status: SportEventStatus.CANCELLED }],
        entries: [entry('entry-1', 1, ['event-3'])],
        slotStandings: [],
        status: ContestStatus.COMPLETED,
      });

      const { board } = await service.getLeaderboard('contest-1', 'user-1');

      expect(board.entries.map((row) => [row.id, scoreOfText(row.totalText), row.position])).toEqual([['entry-1', null, null]]);
    });
  });

  it('refuses a squares contest\'s leaderboard with CONTEST_FORMAT_MISMATCH, since its grid is its board', async () => {
    const service = buildService({ contests: contestRepoFor({ contestType: ContestType.SQUARES }), memberships: member() });

    await expect(service.leaderboardOf(buildContest({ id: 'contest-1', leagueId: 'league-1', sportEventIds: ['event-1'], status: ContestStatus.ACTIVE, contestType: ContestType.SQUARES })))
      .rejects.toThrow('A squares contest\'s entries claim boxes, not a lineup: its grid is its leaderboard.');
  });

  describe('a COMPLETED contest with a saved row missing', () => {
    const settledAt = new Date('2026-05-31T22:00:00.000Z');
    const row = { id: 'standing-1', contestId: 'contest-1', contestEntryId: 'entry-1', position: 1, displayPosition: '1', scoredPickCount: 2, asOf: settledAt, settledAt, totalScore: -4 };
    const completed = (status: SeasonSlotStatus, slotRows: ContestEntrySlotStandingResult[]) => buildService({
      contests: contestRepoFor({ status: ContestStatus.COMPLETED, coveredSlots: [{ ...coveredSlotOfEvent('event-1', LOCKED_BEFORE_THE_TEST), status }] }),
      memberships: member(),
      configurations: configuration(),
      standings: fakeContestEntryStandingRepo({ findByContest: jest.fn().mockResolvedValue([]) }),
      slotStandings: fakeContestEntrySlotStandingRepo({ findByContest: jest.fn().mockResolvedValue(slotRows) }),
    });

    it('is refused when a submitted entry has no standing for an event that counted, or none for the contest, rather than ranked live', async () => {
      const missing = 'Completed contest contest-1 saved no standing for entry entry-1.';

      await expect(completed(SeasonSlotStatus.COMPLETED, []).getLeaderboard('contest-1', 'user-1')).rejects.toThrow(missing);
      await expect(completed(SeasonSlotStatus.COMPLETED, [{ ...row, correctPickCount: null, contestSeasonSlotId: 'slot-of-event-1' }]).getLeaderboard('contest-1', 'user-1')).rejects.toThrow(missing);
    });

    it('shows its entries unscored and unplaced when its slot was cancelled, though the event\'s field holds scores', async () => {
      const { board } = await completed(SeasonSlotStatus.CANCELLED, []).getLeaderboard('contest-1', 'user-1');

      expect(board.entries).toHaveLength(1);
      expect(board.entries[0]).toMatchObject({ totalText: null, position: null });
    });
  });
});

describe('ContestService entry reads after a write, and readers with no team', () => {
  const OPEN_CONTEST = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN, sportEventIds: ['event-1'] });
  const memberOf = () => createMockMembershipRepo({
    findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' })),
  });

  it('answers CONTEST_ENTRY_NOT_FOUND when a renamed entry is gone by the time it is read back', async () => {
    const entryRepo = createMockEntryRepo({
      findByContestAndSquad: jest.fn().mockResolvedValue([DEFAULT_ENTRY_WITH_SQUAD]),
      findByIdWithSquad: jest.fn().mockResolvedValue(null),
    });
    const service = buildService({
      // Its event has not been read as started, so its entries can still be renamed.
      contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN })) }),
      memberships: memberOf(),
      squadMemberships: createMockSquadMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(ACTIVE_SQUAD_MEMBERSHIP) }),
      entries: entryRepo,
    });

    await expect(service.updateEntry('contest-1', 'entry-1', 'user-1', { name: 'Renamed' }))
      .rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND' });
    expect(entryRepo.edit).toHaveBeenCalledWith('entry-1', { name: 'Renamed' });
  });

  it('shows a league member with no team an entry of a live contest, picks revealed', async () => {
    const service = buildService({
      contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue({ ...OPEN_CONTEST, status: ContestStatus.ACTIVE }) }),
      memberships: memberOf(),
      squadMemberships: createMockSquadMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(null) }),
    });

    const { entry } = await service.getEntryDetail('contest-1', 'entry-1', 'user-1');

    expect(entry.id).toBe('entry-1');
    // Revealed: the entry lists its picks (none here) rather than leaving them out.
    expect(entry.participants).toEqual([]);
  });
});

describe('ContestService.sendEntrySubmittedEmails — what it skips', () => {
  const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', sportEventIds: ['event-1'], name: 'Masters Pick 2', status: ContestStatus.OPEN });
  const mailDelivery = () => ({
    providerName: 'smtp' as const,
    send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
  });
  const receiptService = (deps: Partial<ContestServiceDeps> = {}) => {
    const logger = fakeLogger();
    const delivery = mailDelivery();
    const email = emailServiceOver(delivery);
    const service = buildService({
      leagues: fakeLeagueRepo({
        findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Mathworks', leagueCode: 'MATHWORKS', plan: LeaguePlan.PLATINUM }),
      }),
      users: fakeUserRepo({ findByIds: jest.fn().mockResolvedValue([RECEIPT_USER]) }),
      email,
      logger,
      appBaseUrl: 'https://app.primetimecommissioner.com',
      ...deps,
    });
    return { service, logger, delivery, email };
  };

  it('reads and sends nothing when the app runs with no email service', async () => {
    const entries = createMockEntryRepo();
    const { service } = receiptService({ email: undefined, entries });

    await service.sendEntrySubmittedEmails(receiptInput(contest));

    expect(entries.findByIdWithSquad).not.toHaveBeenCalled();
  });

  it('reads and sends nothing for no entries', async () => {
    const entries = createMockEntryRepo();
    const { service, delivery } = receiptService({ entries });

    await service.sendEntrySubmittedEmails(receiptInput(contest, { entries: [] }));
    await deliverQueuedEmail();

    expect(entries.findByIdWithSquad).not.toHaveBeenCalled();
    expect(delivery.send).not.toHaveBeenCalled();
  });

  it('sends nothing, and warns, when the contest\'s league is gone', async () => {
    const { service, logger, delivery } = receiptService({ leagues: fakeLeagueRepo({ findById: jest.fn().mockResolvedValue(null) }) });

    await service.sendEntrySubmittedEmails(receiptInput(contest));
    await deliverQueuedEmail();

    expect(delivery.send).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'contestEntry.emailDelivery.entryMissing' }), expect.any(String));
  });

  it('reads no entry again: the receipt is built from the submitted entry its caller holds', async () => {
    const entries = createMockEntryRepo();
    const { service, delivery } = receiptService({ entries });

    await service.sendEntrySubmittedEmails(receiptInput(contest));
    await deliverQueuedEmail();

    expect(entries.findByIdWithSquad).not.toHaveBeenCalled();
    expect(entries.findByContestWithSquad).not.toHaveBeenCalled();
    expect(delivery.send).toHaveBeenCalledTimes(1);
  });

  it('keys a lineup\'s receipt on its slot\'s submit time, not on the entry\'s last change', async () => {
    const { service, email } = receiptService();
    const sendMany = jest.spyOn(expectDefined(email), 'sendMany');
    const entry = { ...submittedEntry(271), updatedAt: new Date('2026-01-05T08:00:00.000Z') };

    await service.sendEntrySubmittedEmails(receiptInput(contest, { entries: [entry] }));

    expect(sendMany.mock.calls[0][1].map((send) => send.about)).toEqual([
      { kind: EmailSubjectKind.ENTRY_SUBMISSION, entryId: 'entry-1', sportEventId: STARTED_EVENT.id, submittedAt: new Date('2026-01-02T12:00:00.000Z') },
    ]);
  });

  it('skips, and warns about, an entry that has not submitted the slot, and sends the others their receipts', async () => {
    const { service, logger, delivery } = receiptService();
    const draft = { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-draft', slots: [{ contestSeasonSlotId: 'slot-of-event-1', status: 'DRAFT' as const }] };

    await service.sendEntrySubmittedEmails(receiptInput(contest, { entries: [submittedEntry(271), draft] }));
    await deliverQueuedEmail();

    expect(delivery.send).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'contestEntry.emailDelivery.slotNotSubmitted', data: { contestId: 'contest-1', entryId: 'entry-draft' } },
      'Skipped contest entry confirmation email because the entry has not submitted the slot',
    );
  });

  it('logs and throws a batch of receipts that cannot be queued, for the caller to decide', async () => {
    const { service, logger, email } = receiptService();
    jest.spyOn(expectDefined(email), 'sendMany').mockRejectedValue(new Error('outbox unavailable'));

    await expect(service.sendEntrySubmittedEmails(receiptInput(contest))).rejects.toThrow('outbox unavailable');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'contestEntry.emailDelivery.failure' }),
      'Failed to queue contest entry confirmation emails',
    );
  });
});

describe('ContestService boards read for emails and my entries', () => {
  const activeContest = (overrides: Parameters<typeof buildContest>[0] = {}) =>
    buildContest({ id: 'contest-1', leagueId: 'league-1', sportEventIds: ['event-1'], status: ContestStatus.ACTIVE, ...overrides });

  it('reads a lineup contest\'s board for its standings emails from the field as it stands', async () => {
    const leaderboardField = jest.fn().mockResolvedValue([]);
    const service = buildService({
      configurations: createMockContestConfigurationRepo({
        findForEditByContest: jest.fn().mockResolvedValue({ id: 'config-1', contestId: 'contest-1', rules: { countedScores: 2 }, scoring: TEST_SCORING }),
      }),
      eventField: fieldReads(leaderboardField),
    });

    const leaderboard = await service.leaderboardOf(activeContest());

    expect(leaderboard.sportEventId).toBe('event-1');
    expect(leaderboardField).toHaveBeenCalledWith('event-1');
  });

  it.each([
    { name: 'pick\'em', read: (service: ContestService, contest: Contest) => service.pickEmLeaderboardOf(contest) },
    { name: 'survivor', read: (service: ContestService, contest: Contest) => service.survivorLeaderboardOf(contest) },
  ])('refuses a $name board for its emails on a contest of another contest type with CONTEST_FORMAT_MISMATCH', async ({ read }) => {
    await expect(read(buildService(), activeContest({ contestType: ContestType.TIERED }))).rejects.toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
  });

  describe('my entries\' places', () => {
    const myEntriesService = (deps: Partial<ContestServiceDeps>) => buildService({
      squadMemberships: createMockSquadMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(ACTIVE_SQUAD_MEMBERSHIP) }),
      entries: createMockEntryRepo({ findBySquadAndContests: jest.fn().mockResolvedValue([DEFAULT_ENTRY_WITH_SQUAD]) }),
      ...deps,
    });

    it('gives no place in a live contest whose picks are not revealed yet', async () => {
      const notStarted = { ...STARTED_EVENT, status: SportEventStatus.SCHEDULED, startDate: new Date('2099-06-01T12:00:00.000Z') } as SportEvent;
      const service = myEntriesService({
        contests: createMockContestRepo({ findCurrentEnteredBySquad: jest.fn().mockResolvedValue([activeContest()]), findWithSportById: jest.fn().mockResolvedValue(activeContest()) }),
        sportEvents: fakeSportEventRepo({ findContestEvents: jest.fn().mockResolvedValue([notStarted]) }),
      });

      const { entries, places } = flatMyEntries(await service.listMyLeagueEntries('league-1', 'user-1'));

      expect(entries.map((entry) => entry.id)).toEqual(['entry-1']);
      expect(places).toEqual([]);
    });

    /** A configuration whose scoring scores no participant, so its board is refused (CONTEST_LEADERBOARD_SCORING_MISMATCH). */
    const UNRANKABLE_CONFIGURATION = { id: 'config-1', contestId: 'contest-1', rules: { countedScores: 2 }, scoring: CORRECT_PICK_SCORING };

    it('gives no place, and logs a warning naming the contest and its refusal, in a live contest whose revealed board cannot be ranked (#3706)', async () => {
      const logger = fakeLogger();
      const live = activeContest({ coveredSlots: [coveredSlotOfEvent('event-1', LOCKED_BEFORE_THE_TEST)] });
      const service = myEntriesService({
        contests: createMockContestRepo({ findCurrentEnteredBySquad: jest.fn().mockResolvedValue([live]), findWithSportById: jest.fn().mockResolvedValue(live) }),
        sportEvents: fakeSportEventRepo({ findContestEvents: jest.fn().mockResolvedValue([STARTED_EVENT]) }),
        configurations: createMockContestConfigurationRepo({
          findForEditByContest: jest.fn().mockResolvedValue(UNRANKABLE_CONFIGURATION),
        }),
        logger,
      });

      const { entries, places } = flatMyEntries(await service.listMyLeagueEntries('league-1', 'user-1'));

      expect(entries.map((entry) => entry.id)).toEqual(['entry-1']);
      expect(places).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith({ contestId: 'contest-1', code: 'CONTEST_LEADERBOARD_SCORING_MISMATCH' }, expect.any(String));
    });

    it('fails the read when a live contest\'s board fails for a reason that is not the contest\'s', async () => {
      const service = myEntriesService({
        contests: createMockContestRepo({ findCurrentEnteredBySquad: jest.fn().mockResolvedValue([activeContest()]), findWithSportById: jest.fn().mockResolvedValue(activeContest()) }),
        sportEvents: fakeSportEventRepo({ findContestEvents: jest.fn().mockRejectedValue(new Error('connection reset')) }),
      });

      await expect(service.listMyLeagueEntries('league-1', 'user-1')).rejects.toThrow('connection reset');
    });
  });

  it('lists an entry\'s slot rows in its contest\'s covered-slot order, with a slot the contest no longer covers last', async () => {
    const coveredSlots = ['1', '2'].map((number) => buildCoveredSlot({ seasonSlotId: `season-slot-${number}`, sportEventId: `event-${number}` }));
    const service = buildService({
      contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(activeContest({ contestType: ContestType.PICK_EM, sportEventIds: ['event-1', 'event-2'], coveredSlots })) }),
      memberships: createMockMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ leagueId: 'league-1', userId: 'user-1' })) }),
      entries: createMockEntryRepo({
        findByIdWithSquad: jest.fn().mockResolvedValue({
          ...DEFAULT_ENTRY_WITH_SQUAD,
          slots: [
            { contestSeasonSlotId: 'contest-slot-removed', status: 'SUBMITTED' as const },
            { contestSeasonSlotId: 'contest-slot-season-slot-2', status: 'SUBMITTED' as const },
            { contestSeasonSlotId: 'contest-slot-season-slot-1', status: 'SUBMITTED' as const },
          ],
        }),
      }),
    });

    const { entry } = await service.getEntryDetail('contest-1', 'entry-1', 'user-1');

    expect(entry.slots.map((slot) => slot.contestSeasonSlotId)).toEqual(['contest-slot-season-slot-1', 'contest-slot-season-slot-2', 'contest-slot-removed']);
  });
});


describe('ContestService list reads', () => {
  const FUTURE_EVENT = { ...STARTED_EVENT, id: 'event-later', status: SportEventStatus.SCHEDULED, startDate: new Date('2099-06-01T12:00:00.000Z') } as SportEvent;
  /** The events' own rows: whether a contest takes entries now asks for no more of them (#3978). */
  const eventsRepo = (events: readonly SportEvent[]) => fakeSportEventRepo({
    findRowsByIds: jest.fn().mockImplementation(async (ids: readonly string[]) => events.filter((event) => ids.includes(event.id)).map(sportEventRowOf)),
    findContestEvents: jest.fn().mockRejectedValue(new Error('a whole event was read')),
  });

  it('lists an open contest no one has entered with an entry count of 0', async () => {
    const entered = buildContest({ id: 'contest-entered', name: 'Entered', status: ContestStatus.OPEN, sportEventIds: [FUTURE_EVENT.id] });
    const empty = buildContest({ id: 'contest-empty', name: 'Empty', status: ContestStatus.OPEN, sportEventIds: [FUTURE_EVENT.id] });
    const service = buildService({
      contests: createMockContestRepo({ findOpenWindowsByLeague: jest.fn().mockResolvedValue([entered, empty]) }),
      entries: createMockEntryRepo({ countByContests: jest.fn().mockResolvedValue(new Map([['contest-entered', 3]])) }),
      sportEvents: eventsRepo([FUTURE_EVENT]),
    });

    await expect(service.listOpenContestUsage('league-1')).resolves.toEqual([
      { contestId: 'contest-entered', name: 'Entered', entryCount: 3 },
      { contestId: 'contest-empty', name: 'Empty', entryCount: 0 },
    ]);
  });

  it('reads each league\'s plan once for its contests\' entry caps, raising a contest\'s cap to its expansion', async () => {
    const entitlements = platinumEntitlements();
    const forLeague = jest.spyOn(entitlements, 'forLeague');
    const service = buildService({
      planEntitlements: entitlements,
      expansions: { findHighestBands: async () => new Map([['contest-b', 100_000]]) },
    });
    const contests = [
      buildContest({ id: 'contest-a', leagueId: 'league-1' }),
      buildContest({ id: 'contest-b', leagueId: 'league-1' }),
      buildContest({ id: 'contest-c', leagueId: 'league-2' }),
    ];
    const platinum = await entitlements.forLeague('league-1');
    forLeague.mockClear();

    const caps = await service.findEntryCaps(contests);

    expect(forLeague.mock.calls.map(([leagueId]) => leagueId).sort()).toEqual(['league-1', 'league-2']);
    expect(caps).toEqual(new Map([
      ['contest-a', contestEntriesCap(platinum, null)],
      ['contest-b', 100_000],
      ['contest-c', contestEntriesCap(platinum, null)],
    ]));
  });

  it('gives a live one-slot prediction contest whose slot has no games yet no progress', async () => {
    const slotGamesPlayed = jest.fn().mockResolvedValue([]);
    const service = buildService({ eventGames: stubInstance(EventGamesReader, { slotGamesPlayed }) });
    const contest = buildContest({ id: 'contest-1', status: ContestStatus.ACTIVE, contestType: ContestType.PICK_EM, coveredSlots: [buildCoveredSlot({ seasonSlotId: 'slot-1', sportEventId: 'event-1', slotKind: SlotKind.WEEK, status: SeasonSlotStatus.IN_PROGRESS })] });

    const progress = await service.findLiveProgress([contest]);

    expect(progress).toEqual(new Map());
    expect(slotGamesPlayed).toHaveBeenCalledWith(['event-1'], ['slot-1']);
  });

  it('lists my entries only in the contests it was asked about, leaving out a row of any other contest', async () => {
    const listed = buildContest({ id: 'contest-1', leagueId: 'league-1', status: ContestStatus.OPEN, sportEventIds: ['event-1'] });
    const service = buildService({
      contests: createMockContestRepo({ findCurrentEnteredBySquad: jest.fn().mockResolvedValue([listed]) }),
      squadMemberships: createMockSquadMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue(ACTIVE_SQUAD_MEMBERSHIP) }),
      entries: createMockEntryRepo({
        findBySquadAndContests: jest.fn().mockResolvedValue([
          DEFAULT_ENTRY_WITH_SQUAD,
          { ...DEFAULT_ENTRY_WITH_SQUAD, id: 'entry-elsewhere', contestId: 'contest-elsewhere' },
        ]),
      }),
    });

    const { entries } = flatMyEntries(await service.listMyLeagueEntries('league-1', 'user-1'));

    expect(entries.map((entry) => entry.id)).toEqual(['entry-1']);
  });
});

describe('a squares contest\'s entry window, which closes at its game\'s kickoff', () => {
  const KICKOFF = new Date(STARTED_EVENT.startDate.getTime() + 3 * 60 * 60_000);
  const squares = buildContest({
    id: 'contest-squares',
    leagueId: 'league-1',
    sportEventIds: [STARTED_EVENT.id],
    status: ContestStatus.OPEN,
    contestType: ContestType.SQUARES,
    squaresGame: squaresGameOf('game-1'),
  });

  function squaresService(now: Date) {
    const findRulesByContest = jest.fn().mockResolvedValue({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 });
    const { readers, gameLocks, gameTimes } = watchedGames([
      legacyMatch({ id: 'game-1', sportEventId: STARTED_EVENT.id, roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, scheduledDate: KICKOFF }),
    ]);
    const service = buildService({
      configurations: createMockContestConfigurationRepo({ findRulesByContest }),
      ...readers,
      now: () => now,
    });
    return { findRulesByContest, gameLocks, gameTimes, service };
  }

  it('gives a squares contest its game\'s lock and its kickoff, and a field contest covering no slot its event\'s start for both, computed rather than stored (#2015, #3079)', async () => {
    const { gameLocks, gameTimes, service } = squaresService(new Date(KICKOFF.getTime() - 60_000));
    const field = buildContest({ ...squares, id: 'contest-field', contestType: ContestType.TIERED, squaresGame: undefined });

    const times = await service.findContestTimes([squares, field], new Map([[STARTED_EVENT.id, STARTED_EVENT]]));

    expect(times.get(squares.id)?.startsAt).toEqual(KICKOFF);
    expect(times.get(squares.id)?.locksAt).not.toBeNull();
    expect(times.get(field.id)).toEqual({ locksAt: STARTED_EVENT.startDate, startsAt: STARTED_EVENT.startDate });
    expect(gameTimes.mock.calls).toEqual([[['game-1-g1']]]);
    expect(gameLocks).not.toHaveBeenCalled();
  });

  it('gives a contest covering a synced slot the slot\'s lock as when entries close and its first game\'s start apart from it, and neither while the sync has not scheduled it (#2015, #3079)', async () => {
    const service = buildService();
    const covering = (id: string, startsAt: Date | null, locksAt: Date | null) => buildContest({
      id, sportEventIds: [STARTED_EVENT.id],
      coveredSlots: [buildCoveredSlot({ seasonSlotId: `slot-${id}`, sportEventId: STARTED_EVENT.id, status: SharedDomainEnums.SeasonSlotStatus.SCHEDULED, startsAt, locksAt })],
    });
    const slotStart = new Date(KICKOFF.getTime() + 24 * 60 * 60_000);
    const slotLock = new Date(slotStart.getTime() - 5 * 60_000);

    const times = await service.findContestTimes([covering('scheduled', slotStart, slotLock), covering('unscheduled', null, null)], new Map([[STARTED_EVENT.id, STARTED_EVENT]]));

    expect(times).toEqual(new Map([['scheduled', { locksAt: slotLock, startsAt: slotStart }], ['unscheduled', { locksAt: null, startsAt: null }]]));
  });

  it('answers a squares contest\'s status check with the lock and kickoff of its own game, as its contest read has them (#4095)', async () => {
    const { service } = squaresService(new Date(KICKOFF.getTime() - 60 * 60_000));
    const match = legacyMatch({ id: 'game-1', sportEventId: STARTED_EVENT.id, roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, scheduledDate: KICKOFF });
    const checking = buildService({
      contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(squares) }),
      eventGames: gameReadersOver(inMemoryMatchReads(async () => [match])).eventGames,
      now: () => new Date(KICKOFF.getTime() - 60 * 60_000),
    });

    const check = await checking.getContestStatus(squares.id, { userId: 'user-1', isRootAdmin: false });

    const times = (await service.findContestTimes([squares], new Map([[STARTED_EVENT.id, STARTED_EVENT]]))).get(squares.id);
    expect(check).toMatchObject({ locksAt: expectDefined(times?.locksAt), startsAt: KICKOFF });
    expect(check?.checkAgainAt).toEqual(new Date(expectDefined(times?.locksAt).getTime() - 30 * 60_000));
  });

  it('keeps a contest\'s real lock once its event has finished, on its page as on its status check (#4095)', async () => {
    const lock = new Date(KICKOFF.getTime() - 5 * 60_000);
    const contest = buildContest({ id: 'finished', status: ContestStatus.ACTIVE, sportEventIds: [STARTED_EVENT.id], coveredSlots: [buildCoveredSlot({ seasonSlotId: 'slot-1', sportEventId: STARTED_EVENT.id, status: SharedDomainEnums.SeasonSlotStatus.COMPLETED, startsAt: KICKOFF, locksAt: lock })] });

    const times = await buildService().findContestTimes([contest], new Map([[STARTED_EVENT.id, { ...STARTED_EVENT, status: SportEventStatus.COMPLETED }]]));

    expect(times.get('finished')).toEqual({ locksAt: lock, startsAt: KICKOFF });
  });

  it('leaves a cancelled covered slot out of a contest\'s lock and first start, reading them from the slots still played (#3079)', async () => {
    const service = buildService();
    const early = new Date(KICKOFF.getTime() + 24 * 60 * 60_000);
    const later = new Date(early.getTime() + 7 * 24 * 60 * 60_000);
    const contest = buildContest({
      id: 'two-weeks', sportEventIds: [STARTED_EVENT.id],
      coveredSlots: [
        buildCoveredSlot({ seasonSlotId: 'slot-cancelled', sportEventId: STARTED_EVENT.id, status: SharedDomainEnums.SeasonSlotStatus.CANCELLED, startsAt: early, locksAt: new Date(early.getTime() - 5 * 60_000) }),
        buildCoveredSlot({ seasonSlotId: 'slot-played', sportEventId: STARTED_EVENT.id, status: SharedDomainEnums.SeasonSlotStatus.SCHEDULED, startsAt: later, locksAt: new Date(later.getTime() - 5 * 60_000) }),
      ],
    });

    const times = await service.findContestTimes([contest], new Map([[STARTED_EVENT.id, STARTED_EVENT]]));

    expect(times.get('two-weeks')).toEqual({ locksAt: new Date(later.getTime() - 5 * 60_000), startsAt: later });
  });

  it('stays open after the event has started while its game is still to kick off, reading the lone contest\'s rules by its point read', async () => {
    const { findRulesByContest, gameLocks, gameTimes, service } = squaresService(new Date(KICKOFF.getTime() - 60_000));

    expect(await service.areEntriesOpen(squares)).toBe(true);
    expect(findRulesByContest).toHaveBeenCalledWith(squares.id);
    // Its one Game's lock, and no kickoff: only the lock decides it.
    expect(gameLocks.mock.calls).toEqual([[['game-1-g1']]]);
    expect(gameTimes).not.toHaveBeenCalled();
  });

  it('reads the rules of several squares contests in one read, listing as taking entries only the one whose game is still to kick off', async () => {
    const later = buildContest({ ...squares, id: 'contest-squares-later', name: 'Later', squaresGame: squaresGameOf('game-2') });
    const findRulesByContests = jest.fn().mockResolvedValue(new Map([squares, later].map((contest) => [contest.id, { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }])));
    const { readers, gameLocks, gameTimes } = watchedGames([
      legacyMatch({ id: 'game-1', sportEventId: STARTED_EVENT.id, roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.IN_PROGRESS, scheduledDate: KICKOFF }),
      legacyMatch({ id: 'game-2', sportEventId: STARTED_EVENT.id, roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, scheduledDate: new Date(KICKOFF.getTime() + 3 * 60 * 60_000) }),
    ]);
    const service = buildService({
      contests: createMockContestRepo({ findOpenWindowsByLeague: jest.fn().mockResolvedValue([squares, later]) }),
      configurations: createMockContestConfigurationRepo({ findRulesByContests }),
      ...readers,
      entries: createMockEntryRepo({ countByContests: jest.fn().mockResolvedValue(new Map()) }),
      now: () => new Date(KICKOFF.getTime() + 60_000),
    });

    await expect(service.listOpenContestUsage('league-1')).resolves.toEqual([{ contestId: later.id, name: 'Later', entryCount: 0 }]);
    expect(findRulesByContests).toHaveBeenCalledTimes(1);
    expect(findRulesByContests).toHaveBeenCalledWith([squares.id, later.id]);
    expect(gameLocks.mock.calls).toEqual([[['game-1-g1', 'game-2-g1']]]);
    expect(gameTimes).not.toHaveBeenCalled();
  });

  it('closes at the event\'s start like any other contest when it names no game, reading no games for it', async () => {
    const { gameLocks, service } = squaresService(new Date(KICKOFF.getTime() - 60_000));

    expect(await service.areEntriesOpen({ ...squares, squaresGame: undefined })).toBe(false);
    expect(gameLocks).not.toHaveBeenCalled();
  });

  it('keeps another squad\'s picks in a live squares contest out of its entry read until its game kicks off, after the event itself has started', async () => {
    const live = { ...squares, status: ContestStatus.ACTIVE };
    const findRulesByContest = jest.fn().mockResolvedValue({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 });
    const { readers, gameLocks, gameTimes } = watchedGames([
      legacyMatch({ id: 'game-1', sportEventId: STARTED_EVENT.id, roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, scheduledDate: KICKOFF }),
    ]);
    const readAt = (now: Date) => buildService({
      contests: createMockContestRepo({ findWithSportById: jest.fn().mockResolvedValue(live) }),
      configurations: createMockContestConfigurationRepo({ findRulesByContest }),
      ...readers,
      memberships: createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ id: 'membership-1', leagueId: 'league-1', userId: 'user-1' })),
      }),
      // The reader is on another team than the entry's, so its picks show only once revealed.
      squadMemberships: createMockSquadMembershipRepo({ findByLeagueAndUser: jest.fn().mockResolvedValue({ ...ACTIVE_SQUAD_MEMBERSHIP, squadId: 'squad-2' }) }),
      entries: createMockEntryRepo({ findByIdWithSquad: jest.fn().mockResolvedValue({ ...DEFAULT_ENTRY_WITH_SQUAD, contestId: live.id }) }),
      picks: fakeContestEntryPickRepo({
        findByEntriesWithParticipant: jest.fn().mockResolvedValue([buildReceiptPick('pick-1', 'sep-1', 'participant-1', 'Rory McIlroy', '2026-05-01T00:00:00.000Z')]),
      }),
      now: () => now,
    }).getEntryDetail(live.id, 'entry-1', 'user-1');

    const othersPicks = async (now: Date) => (await readAt(now)).entry.participants.map((pick) => pick.pickId);
    expect(await othersPicks(new Date(KICKOFF.getTime() - 60_000))).toEqual([]);
    expect(await othersPicks(new Date(KICKOFF.getTime() + 60_000))).toEqual(['pick-1']);
    expect(gameLocks).toHaveBeenCalledWith(['game-1-g1']);
    expect(gameTimes).not.toHaveBeenCalled();
  });

  it('is closed once its game has kicked off', async () => {
    const { service } = squaresService(new Date(KICKOFF.getTime() + 60_000));

    expect(await service.areEntriesOpen(squares)).toBe(false);
  });
});

describe('ContestService.sendEntrySubmittedEmails — when picks can change until', () => {
  it('tells a lineup entrant on a later slot of an event under way that picks change until that slot\'s first game, not the event\'s past start', async () => {
    // The playoffs event started on January 1; the contest covers only the championship slot, on January 25.
    const championshipStart = new Date('2026-01-25T20:00:00.000Z');
    const contest = buildContest({
      id: 'contest-1',
      leagueId: 'league-1',
      sportEventIds: ['event-1'],
      name: 'Championship Clutch Card',
      status: ContestStatus.OPEN,
      coveredSlots: [buildCoveredSlot({ seasonSlotId: 'championship', sportEventId: 'event-1', startsAt: championshipStart })],
    });
    const sendMany = jest.fn(async (_key: string, _inputs: readonly unknown[]) => []);
    const service = buildService({
      leagues: fakeLeagueRepo({
        findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Mathworks', leagueCode: 'MATHWORKS', plan: LeaguePlan.PLATINUM }),
      }),
      users: fakeUserRepo({ findByIds: jest.fn().mockResolvedValue([RECEIPT_USER]) }),
      email: stubInstance(EmailService, { sendMany }),
      appBaseUrl: 'https://app.primetimecommissioner.com',
    });

    await service.sendEntrySubmittedEmails(receiptInput(contest, { configuration: GOLF_TIEBREAKER_CONFIGURATION }));

    const sends = z.array(z.object({ data: z.object({ receipt: z.object({ changeUntil: z.date().nullable() }) }) })).parse(sendMany.mock.calls[0]?.[1]);
    expect(expectDefined(sends[0]).data.receipt.changeUntil).toEqual(championshipStart);
  });

  it('tells an entrant on a later round of an event under way that picks change until that round\'s stored lock, reading none of the event\'s games (#3078)', async () => {
    const round2Lock = new Date('2026-04-12T17:55:00.000Z');
    const contest = buildContest({
      id: 'contest-1',
      leagueId: 'league-1',
      sportEventIds: [STARTED_EVENT.id],
      name: 'Round 2 Clutch Card',
      status: ContestStatus.OPEN,
      coveredSlots: [buildCoveredSlot({ seasonSlotId: slotOfRound(2).seasonSlotId, sportEventId: STARTED_EVENT.id, locksAt: round2Lock, isTestData: true })],
    });
    const { readers, gameLocks, slotsWithMatchupsKnown } = watchedGames([]);
    const sendMany = jest.fn(async (_key: string, _inputs: readonly unknown[]) => []);
    const service = buildService({
      leagues: fakeLeagueRepo({
        findById: jest.fn().mockResolvedValue({ id: 'league-1', name: 'Mathworks', leagueCode: 'MATHWORKS', plan: LeaguePlan.PLATINUM }),
      }),
      users: fakeUserRepo({ findByIds: jest.fn().mockResolvedValue([RECEIPT_USER]) }),
      ...readers,
      email: stubInstance(EmailService, { sendMany }),
      appBaseUrl: 'https://app.primetimecommissioner.com',
    });

    await service.sendEntrySubmittedEmails(receiptInput(contest, { configuration: GOLF_TIEBREAKER_CONFIGURATION }));

    const sends = z.array(z.object({ data: z.object({ receipt: z.object({ changeUntil: z.date().nullable() }) }) })).parse(sendMany.mock.calls[0]?.[1]);
    expect(expectDefined(sends[0]).data.receipt.changeUntil).toEqual(round2Lock);
    expect(gameLocks).not.toHaveBeenCalled();
    expect(slotsWithMatchupsKnown).not.toHaveBeenCalled();
  });
});
