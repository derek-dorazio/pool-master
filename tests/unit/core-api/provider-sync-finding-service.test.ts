import { resolveMappedParticipantFindingsJobHandler } from '../../../packages/core-api/src/modules/ingestion/findings/mapped-participant-findings-job';
import { expectDefined } from '../../support/expect-defined';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
/**
 * Sync findings (#1999): what the service raises for the sync, what a root admin's status change
 * and participant mapping do, which actions a finding offers, and the retention cleanup. The
 * repository is an in-memory double of the port; its dedupe is proved against Postgres in
 * tests/integration/core-api/sync-findings.integration.ts.
 */
import { expect } from '@jest/globals';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { testDomainEvents, testJobQueue } from '../../support/domain-events';
import { inMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaJobHandler, viaSweep } from '../../support/in-memory-background-jobs';
import type { ProviderSyncFindingRepository, SlotNamePatternChoice } from '@poolmaster/shared/db';
import {
  JobStartedAs,
  AdminOverrideFact,
  BackgroundJobType,
  ParticipantStatus,
  ParticipantType,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  ProviderSyncKind,
  ProviderSyncRunStatus,
  providerSyncFindingActions,
  providerSyncFindingSubjectMismatch,
  isResettleFindingKind,
  SlotKind,
  Sport,
  type SportLeagueParticipant,
  type ProviderSyncFinding,
  type BackgroundJobRequest,
  type ProviderSyncFindingRaise,
  ProviderCode,
  type ProviderRowRef,
  AutoWriteFlag,
} from '@poolmaster/shared/domain';
import {
  ProviderSyncFindingService,
  type ProviderSyncFindingServiceDeps,
} from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { SyncFindingRetention } from '../../../packages/core-api/src/modules/ingestion/findings/sync-finding-retention';
import { buildProviderMapping, buildSportLeague } from '../../factories';
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { fakeLogger } from '../../support/fake-logger';
import { syncedBy } from '../../support/selected-mapping';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { syncFindingActionDefinitions, syncFindingKindDefinitions, withKindDefinition } from '../../support/sync-finding-definitions';
import { TEST_TUNING } from '../../support/system-config';

const NOW = new Date('2027-04-15T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60_000;
const PROVIDER = balldontlieTestProvider();
/** The Provider row the findings name (#3421). */
const PROVIDER_ROW: ProviderRowRef = { id: PROVIDER.id, code: PROVIDER.code };
/** A second Provider row, for questions at several. */
const PROVIDER_TWO: ProviderRowRef = { id: 'provider-two', code: ProviderCode.POOLMASTER };
const LEAGUE = { id: 'league-1', name: 'PGA TOUR', sport: Sport.GOLF, sportUrlSegment: 'golf' };

function finding(overrides: Partial<ProviderSyncFinding> = {}): ProviderSyncFinding {
  return withKindDefinition({
    id: 'finding-1',
    kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
    severity: ProviderSyncFindingSeverity.WARNING,
    status: ProviderSyncFindingStatus.OPEN,
    sportLeague: LEAGUE,
    sportEvent: null, sportLeagueSeason: null, match: null,
    provider: { id: PROVIDER.id, name: PROVIDER.name, namesOurKeys: false },
    providerValue: 'golfer-9',
    providerSeasonPlace: null,
    providerValueName: 'Avery Hart',
    reason: null,
    reasonCount: null,
    syncKind: null,
    participant: null,
    seasonSlot: null,
    cup: null,
    adminOverride: null,
    competition: null,
    waiveNote: null,
    firstSeenAt: NOW,
    lastSeenAt: NOW,
    seenCount: 1,
    statusChangedAt: NOW,
    statusChangedBy: null,
    ...overrides,
  });
}

function participant(overrides: Partial<SportLeagueParticipant> = {}): SportLeagueParticipant {
  return {
    id: 'participant-1', createdAt: NOW, updatedAt: NOW, sportLeagueId: LEAGUE.id, ranking: null, name: 'Avery Hart',
    participantType: ParticipantType.INDIVIDUAL, status: ParticipantStatus.ACTIVE,
    ...overrides,
  };
}

/** The repository's resolve questions (#2979). */
type ResolveQuestion = Extract<keyof ProviderSyncFindingRepository, `resolveOpen${string}`>;

/** The findings table in memory: raise opens every finding it is given, as a new subject would. */
function inMemoryFindings(rows: ProviderSyncFinding[] = []) {
  const raised: ProviderSyncFindingRaise[][] = [];
  // The follow-up jobs each raise wrote with its findings (#3060).
  const raisedJobs: BackgroundJobRequest[][] = [];
  // Each resolve recorded as `{ <question>: <its subject> }`, so a test says which question was asked.
  const resolved: Array<Partial<Record<ResolveQuestion, unknown>>> = [];
  const escalated: Array<{ question: unknown; severity: ProviderSyncFindingSeverity }> = [];
  const resolve = (name: ResolveQuestion) => async (question: unknown) => { resolved.push({ [name]: question }); return 0; };
  const repository: ProviderSyncFindingRepository = {
    raise: async (raises, _seenAt, jobs = []) => {
      raised.push([...raises]);
      raisedJobs.push([...jobs]);
      return raises.map((raise, index) => ({ id: `raised-${String(index)}`, kind: raise.kind, severity: raise.severity, sportLeagueId: raise.sportLeagueId }));
    },
    countOpen: async () => 0,
    hasOpenOfOverride: async () => false,
    countOpenByLeagueAndSeverity: async () => [],
    findFailedSyncs: async () => [],
    findOpenStartFindings: async () => [],
    countOpenNotAboutOverridesByLeague: async (severities) => {
      const counts = new Map<string, number>();
      for (const row of rows) {
        if (row.status === ProviderSyncFindingStatus.OPEN && severities.includes(row.severity) && row.adminOverride === null) counts.set(row.sportLeague.id, (counts.get(row.sportLeague.id) ?? 0) + 1);
      }
      return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([sportLeagueId, count]) => ({ sportLeagueId, count }));
    },
    openAboutOverrides: async (severities) => rows.flatMap((row) => (row.status === ProviderSyncFindingStatus.OPEN && severities.includes(row.severity) && row.adminOverride !== null
      ? [{ id: row.id, sportLeagueId: row.sportLeague.id, adminOverride: row.adminOverride }]
      : [])),
    countOpenOfSeveritiesBySubject: async (sportLeagueId, severities) => {
      const bySeasonSlot = new Map<string, number>();
      const bySportEvent = new Map<string, number>();
      for (const row of rows) {
        if (row.sportLeague.id !== sportLeagueId || row.status !== ProviderSyncFindingStatus.OPEN || !severities.includes(row.severity)) continue;
        if (row.seasonSlot !== null) bySeasonSlot.set(row.seasonSlot.id, (bySeasonSlot.get(row.seasonSlot.id) ?? 0) + 1);
        if (row.sportEvent !== null) bySportEvent.set(row.sportEvent.id, (bySportEvent.get(row.sportEvent.id) ?? 0) + 1);
      }
      return { bySeasonSlot, bySportEvent };
    },
    findOpenLeagueValues: async () => new Set<string>(),
    // The setup checks read it, never the findings service.
    findOpenOfLeagueKinds: async () => [],
    resolveOpenBelowError: async () => 0,
    // The field game write resolves it, never the findings service.
    resolveEventRoundNotScored: async () => 0,
    resolveOpenOfEvent: resolve('resolveOpenOfEvent'),
    resolveOpenOfEventAtProvider: resolve('resolveOpenOfEventAtProvider'),
    resolveOpenOfEventAtProviderExceptValues: resolve('resolveOpenOfEventAtProviderExceptValues'),
    resolveOpenOfEventValues: resolve('resolveOpenOfEventValues'),
    resolveOpenOfEventMatches: resolve('resolveOpenOfEventMatches'),
    resolveOpenOfEventAndMatch: resolve('resolveOpenOfEventAndMatch'),
    resolveOpenOfSyncRun: resolve('resolveOpenOfSyncRun'),
    resolveOpenOfProviders: resolve('resolveOpenOfProviders'),
    resolveOpenOfLeaguesAtSyncKind: resolve('resolveOpenOfLeaguesAtSyncKind'),
    resolveOpenOfProviderExceptLeagueSyncKinds: resolve('resolveOpenOfProviderExceptLeagueSyncKinds'),
    resolveOpenOfProviderExceptValues: resolve('resolveOpenOfProviderExceptValues'),
    resolveOpenOfProviderExceptSeasons: resolve('resolveOpenOfProviderExceptSeasons'),
    resolveOpenOfProviderExceptSlots: resolve('resolveOpenOfProviderExceptSlots'),
    resolveOpenOfProviderEventsExceptSlots: resolve('resolveOpenOfProviderEventsExceptSlots'),
    resolveOpenOfSeasonSlots: resolve('resolveOpenOfSeasonSlots'),
    // The slot status writer calls it, never the findings service.
    resolveOpenOfSlotFinish: resolve('resolveOpenOfSlotFinish'),
    resolveOpenOfSeasonSlotNotSeenSince: resolve('resolveOpenOfSeasonSlotNotSeenSince'),
    // The Season writer calls it, never the findings service.
    resolveOpenOfSeason: resolve('resolveOpenOfSeason'),
    resolveOpenOfCup: resolve('resolveOpenOfCup'),
    resolveOpenOfOverrides: resolve('resolveOpenOfOverrides'),
    resolveOpenOfLeagues: resolve('resolveOpenOfLeagues'),
    resolveOpenOfLeagueExceptParticipants: resolve('resolveOpenOfLeagueExceptParticipants'),
    resolveOpenOfLeagueAtProvider: resolve('resolveOpenOfLeagueAtProvider'),
    resolveOpenOfLeagueAtProviderNotSeenSince: resolve('resolveOpenOfLeagueAtProviderNotSeenSince'),
    resolveOpenOfLeagueValues: resolve('resolveOpenOfLeagueValues'),
    resolveOpenOfLeagueCompetitionValues: resolve('resolveOpenOfLeagueCompetitionValues'),
    resolveOpenOfLeagueExceptValues: resolve('resolveOpenOfLeagueExceptValues'),
    resolveOpenOfLeagueWithoutEventValues: resolve('resolveOpenOfLeagueWithoutEventValues'),
    resolveOpenOfCompetitionWithoutEventExceptValues: resolve('resolveOpenOfCompetitionWithoutEventExceptValues'),
    resolveOpenOfLeagueSlots: resolve('resolveOpenOfLeagueSlots'),
    resolveOpenOfSeasonValueExceptSlots: resolve('resolveOpenOfSeasonValueExceptSlots'),
    resolveOpenOfSeasonEventsExceptValues: resolve('resolveOpenOfSeasonEventsExceptValues'),
    resolveOpenMovedSubjects: resolve('resolveOpenMovedSubjects'),
    escalateOpenOfLeagueValues: async (question, severity) => { escalated.push({ question, severity }); return 0; },
    findAll: async () => rows,
    findOpenOfLeagueValues: async () => rows.filter((row) => row.status === ProviderSyncFindingStatus.OPEN),
    findById: async (id) => rows.find((row) => row.id === id) ?? null,
    setStatus: async (id, change) => {
      const row = rows.find((candidate) => candidate.id === id);
      // Moved only while it still holds the status the admin saw (#3022).
      if (row === undefined || row.status !== change.from) return null;
      Object.assign(row, { status: change.status, waiveNote: change.waiveNote, statusChangedAt: change.changedAt, statusChangedBy: { id: change.changedByUserId, firstName: 'Root', lastName: 'Admin', username: 'root', email: 'root@example.test' } });
      return row;
    },
    deleteResolvedBatchBefore: async () => 0,
  };
  return { repository, rows, raised, raisedJobs, resolved, escalated };
}

/** The PGA's NAME_PATTERN definitions through its mapping to BALLDONTLIE, and the patterns added (#2011). */
function inMemorySlotPatterns() {
  const mappingId = 'pga-balldontlie';
  const slots: SlotNamePatternChoice[] = [{ slotDefinitionId: 'masters', key: 'MASTERS', slotKind: SlotKind.TOURNAMENT, weekNumber: null, name: 'Masters Tournament', patterns: ['masters tournament'] }];
  const added: Array<{ sportLeagueId: string; sportLeagueProviderMappingId: string; slotDefinitionId: string; pattern: string }> = [];
  const definitions: ProviderSyncFindingServiceDeps['slotDefinitions'] = {
    findEventsMappingAt: async (sportLeagueId, providerId) => (sportLeagueId === LEAGUE.id && providerId === PROVIDER.id ? mappingId : null),
    findNames: async (ids) => slots.filter((slot) => ids.includes(slot.slotDefinitionId)).map(({ patterns: _patterns, ...slot }) => slot),
  };
  const patterns: ProviderSyncFindingServiceDeps['slotNamePatterns'] = {
    findSlotNamePatterns: async (asked) => (asked === mappingId ? slots.flatMap(({ slotDefinitionId, patterns: of }) => of.map((pattern) => ({ slotDefinitionId, pattern }))) : []),
    addSlotNamePattern: async (input) => {
      if (slots.some((slot) => slot.patterns.includes(input.pattern))) return 'TAKEN';
      added.push(input);
      return 'ADDED';
    },
  };
  return { definitions, patterns, added };
}

function service(overrides: Partial<ProviderSyncFindingServiceDeps> = {}) {
  const table = inMemoryFindings();
  const revisionsRaised: { seasonSlotIds: readonly string[]; at: Date }[] = [];
  const patterns = inMemorySlotPatterns();
  const bound: [string, string, string][] = [];
  const logger = fakeLogger();
  const deps: ProviderSyncFindingServiceDeps = {
    repository: table.repository,
    providers: providerRowsReading([PROVIDER]),
    participants: {
      findById: async (id) => (id === 'participant-1' ? participant() : id === 'elsewhere' ? participant({ id, sportLeagueId: 'league-2', name: 'Kai Moss' }) : null),
      bindProviderMapping: async (participantId, providerId, externalId) => {
        bound.push([participantId, providerId, externalId]);
        return { id: 'mapping-1', participantId, sportLeagueId: LEAGUE.id, participantType: ParticipantType.INDIVIDUAL, providerId, providerName: PROVIDER.name, externalId, mappedAt: NOW, createdAt: NOW, updatedAt: NOW };
      },
    },
    jobs: testJobQueue(),
    ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
    domainEvents: testDomainEvents(),
    slotRevisions: { raiseResultsRevision: async (seasonSlotIds, at) => { revisionsRaised.push({ seasonSlotIds, at }); } },
    kindDefinitions: syncFindingKindDefinitions,
    actionDefinitions: syncFindingActionDefinitions,
    slotDefinitions: patterns.definitions,
    slotNamePatterns: patterns.patterns,
    // Every finding offers its kind's actions here; what an override offers is AdminOverrideOffers' own test.
    offers: { findingOffersOf: async (rows) => new Map(rows.map((row) => [row.id, { actions: providerSyncFindingActions(row), kickoffGame: null, slotStart: null }])) },
    // No Re-settle waits unless a test queues one.
    queuedJobs: { queuedRunAtOf: async () => new Map() },
    now: () => NOW,
    logger,
    ...overrides,
  };
  return { findings: calledVia(new ProviderSyncFindingService(deps), viaJobHandler), table, bound, logger, patterns, revisionsRaised };
}

describe('ProviderSyncFindingService.countNeedingAction', () => {
  it('counts the OPEN errors and warnings in all and per sport league, leaving out an OPEN information-only finding, a resolved error and a league with none', async () => {
    const otherLeague = { ...LEAGUE, id: 'league-2', name: 'Other league' };
    const quietLeague = { ...LEAGUE, id: 'league-3', name: 'Quiet league' };
    const table = inMemoryFindings([
      finding({ id: 'error', severity: ProviderSyncFindingSeverity.ERROR }),
      finding({ id: 'warning', severity: ProviderSyncFindingSeverity.WARNING }),
      finding({ id: 'other-warning', severity: ProviderSyncFindingSeverity.WARNING, sportLeague: otherLeague }),
      finding({ id: 'info', severity: ProviderSyncFindingSeverity.INFO, sportLeague: quietLeague }),
      finding({ id: 'resolved', severity: ProviderSyncFindingSeverity.ERROR, status: ProviderSyncFindingStatus.RESOLVED, sportLeague: quietLeague }),
    ]);

    expect(await service({ repository: table.repository }).findings.countNeedingAction()).toEqual({
      total: 3,
      sportLeagues: [{ sportLeagueId: LEAGUE.id, count: 2 }, { sportLeagueId: 'league-2', count: 1 }].sort((a, b) => a.sportLeagueId.localeCompare(b.sportLeagueId)),
    });
  });

  it('counts the open findings about the overrides of one row once, however many of its facts have findings, and another row\'s again (#3284 slices 7+8)', async () => {
    const about = (id: string, fact: AdminOverrideFact, subjectId: string) => finding({ id, severity: ProviderSyncFindingSeverity.WARNING, kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, adminOverride: { id: `override-${id}`, fact, subjectId } });
    const table = inMemoryFindings([
      about('side-periods', AdminOverrideFact.GAME_PERIOD_SCORES, 'side-1'),
      about('side-final', AdminOverrideFact.GAME_SIDE_SCORE, 'side-1'),
      about('other-side', AdminOverrideFact.GAME_SIDE_SCORE, 'side-2'),
      finding({ id: 'warning', severity: ProviderSyncFindingSeverity.WARNING }),
    ]);

    expect(await service({ repository: table.repository }).findings.countNeedingAction()).toEqual({ total: 3, sportLeagues: [{ sportLeagueId: LEAGUE.id, count: 3 }] });
  });
});

describe('providerSyncFindingActions', () => {
  it('offers an OPEN unmapped participant its map action, then resolve and waive', () => {
    expect(providerSyncFindingActions(withKindDefinition({ reason: null, kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, status: ProviderSyncFindingStatus.OPEN, provider: null })))
      .toEqual([ProviderSyncFindingAction.MAP_PARTICIPANT, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE]);
  });

  it('offers an OPEN missing webhook secret only resolve and waive, since its fix is outside the app', () => {
    expect(providerSyncFindingActions(withKindDefinition({ reason: null, kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, status: ProviderSyncFindingStatus.OPEN, provider: null })))
      .toEqual([ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE]);
  });

  it('offers an OPEN postponed game with no new date its complete-slot action first, then resolve and waive', () => {
    expect(providerSyncFindingActions(withKindDefinition({ reason: null, kind: ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE, status: ProviderSyncFindingStatus.OPEN, provider: null })))
      .toEqual([ProviderSyncFindingAction.COMPLETE_SLOT, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE]);
  });

  it('offers every OPEN Re-settle kind Re-settle first, then resolve and waive, and offers it on no other kind', () => {
    const resettled = syncFindingKindDefinitions.allDefinitions().filter(isResettleFindingKind).map((definition) => definition.code);
    for (const kind of resettled) {
      expect(providerSyncFindingActions(withKindDefinition({ reason: null, kind, status: ProviderSyncFindingStatus.OPEN, provider: null })))
        .toEqual([ProviderSyncFindingAction.RESETTLE, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE]);
    }
    const offering = Object.values(ProviderSyncFindingKind)
      .filter((kind) => providerSyncFindingActions(withKindDefinition({ reason: null, kind, status: ProviderSyncFindingStatus.OPEN, provider: null })).includes(ProviderSyncFindingAction.RESETTLE));
    expect(offering.sort()).toEqual([...resettled].sort());
  });

  it('offers a resolved or waived finding only reopen', () => {
    for (const status of [ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingStatus.WAIVED]) {
      expect(providerSyncFindingActions(withKindDefinition({ reason: null, kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, status, provider: null }))).toEqual([ProviderSyncFindingAction.REOPEN]);
    }
  });
});

describe('providerSyncFindingActions for an unmapped value of a provider that names our keys (#3282)', () => {
  const UNMAPPED_VALUE_KINDS = [
    ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED,
    ProviderSyncFindingKind.CONFERENCE_UNMAPPED,
    ProviderSyncFindingKind.DIVISION_UNMAPPED,
    ProviderSyncFindingKind.SEED_GROUP_UNMAPPED,
    ProviderSyncFindingKind.POSITION_UNMAPPED,
  ];
  const provider = (namesOurKeys: boolean) => ({ id: 'provider-1', name: 'A provider', namesOurKeys });

  it('offers writing the league\'s identity mappings first on an OPEN unmapped slot value, conference, division, seed group or position code, and on no other kind', () => {
    const offering = Object.values(ProviderSyncFindingKind)
      .filter((kind) => providerSyncFindingActions(withKindDefinition({ reason: null, kind, status: ProviderSyncFindingStatus.OPEN, provider: provider(true) }))[0] === ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS);

    expect(offering.sort()).toEqual([...UNMAPPED_VALUE_KINDS].sort());
  });

  it('does not offer it for a provider whose values are its own, for a finding about no provider, or once the finding is closed', () => {
    for (const kind of UNMAPPED_VALUE_KINDS) {
      expect(providerSyncFindingActions(withKindDefinition({ reason: null, kind, status: ProviderSyncFindingStatus.OPEN, provider: provider(false) }))).not.toContain(ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS);
      expect(providerSyncFindingActions(withKindDefinition({ reason: null, kind, status: ProviderSyncFindingStatus.OPEN, provider: null }))).not.toContain(ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS);
      expect(providerSyncFindingActions(withKindDefinition({ reason: null, kind, status: ProviderSyncFindingStatus.RESOLVED, provider: provider(true) }))).toEqual([ProviderSyncFindingAction.REOPEN]);
    }
  });
});

describe('providerSyncFindingActions for missing rating history', () => {
  it('offers an OPEN rating history finding its re-run action first, then resolve and waive', () => {
    expect(providerSyncFindingActions(withKindDefinition({ reason: null, kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, status: ProviderSyncFindingStatus.OPEN, provider: null })))
      .toEqual([ProviderSyncFindingAction.RERUN_RATINGS, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE]);
  });
});

describe('a finding kind\'s own-row subject columns', () => {
  const mismatchOf = (raise: Parameters<typeof providerSyncFindingSubjectMismatch>[0]) => providerSyncFindingSubjectMismatch(raise, syncFindingKindDefinitions.definitionOf(raise.kind));

  it('declares for every kind which of our own rows it names: the rating and roster-team findings their team, the slot findings (the three a Re-settle corrects, the two a FINAL\'s champion raises, the unnamed-event finding, the missing first game, the missing final box score, the undated and conference-less slots, the slots with no start time or no games at their start, the slot finished and not settled, the slot no event plays, the finished slot the feed lists an event for, and the event\'s rounds neither scored nor called off, and the week still waiting on its poll, among them) their slot, the cup findings their cup, the unmapped seed group its competition, and the Season schedule not stated complete its Season, and the series whose Games do not fit it its match', () => {
    // A raise naming none of our rows fits every kind but those that declare one; each of those
    // fits once it names exactly its own columns.
    const columns = ['participantId', 'seasonSlotId', 'cupId', 'adminOverrideId', 'sportLeagueCompetitionId', 'sportLeagueSeasonId', 'sportEventRoundMatchId'] as const;
    const subsets = Array.from({ length: 2 ** columns.length - 1 }, (_, index) => index + 1).map((mask) => columns.filter((_, index) => (mask & (1 << index)) !== 0));
    const needing = Object.values(ProviderSyncFindingKind).filter((kind) => mismatchOf({ kind }) !== null);
    const fitting = needing.map((kind) => [kind, subsets
      .filter((subset) => mismatchOf({ kind, ...Object.fromEntries(subset.map((column) => [column, 'row-1'])) }) === null)
      .map((subset) => subset.join('+'))
      .join('|')]);

    expect(needing.sort()).toEqual([
      ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING,
      ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON,
      ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED,
      ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT,
      ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT,
      ProviderSyncFindingKind.SLOT_HAS_NO_GAMES,
      ProviderSyncFindingKind.TIEBREAKER_GAME_REPLACED,
      ProviderSyncFindingKind.EVENT_NAME_MISSING,
      ProviderSyncFindingKind.CHAMPION_UNDETERMINED,
      ProviderSyncFindingKind.CHAMPION_CHANGED,
      ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING,
      ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST,
      ProviderSyncFindingKind.FIRST_GAME_NOT_FOUND,
      ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING,
      ProviderSyncFindingKind.SLOT_DATES_NEEDED,
      ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING,
      ProviderSyncFindingKind.START_TIME_MISSING,
      ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START,
      ProviderSyncFindingKind.SLOT_NOT_SETTLED,
      ProviderSyncFindingKind.SLOT_NOT_PLAYED,
      ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT,
      ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE,
      ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED,
      ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE,
      ProviderSyncFindingKind.ADMIN_FILL_REPLACED,
      ProviderSyncFindingKind.SEED_GROUP_UNMAPPED,
      ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT,
      ProviderSyncFindingKind.POLL_MISSING,
    ].sort());
    expect(Object.fromEntries(fitting)).toEqual({
      [ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING]: 'participantId',
      [ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE]: 'adminOverrideId',
      [ProviderSyncFindingKind.ADMIN_FILL_REPLACED]: 'adminOverrideId',
      [ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON]: 'participantId',
      [ProviderSyncFindingKind.TIEBREAKER_GAME_REPLACED]: 'seasonSlotId',
      [ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED]: 'seasonSlotId',
      [ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING]: 'seasonSlotId+cupId',
      [ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST]: 'cupId',
      [ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT]: 'seasonSlotId',
      [ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT]: 'seasonSlotId',
      [ProviderSyncFindingKind.SLOT_HAS_NO_GAMES]: 'seasonSlotId',
      [ProviderSyncFindingKind.EVENT_NAME_MISSING]: 'seasonSlotId',
      [ProviderSyncFindingKind.CHAMPION_UNDETERMINED]: 'seasonSlotId',
      [ProviderSyncFindingKind.CHAMPION_CHANGED]: 'seasonSlotId',
      [ProviderSyncFindingKind.FIRST_GAME_NOT_FOUND]: 'seasonSlotId',
      [ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING]: 'seasonSlotId',
      [ProviderSyncFindingKind.SLOT_DATES_NEEDED]: 'seasonSlotId',
      [ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING]: 'seasonSlotId',
      [ProviderSyncFindingKind.START_TIME_MISSING]: 'seasonSlotId',
      [ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START]: 'seasonSlotId',
      [ProviderSyncFindingKind.SLOT_NOT_SETTLED]: 'seasonSlotId',
      [ProviderSyncFindingKind.SLOT_NOT_PLAYED]: 'seasonSlotId',
      [ProviderSyncFindingKind.POLL_MISSING]: 'seasonSlotId',
      [ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT]: 'seasonSlotId',
      [ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE]: 'sportLeagueSeasonId',
      [ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED]: 'seasonSlotId',
      [ProviderSyncFindingKind.SEED_GROUP_UNMAPPED]: 'sportLeagueCompetitionId',
      [ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT]: 'sportEventRoundMatchId',
    });
  });

  it('lets a player-not-in-Game finding name the team the feed\'s line gave or none, and refuses it a slot', () => {
    const kind = ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME;

    expect(mismatchOf({ kind })).toBeNull();
    expect(mismatchOf({ kind, participantId: 'team-1' })).toBeNull();
    expect(mismatchOf({ kind, seasonSlotId: 'slot-1' })).toMatch(/has no seasonSlotId/);
  });

  it.each([
    ['leaves out the team its kind names', { kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING }],
    ['sets a slot its kind does not name', { kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, participantId: 'team-1', seasonSlotId: 'slot-1' }],
    ['leaves out the slot its kind names', { kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED }],
    ['sets a participant on a kind about what the feed sent', { kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, participantId: 'participant-1' }],
  ] as const)('refuses a raise that %s, writing none of its batch', async (_case, subject) => {
    const { findings, table } = service();
    const raise: ProviderSyncFindingRaise = {
      severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: LEAGUE.id, sportEventId: null, providerId: null, providerValue: null, providerValueName: null, ...subject,
    };
    const fine: ProviderSyncFindingRaise = { ...raise, kind: ProviderSyncFindingKind.SEASON_MISSING, participantId: null, seasonSlotId: null };

    await expect(findings.raise([fine, raise])).rejects.toMatchObject({ name: 'ProviderSyncFindingSubjectError' });
    expect(table.raised).toEqual([]);
  });
});

describe('ProviderSyncFindingService raising', () => {
  it('raises one WARNING per unmapped feed id on the league, from the feed\'s Provider row, with the feed\'s name', async () => {
    const { findings, table } = service();

    await findings.raiseUnmappedParticipants({
      sportLeagueId: LEAGUE.id,
      provider: PROVIDER_ROW,
      participants: [{ externalId: 'golfer-9', name: 'Avery Hart' }, { externalId: 'golfer-10', name: null }],
    });

    expect(table.raised).toEqual([[
      { kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: LEAGUE.id, sportEventId: null, providerId: PROVIDER.id, providerValue: 'golfer-9', providerValueName: 'Avery Hart' },
      { kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: LEAGUE.id, sportEventId: null, providerId: PROVIDER.id, providerValue: 'golfer-10', providerValueName: null },
    ]]);
  });

  it('raises nothing when every feed id is mapped', async () => {
    const { findings, table } = service();

    await findings.raiseUnmappedParticipants({ sportLeagueId: LEAGUE.id, provider: PROVIDER_ROW, participants: [] });

    expect(table.raised).toEqual([]);
  });

  it('logs ingestion.syncFinding.errorOpened for each ERROR the raise opens, which the alarm counts, and not for a WARNING', async () => {
    const { findings, logger } = service();

    await findings.raise([
      { kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: LEAGUE.id, sportEventId: null, providerId: PROVIDER.id, providerValue: null, providerValueName: null },
      { kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: LEAGUE.id, sportEventId: null, providerId: PROVIDER.id, providerValue: 'g', providerValueName: null },
    ]);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      { action: 'ingestion.syncFinding.errorOpened', findingId: 'raised-0', kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, sportLeagueId: LEAGUE.id },
      expect.any(String),
    );
  });

  it('raises a missing webhook secret ERROR on each league the Provider syncs, and resolves it on every league it no longer syncs', async () => {
    const { findings, table } = service();

    await findings.checkWebhookSecrets({
      syncedLeagues: [
        buildSportLeague({ id: 'nfl', syncProviders: syncedBy(buildProviderMapping({ providerCode: PROVIDER.code }))}),
        buildSportLeague({ id: 'unsynced', syncProviders: []}),
      ],
      isMissingSecret: () => true,
    });

    // A league the Provider no longer syncs has its finding resolved (#2070).
    expect(table.resolved).toEqual([{ resolveOpenOfProviders: { kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, providers: [{ provider: PROVIDER_ROW, exceptSportLeagueIds: ['nfl'] }] } }]);
    expect(table.raised).toEqual([[
      { kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: 'nfl', sportEventId: null, providerId: PROVIDER.id, providerValue: null, providerValueName: null },
    ]]);
  });

  it('resolves every Provider\'s missing webhook secret findings in one statement, however many Providers there are, each keeping the leagues it still syncs (#3150)', async () => {
    const other = { ...PROVIDER, id: 'provider-other', code: 'OTHER' as typeof PROVIDER.code };
    const { findings, table } = service({ providers: providerRowsReading([PROVIDER, other]) });

    await findings.checkWebhookSecrets({
      syncedLeagues: [buildSportLeague({ id: 'nfl', syncProviders: syncedBy(buildProviderMapping({ providerCode: PROVIDER.code }))})],
      isMissingSecret: (provider) => provider.id === PROVIDER.id,
    });

    expect(table.resolved).toEqual([{ resolveOpenOfProviders: { kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, providers: [{ provider: PROVIDER_ROW, exceptSportLeagueIds: ['nfl'] }, { provider: { id: other.id, code: other.code } }] } }]);
  });

  it('resolves a Provider\'s missing webhook secret findings once its secret is set or its webhooks are off', async () => {
    const { findings, table } = service();

    await findings.checkWebhookSecrets({ syncedLeagues: [buildSportLeague({ id: 'nfl' })], isMissingSecret: () => false });

    expect(table.raised).toEqual([]);
    expect(table.resolved).toEqual([{ resolveOpenOfProviders: { kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, providers: [{ provider: PROVIDER_ROW }] } }]);
  });
});

describe('ProviderSyncFindingService findings about a root admin\'s overrides (#3281)', () => {
  it('raises one WARNING naming each override an automatic write flagged and no provider: FEED_DISAGREES_WITH_OVERRIDE for a held correction, ADMIN_FILL_REPLACED for a replaced fill', async () => {
    const { findings, table } = service();

    await findings.raiseOverrideFlags({
      sportLeagueId: LEAGUE.id,
      sportEventId: 'event-1',
      flags: [{ overrideId: 'override-1', flag: AutoWriteFlag.FEED_DISAGREES }, { overrideId: 'override-2', flag: AutoWriteFlag.FILL_REPLACED }],
    });

    const raise = { severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: LEAGUE.id, sportEventId: 'event-1', providerId: null, providerValue: null, providerValueName: null };
    expect(table.raised).toEqual([[
      { ...raise, kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, adminOverrideId: 'override-1' },
      { ...raise, kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, adminOverrideId: 'override-2' },
    ]]);
  });

  it('raises nothing for a write that flagged no override', async () => {
    const { findings, table } = service();

    await findings.raiseOverrideFlags({ sportLeagueId: LEAGUE.id, sportEventId: 'event-1', flags: [] });

    expect(table.raised).toEqual([]);
  });

  it('resolves the open FEED_DISAGREES_WITH_OVERRIDE of the overrides that closed, leaving a replaced fill\'s finding for the admin', async () => {
    const { findings, table } = service();

    await findings.resolveOfClosedOverrides(['override-1', 'override-2']);

    expect(table.resolved).toEqual([{ resolveOpenOfOverrides: { kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, adminOverrideIds: ['override-1', 'override-2'], resolvedByUserId: null } }]);
  });

  it('resolves one override\'s open finding of the kind in the root admin\'s name when the admin rules on it', async () => {
    const { findings, table } = service();

    await findings.resolveOfOverrideByAdmin(ProviderSyncFindingKind.ADMIN_FILL_REPLACED, 'override-1', 'admin-1');

    expect(table.resolved).toEqual([{ resolveOpenOfOverrides: { kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, adminOverrideIds: ['override-1'], resolvedByUserId: 'admin-1' } }]);
  });

  it('answers whether an override has an open finding of the kind, as its repository says for that override and kind', async () => {
    const { findings, table } = service();
    const hasOpenOfOverride = jest.spyOn(table.repository, 'hasOpenOfOverride').mockResolvedValue(true);

    await expect(findings.overrideHasOpenFinding(ProviderSyncFindingKind.ADMIN_FILL_REPLACED, 'override-1')).resolves.toBe(true);

    expect(hasOpenOfOverride).toHaveBeenCalledWith({ kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, adminOverrideId: 'override-1' });
  });
});

describe('ProviderSyncFindingService findings a sync raises and resolves under the Provider row it read (#3406)', () => {
  const raise = { kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: LEAGUE.id, sportEventId: 'event-1', providerValue: 'g1', providerValueName: null };

  it('raises each under the Provider row given, and raises none for nothing to raise', async () => {
    const { findings, table } = service();

    await findings.raiseOfProvider(PROVIDER_ROW, [raise]);
    await findings.raiseOfProvider(PROVIDER_ROW, []);

    expect(table.raised).toEqual([[{ ...raise, providerId: PROVIDER.id }]]);
  });

  it('resolves the Provider\'s load overdue findings no longer held but for the leagues and sync kinds still overdue, and those a load of a kind is for, asking nothing for a load for no league', async () => {
    const { findings, table } = service();
    const held = [{ sportLeagueId: LEAGUE.id, syncKind: ProviderSyncKind.SCORES }];

    await findings.resolveLoadOverdueNoLongerHeld(PROVIDER_ROW, held);
    await findings.resolveLoadOverdueOfLoad(PROVIDER_ROW, { sportLeagueIds: [LEAGUE.id], syncKind: ProviderSyncKind.FIELD });
    await findings.resolveLoadOverdueOfLoad(PROVIDER_ROW, { sportLeagueIds: [], syncKind: ProviderSyncKind.FIELD });

    expect(table.resolved).toEqual([
      { resolveOpenOfProviderExceptLeagueSyncKinds: { kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE, provider: PROVIDER_ROW, except: held } },
      { resolveOpenOfLeaguesAtSyncKind: { kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE, provider: PROVIDER_ROW, sportLeagueIds: [LEAGUE.id], syncKind: ProviderSyncKind.FIELD } },
    ]);
  });

  it('resolves the Provider\'s open Game findings and league findings no longer held, and the subjects a finding moved from, asking nothing for no subjects', async () => {
    const { findings, table } = service();
    const subjects = [{ sportEventId: 'event-1', providerValue: 'g1', participantId: null }];

    await findings.resolveGameFindingsNoLongerHeld(ProviderSyncFindingKind.GAME_KICKOFF_MISSING, PROVIDER_ROW, ['g1']);
    await findings.resolveLeagueFindingsNoLongerHeld(ProviderSyncFindingKind.NEXT_SEASON_MISSING, PROVIDER_ROW, [LEAGUE.id]);
    await findings.resolveMovedSubjectsOfProvider(PROVIDER_ROW, { kind: ProviderSyncFindingKind.GAME_MOVED, sportLeagueId: LEAGUE.id, subjects });
    await findings.resolveMovedSubjectsOfProvider(PROVIDER_ROW, { kind: ProviderSyncFindingKind.GAME_MOVED, sportLeagueId: LEAGUE.id, subjects: [] });

    expect(table.resolved).toEqual([
      { resolveOpenOfProviderExceptValues: { kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, provider: PROVIDER_ROW, exceptProviderValues: ['g1'] } },
      { resolveOpenOfProviders: { kind: ProviderSyncFindingKind.NEXT_SEASON_MISSING, providers: [{ provider: PROVIDER_ROW, exceptSportLeagueIds: [LEAGUE.id] }] } },
      { resolveOpenMovedSubjects: { kind: ProviderSyncFindingKind.GAME_MOVED, sportLeagueId: LEAGUE.id, provider: PROVIDER_ROW, subjects } },
    ]);
  });
});

describe('ProviderSyncFindingService resolving what a sync found fixed (#2476)', () => {
  it('resolves an event\'s OPEN findings about the Games a sync found fixed, and touches none for no Game', async () => {
    const { findings, table } = service();
    const input = { kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, sportLeagueId: LEAGUE.id, sportEventId: 'event-1', providerValues: ['g1'] };

    await findings.resolveOfEventValuesOfProvider(PROVIDER_ROW, input);
    await findings.resolveOfEventValuesOfProvider(PROVIDER_ROW, { ...input, providerValues: [] });

    expect(table.resolved).toEqual([{ resolveOpenOfEventValues: { ...input, provider: PROVIDER_ROW } }]);
  });

  it('resolves an event\'s OPEN findings about the series matches a score sync found its Games fit, and touches none for no match (#3656)', async () => {
    const { findings, table } = service();
    const input = { kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT, sportLeagueId: LEAGUE.id, sportEventId: 'event-1', sportEventRoundMatchIds: ['match-1'] };

    await findings.resolveOfEventMatchesOfProvider(PROVIDER_ROW, input);
    await findings.resolveOfEventMatchesOfProvider(PROVIDER_ROW, { ...input, sportEventRoundMatchIds: [] });

    expect(table.resolved).toEqual([{ resolveOpenOfEventMatches: { ...input, provider: PROVIDER_ROW } }]);
  });

  it('resolves an event\'s OPEN findings about the event alone or the one match a root admin\'s entry was on, at any Provider (#3833)', async () => {
    const { findings, table } = service();
    const input = { kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, sportLeagueId: LEAGUE.id, sportEventId: 'event-1', sportEventRoundMatchId: 'match-1' };

    await findings.resolveOfEventAndMatch(input);

    expect(table.resolved).toEqual([{ resolveOpenOfEventAndMatch: input }]);
  });
});

describe('ProviderSyncFindingService rate-limit findings', () => {
  it('raises one PROVIDER_RATE_LIMITED finding per league at the severity the streak reached there', async () => {
    const { findings, table } = service();

    await findings.raiseProviderRateLimited({
      provider: PROVIDER_ROW,
      leagues: [{ sportLeagueId: 'nfl', severity: ProviderSyncFindingSeverity.ERROR }, { sportLeagueId: 'pga', severity: ProviderSyncFindingSeverity.WARNING }],
    });

    expect(table.raised).toEqual([[
      { kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: 'nfl', sportEventId: null, providerId: PROVIDER.id, providerValue: null, providerValueName: null },
      { kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: 'pga', sportEventId: null, providerId: PROVIDER.id, providerValue: null, providerValueName: null },
    ]]);
  });

  it('logs ingestion.syncFinding.errorOpened for an ERROR that escalates an open WARNING, not only one newly opened, so the alarm hears it', async () => {
    const { findings, table, logger } = service();
    table.repository.raise = async () => [];

    await findings.raiseProviderRateLimited({ provider: PROVIDER_ROW, leagues: [{ sportLeagueId: 'nfl', severity: ProviderSyncFindingSeverity.ERROR }] });

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ingestion.syncFinding.errorOpened', kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED, sportLeagueId: 'nfl', escalated: true }),
      expect.any(String),
    );
  });

  it('logs no error for a WARNING, and raises nothing for no leagues', async () => {
    const { findings, table, logger } = service();

    await findings.raiseProviderRateLimited({ provider: PROVIDER_ROW, leagues: [{ sportLeagueId: 'nfl', severity: ProviderSyncFindingSeverity.WARNING }] });
    await findings.raiseProviderRateLimited({ provider: PROVIDER_ROW, leagues: [] });

    expect(table.raised).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('resolves only the Provider\'s rate-limit findings when it answers again', async () => {
    const { findings, table } = service();

    await findings.resolveProviderRateLimited(PROVIDER_ROW);

    expect(table.resolved).toEqual([{ resolveOpenOfProviders: { kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED, providers: [{ provider: PROVIDER_ROW }] } }]);
  });});

describe('ProviderSyncFindingService league resolves by source', () => {
  it('resolves only the named league\'s open findings of the kind against the Provider row named', async () => {
    const { findings, table } = service();

    await findings.resolveOfLeagueOfProvider(PROVIDER_ROW, { kind: ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN, sportLeagueId: 'nfl' });

    expect(table.resolved).toEqual([{ resolveOpenOfLeagueAtProvider: { kind: ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN, sportLeagueId: 'nfl', provider: PROVIDER_ROW } }]);
  });

  it('resolves only the league\'s findings of the kind last raised before the time given, for a whole-league check that raised again what it still found', async () => {
    const { findings, table } = service();
    const runStartedAt = new Date('2026-12-05T00:00:00Z');

    await findings.resolveOfLeagueOfProviderNotSeenSince(PROVIDER_ROW, { kind: ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON, sportLeagueId: 'nfl', lastSeenBefore: runStartedAt });

    expect(table.resolved).toEqual([{ resolveOpenOfLeagueAtProviderNotSeenSince: { kind: ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON, sportLeagueId: 'nfl', provider: PROVIDER_ROW, lastSeenBefore: runStartedAt } }]);
  });

  it('resolves the Provider\'s slot findings of the kind given but those of the Season slots still holding it', async () => {
    const { findings, table } = service();

    await findings.resolveSlotFindingsNoLongerHeld(ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, PROVIDER_ROW, ['week-9']);
    await findings.resolveSlotFindingsNoLongerHeld(ProviderSyncFindingKind.START_TIME_MISSING, PROVIDER_ROW, ['week-10']);

    expect(table.resolved).toEqual([
      { resolveOpenOfProviderExceptSlots: { kind: ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, provider: PROVIDER_ROW, exceptSeasonSlotIds: ['week-9'] } },
      { resolveOpenOfProviderExceptSlots: { kind: ProviderSyncFindingKind.START_TIME_MISSING, provider: PROVIDER_ROW, exceptSeasonSlotIds: ['week-10'] } },
    ]);
  });

  it('resolves the Provider\'s EVENT_ROUND_NOT_SCORED findings about the events the check read but those of an event and slot still holding it (#3523)', async () => {
    const { findings, table } = service();

    await findings.resolveEventRoundsNotScoredNoLongerHeld(PROVIDER_ROW, { sportEventIds: ['open', 'masters'], held: [{ sportEventId: 'masters', seasonSlotId: 'masters-week' }] });

    expect(table.resolved).toEqual([
      { resolveOpenOfProviderEventsExceptSlots: { kind: ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED, provider: PROVIDER_ROW, sportEventIds: ['open', 'masters'], except: [{ sportEventId: 'masters', seasonSlotId: 'masters-week' }] } },
    ]);
  });

  it('turns the open findings of the given provider values to the new severity under the Provider row given, and touches none when no value is given', async () => {
    const { findings, table } = service();

    await findings.escalateOfProvider(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, sportLeagueId: 'pga', providerValues: ['players'], severity: ProviderSyncFindingSeverity.WARNING });
    await findings.escalateOfProvider(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, sportLeagueId: 'pga', providerValues: [], severity: ProviderSyncFindingSeverity.WARNING });

    expect(table.escalated).toEqual([{
      question: { kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, sportLeagueId: 'pga', provider: PROVIDER_ROW, providerValues: ['players'] },
      severity: ProviderSyncFindingSeverity.WARNING,
    }]);
  });
});

describe('ProviderSyncFindingService league questions under the Provider row (#2979, #3406)', () => {
  const league = { kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED, sportLeagueId: 'pga' };
  const asked = [
    { name: 'resolveValuesOfProvider', ask: (findings: ProviderSyncFindingService, from: ProviderRowRef) => findings.resolveValuesOfProvider(from, { ...league, providerValues: ['masters'] }), question: { resolveOpenOfLeagueValues: { ...league, providers: [PROVIDER_ROW], providerValues: ['masters'] } } },
    { name: 'resolveValuesWithoutEventOfProvider', ask: (findings: ProviderSyncFindingService, from: ProviderRowRef) => findings.resolveValuesWithoutEventOfProvider(from, { ...league, providerValues: ['2027'] }), question: { resolveOpenOfLeagueWithoutEventValues: { ...league, provider: PROVIDER_ROW, providerValues: ['2027'] } } },
    { name: 'resolveOfProviderExceptValues', ask: (findings: ProviderSyncFindingService, from: ProviderRowRef) => findings.resolveOfProviderExceptValues(from, { ...league, exceptProviderValues: ['63'] }), question: { resolveOpenOfLeagueExceptValues: { ...league, provider: PROVIDER_ROW, exceptProviderValues: ['63'] } } },
    { name: 'resolveSlotsOfProvider', ask: (findings: ProviderSyncFindingService, from: ProviderRowRef) => findings.resolveSlotsOfProvider(from, { ...league, seasonSlotIds: ['final'] }), question: { resolveOpenOfLeagueSlots: { ...league, provider: PROVIDER_ROW, seasonSlotIds: ['final'] } } },
    {
      name: 'resolveSeasonValueOfProviderExceptSlots',
      ask: (findings: ProviderSyncFindingService, from: ProviderRowRef) => findings.resolveSeasonValueOfProviderExceptSlots(from, { ...league, providerValue: '2027', exceptSeasonSlotIds: ['week-3'] }),
      question: { resolveOpenOfSeasonValueExceptSlots: { ...league, provider: PROVIDER_ROW, providerValue: '2027', exceptSeasonSlotIds: ['week-3'] } },
    },
    {
      name: 'resolveSeasonEventsOfProviderExceptValues',
      ask: (findings: ProviderSyncFindingService, from: ProviderRowRef) => findings.resolveSeasonEventsOfProviderExceptValues(from, { ...league, sportLeagueSeasonId: 'season-2027', exceptProviderValues: ['open'] }),
      question: { resolveOpenOfSeasonEventsExceptValues: { ...league, provider: PROVIDER_ROW, sportLeagueSeasonId: 'season-2027', exceptProviderValues: ['open'] } },
    },
  ];

  it.each(asked)('$name asks its own repository question at the Provider row given', async ({ ask, question }) => {
    const { findings, table } = service();

    await ask(findings, PROVIDER_ROW);

    expect(table.resolved).toEqual([question]);
  });

  it('asks one repository question at every Provider row given, for values and for values within a competition (the identity action at every provider naming our keys, #3288)', async () => {
    const { findings, table } = service();
    const competitionValues = [{ sportLeagueCompetitionId: 'east', providerValue: 'A' }];

    await findings.resolveValuesOfProviders([PROVIDER_ROW, PROVIDER_TWO], { ...league, providerValues: ['masters'] });
    await findings.resolveCompetitionValuesOfProviders([PROVIDER_ROW, PROVIDER_TWO], { ...league, competitionValues });

    expect(table.resolved).toEqual([
      { resolveOpenOfLeagueValues: { ...league, providers: [PROVIDER_ROW, PROVIDER_TWO], providerValues: ['masters'] } },
      { resolveOpenOfLeagueCompetitionValues: { ...league, providers: [PROVIDER_ROW, PROVIDER_TWO], competitionValues } },
    ]);
  });
});

describe('ProviderSyncFindingService for a provider switch\'s re-map (#2032)', () => {
  it('holds the given feed ids that have an open REMAP_PLAYER_UNMATCHED finding of the league against the Provider, asking for that kind only', async () => {
    const table = inMemoryFindings();
    const asked: unknown[] = [];
    const { findings } = service({ repository: { ...table.repository, findOpenLeagueValues: async (filter) => { asked.push(filter); return new Set(['33']); } } });

    const held = await findings.playersHeldForMapping({ sportLeagueId: 'nfl', provider: PROVIDER_ROW, providerValues: ['33', '34'] });

    expect([...held]).toEqual(['33']);
    expect(asked).toEqual([{ kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED, sportLeagueId: 'nfl', provider: PROVIDER_ROW, providerValues: ['33', '34'] }]);
  });
});

describe('ProviderSyncFindingService after a Re-settle (18.B)', () => {
  it('resolves the slot\'s open findings of each kind a Re-settle corrects, and only those naming the slot last seen before it began', async () => {
    const { findings, table } = service();

    await findings.resolveResettledSlot('slot-1', NOW);

    expect(table.resolved).toEqual([
      { resolveOpenOfSeasonSlotNotSeenSince: { kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, seasonSlotId: 'slot-1', lastSeenBefore: NOW } },
      { resolveOpenOfSeasonSlotNotSeenSince: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: 'slot-1', lastSeenBefore: NOW } },
      { resolveOpenOfSeasonSlotNotSeenSince: { kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT, seasonSlotId: 'slot-1', lastSeenBefore: NOW } },
    ]);
  });
});

describe('ProviderSyncFindingService views of Re-settle findings (#3088)', () => {
  const slot = (id: string) => ({ id, name: null, slotKind: SlotKind.TOURNAMENT, weekNumber: null });
  const changed = (id: string, seasonSlotId: string, status: ProviderSyncFinding['status'] = ProviderSyncFindingStatus.OPEN) =>
    finding({ id, kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, providerValue: null, providerValueName: null, seasonSlot: slot(seasonSlotId), status });
  const dueAt = new Date(NOW.getTime() + 30 * 60_000);

  it('says when the slot\'s waiting Re-settle is due on each finding that offers Re-settle, in one read for them all, and nothing where none waits', async () => {
    // The first slot asked about (slot-1) has a Re-settle waiting; the second has none.
    const queuedRunAtOf = jest.fn(async (keys: readonly string[]) => new Map(keys.slice(0, 1).map((key) => [key, dueAt] as const)));
    const { findings } = service({ queuedJobs: { queuedRunAtOf } });

    const views = await findings.viewsOf([changed('waiting', 'slot-1'), changed('none-waiting', 'slot-2'), finding({ id: 'unmapped' })]);

    expect(views.map((view) => [view.finding.id, view.resettleQueuedAt])).toEqual([['waiting', dueAt], ['none-waiting', null], ['unmapped', null]]);
    expect(queuedRunAtOf).toHaveBeenCalledTimes(1);
    expect(queuedRunAtOf.mock.calls[0]?.[0]).toHaveLength(2);
  });

  it('says nothing of a waiting Re-settle on a resolved finding, which offers no Re-settle', async () => {
    const queuedRunAtOf = jest.fn(async (keys: readonly string[]) => new Map(keys.map((key) => [key, dueAt] as const)));
    const { findings } = service({ queuedJobs: { queuedRunAtOf } });

    const [view] = await findings.viewsOf([changed('resolved', 'slot-1', ProviderSyncFindingStatus.RESOLVED)]);

    expect(view.resettleQueuedAt).toBeNull();
  });
});

describe('ProviderSyncFindingService for one Season slot (#2158)', () => {
  it('resolves the slot\'s open findings of the one kind it names, and no other slot\'s', async () => {
    const { findings, table } = service();

    await findings.resolveOfSeasonSlot({ kind: ProviderSyncFindingKind.CHAMPION_UNDETERMINED, seasonSlotId: 'final-1' });

    expect(table.resolved).toEqual([{ resolveOpenOfSeasonSlots: { kind: ProviderSyncFindingKind.CHAMPION_UNDETERMINED, seasonSlotIds: ['final-1'] } }]);
  });

  it('resolves several slots\' open findings of one kind in one statement, and touches none for no slots', async () => {
    const { findings, table } = service();

    await expect(findings.resolveOfSeasonSlots({ kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING, seasonSlotIds: [] })).resolves.toBe(0);
    await findings.resolveOfSeasonSlots({ kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING, seasonSlotIds: ['slot-1', 'slot-2'] });

    expect(table.resolved).toEqual([{ resolveOpenOfSeasonSlots: { kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING, seasonSlotIds: ['slot-1', 'slot-2'] } }]);
  });
});

/** A finding on a Season slot of the event, of `kind`. */
function slotRaise(kind: ProviderSyncFindingKind, seasonSlotId: string): ProviderSyncFindingRaise {
  return { kind, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: LEAGUE.id, sportEventId: 'event-1', providerId: null, providerValue: null, providerValueName: null, seasonSlotId };
}

describe('ProviderSyncFindingService raising a correction to a settled slot (#3060)', () => {
  it('raises each corrected slot\'s results revision once and writes, with the findings, one settle job of each due a quiet window out, however many of its findings the batch raises', async () => {
    const { findings, table, revisionsRaised } = service();

    await findings.raise([
      slotRaise(ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, 'slot-1'),
      slotRaise(ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT, 'slot-1'),
      slotRaise(ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT, 'slot-2'),
    ]);

    // Due half an hour out: corrections in that window join it.
    const due = new Date(NOW.getTime() + 30 * 60 * 1000);
    expect(table.raisedJobs).toHaveLength(1);
    expect(table.raisedJobs[0]?.map((job) => [job.type, job.payload, job.runAt, job.dedupeKey])).toEqual([
      [BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId: 'slot-1', sportEventId: 'event-1', settleAt: due.toISOString() }, due, 'SETTLE_SLOT_CONTESTS:slot-1'],
      [BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId: 'slot-2', sportEventId: 'event-1', settleAt: due.toISOString() }, due, 'SETTLE_SLOT_CONTESTS:slot-2'],
    ]);
    expect(revisionsRaised).toEqual([{ seasonSlotIds: ['slot-1', 'slot-2'], at: NOW }]);
  });

  it('raises no results revision and writes no settle job for a completed slot whose games stopped completing it, a finding raised again on every sync, nor for any other finding', async () => {
    const { findings, table, revisionsRaised } = service();

    await findings.raise([slotRaise(ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, 'slot-1')]);
    await findings.raise([slotRaise(ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, 'slot-1')]);
    await findings.raiseUnmappedParticipants({ sportLeagueId: LEAGUE.id, provider: PROVIDER_ROW, participants: [{ externalId: 'golfer-9', name: 'Avery Hart' }] });

    expect(table.raisedJobs).toEqual([[], [], []]);
    expect(revisionsRaised).toEqual([]);
  });
});

describe('ProviderSyncFindingService for several sport leagues (#2922)', () => {
  it('resolves several sport leagues\' open findings of one kind in one statement, and touches none for no leagues', async () => {
    const { findings, table } = service();

    await expect(findings.resolveOfLeagues({ kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, sportLeagueIds: [] })).resolves.toBe(0);
    await findings.resolveOfLeagues({ kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, sportLeagueIds: ['nfl', 'nba'] });

    expect(table.resolved).toEqual([{ resolveOpenOfLeagues: { kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, sportLeagueIds: ['nfl', 'nba'] } }]);
  });
});

describe('The resolve mapped participant findings job', () => {
  const payload = { sportLeagueId: 'nfl', provider: PROVIDER_ROW, externalIds: ['p-1'] };

  it('keeps how many findings it resolved on the job', async () => {
    await expect(resolveMappedParticipantFindingsJobHandler({ resolveMappedParticipants: async () => 2 })(payload)).resolves.toEqual({ changedCount: 2 });
  });

  it('leaves no Activity row when the mapped ids had no open finding', async () => {
    await expect(resolveMappedParticipantFindingsJobHandler({ resolveMappedParticipants: async () => 0 })(payload)).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });
});

describe('ProviderSyncFindingService mapped participants', () => {
  it('resolves the league\'s unmapped participant findings of exactly the feed ids a mapping named', async () => {
    const { findings, table } = service();

    await findings.resolveMappedParticipants({ sportLeagueId: 'nfl', provider: PROVIDER_ROW, externalIds: ['p-1', 'p-2'] });

    expect(table.resolved).toEqual([{ resolveOpenOfLeagueValues: { kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, sportLeagueId: 'nfl', providers: [PROVIDER_ROW], providerValues: ['p-1', 'p-2'] } }]);
  });
});

describe('ProviderSyncFindingService event checks (#1999)', () => {
  const subject = { kind: ProviderSyncFindingKind.NO_PROVIDER_PARTICIPANTS, sportLeagueId: 'nfl', sportEventId: 'week-1' };
  const check = { ...subject, provider: PROVIDER_ROW };

  it('raises a WARNING on the event when the sync found the problem', async () => {
    const { findings, table } = service();

    await findings.checkEvent({ ...check, found: true });

    expect(table.raised).toEqual([[{ ...subject, providerId: PROVIDER.id, severity: ProviderSyncFindingSeverity.WARNING, providerValue: null, providerValueName: null }]]);
    expect(table.resolved).toEqual([]);
  });

  it('resolves the event\'s open finding of the kind, and only that event\'s, when the sync did not find it', async () => {
    const { findings, table } = service();

    await findings.checkEvent({ ...check, found: false });

    expect(table.raised).toEqual([]);
    expect(table.resolved).toEqual([{ resolveOpenOfEventAtProvider: check }]);
  });
});

describe('ProviderSyncFindingService run outcome checks (#2092)', () => {
  const run = { id: 'run-1', kind: ProviderSyncKind.FIELD, providerId: PROVIDER.id, providerCode: PROVIDER.code, sportLeagueId: 'nfl', sportEventId: 'week-1' };
  const sync = { sportLeagueId: 'nfl', sportEventId: 'week-1', syncKind: ProviderSyncKind.FIELD };
  const raisedOf = (kind: ProviderSyncFindingKind) => ({ ...sync, kind, providerId: PROVIDER.id, severity: ProviderSyncFindingSeverity.ERROR, providerValue: null, providerValueName: null, syncRunId: 'run-1' });
  const resolvedOf = (kinds: ProviderSyncFindingKind[]) => ({ resolveOpenOfSyncRun: { ...sync, kinds, provider: PROVIDER_ROW } });
  const BOTH_KINDS = [ProviderSyncFindingKind.SYNC_FAILED, ProviderSyncFindingKind.SYNC_ROWS_FAILED];

  it('raises an ERROR on the run\'s league, event, Provider and sync kind, naming the run, when the run failed, and logs it for the alarm', async () => {
    const { findings, table, logger } = service();

    await findings.checkRunOutcome(run, ProviderSyncRunStatus.FAILED);

    expect(table.raised).toEqual([[raisedOf(ProviderSyncFindingKind.SYNC_FAILED)]]);
    // It says nothing of single rows, so an open SYNC_ROWS_FAILED stays.
    expect(table.resolved).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.errorOpened', kind: ProviderSyncFindingKind.SYNC_FAILED }), expect.any(String));
  });

  it('resolves only that sync\'s two findings, on that event, when the run completed', async () => {
    const { findings, table } = service();

    await findings.checkRunOutcome(run, ProviderSyncRunStatus.COMPLETED);

    expect(table.raised).toEqual([]);
    expect(table.resolved).toEqual([resolvedOf(BOTH_KINDS)]);
  });

  it('raises one SYNC_ROWS_FAILED saying how many rows when the run completed with item errors, and resolves SYNC_FAILED, since the sync ran (#4494)', async () => {
    const { findings, table } = service();

    await findings.checkRunOutcome(run, ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, 3);

    expect(table.raised).toEqual([[{ ...raisedOf(ProviderSyncFindingKind.SYNC_ROWS_FAILED), reason: null, reasonCount: 3 }]]);
    expect(table.resolved).toEqual([resolvedOf([ProviderSyncFindingKind.SYNC_FAILED])]);
  });

  it('resolves a league\'s events sync failure as the one with no event', async () => {
    const { findings, table } = service();

    await findings.checkRunOutcome({ ...run, kind: ProviderSyncKind.EVENTS, sportEventId: null }, ProviderSyncRunStatus.COMPLETED);

    expect(table.resolved).toEqual([{ resolveOpenOfSyncRun: { ...sync, sportEventId: null, syncKind: ProviderSyncKind.EVENTS, kinds: BOTH_KINDS, provider: PROVIDER_ROW } }]);
  });

  it('checks nothing for a run with no sport league of ours', async () => {
    const { findings, table } = service();

    await findings.checkRunOutcome({ ...run, sportLeagueId: null }, ProviderSyncRunStatus.FAILED);

    expect(table.raised).toEqual([]);
    expect(table.resolved).toEqual([]);
  });

  it('logs, and does not throw, when the findings write fails, since the run\'s outcome is already recorded', async () => {
    const { findings, table, logger } = service();
    table.repository.resolveOpenOfSyncRun = async () => { throw new Error('connection reset'); };

    await expect(findings.checkRunOutcome(run, ProviderSyncRunStatus.COMPLETED)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.checkFailed' }), expect.any(String));
  });
});

describe('ProviderSyncFindingService event participant checks (#2223)', () => {
  const subject = { kind: ProviderSyncFindingKind.FIELD_TEAM_WITHOUT_GAME, sportLeagueId: 'ncaamf', sportEventId: 'bowls' };
  const byRow = { ...subject, provider: PROVIDER_ROW };

  it('raises a WARNING per participant found, named by its feed id and name, and resolves the event\'s other open findings of the kind', async () => {
    const { findings, table } = service();

    await findings.checkEventParticipantsOfProvider({ ...byRow, found: [{ externalId: 'team-7', name: 'Ducks' }, { externalId: 'team-9', name: 'Hoosiers' }] });

    expect(table.resolved).toEqual([{ resolveOpenOfEventAtProviderExceptValues: { ...byRow, exceptProviderValues: ['team-7', 'team-9'] } }]);
    expect(table.raised).toEqual([[
      { ...subject, providerId: PROVIDER.id, severity: ProviderSyncFindingSeverity.WARNING, providerValue: 'team-7', providerValueName: 'Ducks' },
      { ...subject, providerId: PROVIDER.id, severity: ProviderSyncFindingSeverity.WARNING, providerValue: 'team-9', providerValueName: 'Hoosiers' },
    ]]);
  });

  it('resolves every open finding of the kind on the event when none is found, and raises nothing', async () => {
    const { findings, table } = service();

    await findings.checkEventParticipantsOfProvider({ ...byRow, found: [] });

    expect(table.resolved).toEqual([{ resolveOpenOfEventAtProviderExceptValues: { ...byRow, exceptProviderValues: [] } }]);
    expect(table.raised).toEqual([]);
  });
});

describe('ProviderSyncFindingService reads', () => {
  it('lists every finding and answers one by id, each with the actions it offers now', async () => {
    const table = inMemoryFindings([finding()]);
    const { findings } = service({ repository: table.repository });
    const view = { finding: finding(), actions: providerSyncFindingActions(finding()), kickoffGame: null, slotStart: null, resettleQueuedAt: null };

    await expect(findings.list()).resolves.toEqual([view]);
    await expect(findings.get('finding-1')).resolves.toEqual(view);
  });

  it('answers each finding with the actions the override offers decide, asking once for the whole list', async () => {
    const table = inMemoryFindings([finding({ id: 'one' }), finding({ id: 'two' })]);
    const asked: string[][] = [];
    const { findings } = service({
      repository: table.repository,
      offers: { findingOffersOf: async (rows) => { asked.push(rows.map((row) => row.id)); return new Map([['one', { actions: [ProviderSyncFindingAction.RESOLVE], kickoffGame: null, slotStart: null }]]); } },
    });

    const listed = await findings.list();

    expect(listed.map(({ finding: row, actions }) => [row.id, actions])).toEqual([['one', [ProviderSyncFindingAction.RESOLVE]], ['two', []]]);
    expect(asked).toEqual([['one', 'two']]);
  });

  it('answers a start finding with the Game its kickoff entry fills, as the offers name it, and every other finding with none (#3497)', async () => {
    const table = inMemoryFindings([finding({ id: 'kickoff' }), finding({ id: 'other' })]);
    const game = { id: 'game-1', sportEventId: 'event-1', kickoff: null, kickoffPrecision: null, kickoffOverrideId: null };
    const { findings } = service({
      repository: table.repository,
      offers: { findingOffersOf: async () => new Map([['kickoff', { actions: [ProviderSyncFindingAction.ENTER_KICKOFF], kickoffGame: game, slotStart: null }]]) },
    });

    const listed = await findings.list();

    expect(listed.map(({ finding: row, kickoffGame }) => [row.id, kickoffGame])).toEqual([['kickoff', game], ['other', null]]);
  });

  it('lists the most serious first by the severity\'s declared order, keeping the repository\'s most-recently-seen order within a severity', async () => {
    const { ERROR, WARNING, INFO } = ProviderSyncFindingSeverity;
    const table = inMemoryFindings([
      finding({ id: 'info-newest', severity: INFO }),
      finding({ id: 'warning-newer', severity: WARNING }),
      finding({ id: 'error-newer', severity: ERROR }),
      finding({ id: 'warning-older', severity: WARNING }),
      finding({ id: 'error-older', severity: ERROR }),
    ]);

    const listed = await service({ repository: table.repository }).findings.list();

    expect(listed.map((row) => row.finding.id)).toEqual(['error-newer', 'error-older', 'warning-newer', 'warning-older', 'info-newest']);
  });

  it('answers 404 SYNC_FINDING_NOT_FOUND for an unknown finding', async () => {
    await expect(service().findings.get('missing')).rejects.toMatchObject({ code: 'SYNC_FINDING_NOT_FOUND'});
  });
});

describe('ProviderSyncFindingService.changeStatus', () => {
  it('waives an OPEN finding with its trimmed note, as the admin who did it', async () => {
    const table = inMemoryFindings([finding()]);
    const { findings } = service({ repository: table.repository });

    const saved = await findings.changeStatus('finding-1', { seenStatus: ProviderSyncFindingStatus.OPEN, action: ProviderSyncFindingAction.WAIVE, waiveNote: '  An amateur  ', userId: 'admin-1' });

    expect(saved.finding).toMatchObject({ status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'An amateur', statusChangedAt: NOW, statusChangedBy: { id: 'admin-1' } });
  });

  it('refuses a waive with no note as 422 SYNC_FINDING_WAIVE_NOTE_REQUIRED, and leaves the finding OPEN', async () => {
    const table = inMemoryFindings([finding()]);
    const { findings } = service({ repository: table.repository });

    await expect(findings.changeStatus('finding-1', { seenStatus: ProviderSyncFindingStatus.OPEN, action: ProviderSyncFindingAction.WAIVE, waiveNote: '   ', userId: 'admin-1' }))
      .rejects.toMatchObject({ code: 'SYNC_FINDING_WAIVE_NOTE_REQUIRED'});
    expect(table.rows[0]?.status).toBe(ProviderSyncFindingStatus.OPEN);
  });

  it('resolves an OPEN finding and clears any note; reopening a waived one clears its note too', async () => {
    const table = inMemoryFindings([finding(), finding({ id: 'waived', status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Accepted' })]);
    const { findings } = service({ repository: table.repository });

    await expect(findings.changeStatus('finding-1', { seenStatus: ProviderSyncFindingStatus.OPEN, action: ProviderSyncFindingAction.RESOLVE, waiveNote: 'ignored', userId: 'admin-1' }))
      .resolves.toMatchObject({ finding: { status: ProviderSyncFindingStatus.RESOLVED, waiveNote: null } });
    await expect(findings.changeStatus('waived', { seenStatus: ProviderSyncFindingStatus.WAIVED, action: ProviderSyncFindingAction.REOPEN, waiveNote: null, userId: 'admin-1' }))
      .resolves.toMatchObject({ finding: { status: ProviderSyncFindingStatus.OPEN, waiveNote: null } });
  });

  it('refuses an action the finding does not offer now as 409 SYNC_FINDING_ACTION_NOT_OFFERED', async () => {
    const table = inMemoryFindings([finding()]);
    const { findings } = service({ repository: table.repository });

    await expect(findings.changeStatus('finding-1', { seenStatus: ProviderSyncFindingStatus.OPEN, action: ProviderSyncFindingAction.REOPEN, waiveNote: null, userId: 'admin-1' }))
      .rejects.toMatchObject({ code: 'SYNC_FINDING_ACTION_NOT_OFFERED'});
  });

  it('answers 404 when the finding is gone by the time its status is saved', async () => {
    const table = inMemoryFindings([finding()]);
    const { findings } = service({ repository: { ...table.repository, setStatus: async (id) => { table.rows.splice(table.rows.findIndex((row) => row.id === id), 1); return null; } } });

    await expect(findings.changeStatus('finding-1', { seenStatus: ProviderSyncFindingStatus.OPEN, action: ProviderSyncFindingAction.RESOLVE, waiveNote: null, userId: 'admin-1' }))
      .rejects.toMatchObject({ code: 'SYNC_FINDING_NOT_FOUND'});
  });
});

describe('ProviderSyncFindingService, a status the admin saw that has changed (#3022)', () => {
  it('refuses a waive from the OPEN the admin saw once the sync resolved the finding, with 409 SYNC_FINDING_STATUS_CHANGED, writing nothing', async () => {
    const table = inMemoryFindings([finding({ status: ProviderSyncFindingStatus.RESOLVED })]);
    const { findings } = service({ repository: table.repository });

    await expect(findings.changeStatus('finding-1', { seenStatus: ProviderSyncFindingStatus.OPEN, action: ProviderSyncFindingAction.WAIVE, waiveNote: 'Never scores', userId: 'admin-1' }))
      .rejects.toMatchObject({ code: 'SYNC_FINDING_STATUS_CHANGED'});
    expect(table.rows[0]).toMatchObject({ status: ProviderSyncFindingStatus.RESOLVED, waiveNote: null });
  });

  it('answers 409 SYNC_FINDING_STATUS_CHANGED when the sync resolves the finding between the read and the write, leaving it RESOLVED', async () => {
    const table = inMemoryFindings([finding()]);
    const { findings } = service({ repository: { ...table.repository, setStatus: async (id, change) => {
      // The sync's resolve commits first.
      Object.assign(expectDefined(table.rows.find((row) => row.id === id)), { status: ProviderSyncFindingStatus.RESOLVED });
      return table.repository.setStatus(id, change);
    } } });

    await expect(findings.changeStatus('finding-1', { seenStatus: ProviderSyncFindingStatus.OPEN, action: ProviderSyncFindingAction.WAIVE, waiveNote: 'Never scores', userId: 'admin-1' }))
      .rejects.toMatchObject({ code: 'SYNC_FINDING_STATUS_CHANGED'});
    expect(table.rows[0]).toMatchObject({ status: ProviderSyncFindingStatus.RESOLVED, waiveNote: null });
  });
});

describe('ProviderSyncFindingService "link to existing" (#2011)', () => {
  const unmatched = (overrides: Partial<ProviderSyncFinding> = {}) => finding({
    kind: ProviderSyncFindingKind.SLOT_NAME_UNMATCHED, severity: ProviderSyncFindingSeverity.INFO, providerValue: 'the masters', providerValueName: 'The 2027 Masters', ...overrides,
  });

  it('offers LINK_SLOT, then resolve and waive, only on an open tournament name finding', () => {
    expect(providerSyncFindingActions(unmatched())).toEqual([ProviderSyncFindingAction.LINK_SLOT, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE]);
    expect(providerSyncFindingActions(unmatched({ kind: ProviderSyncFindingKind.SLOT_NAME_AMBIGUOUS }))).toEqual([ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE]);
  });

  it('lists the league\'s name-matched slot definitions through its mapping to the finding\'s Provider', async () => {
    const table = inMemoryFindings([unmatched()]);
    const { findings } = service({ repository: table.repository });

    expect(await findings.slotLinkChoices('finding-1')).toEqual([expect.objectContaining({ slotDefinitionId: 'masters', patterns: ['masters tournament'] })]);
  });

  it('adds the finding\'s normalized name as a pattern of the chosen definition and resolves the finding', async () => {
    const table = inMemoryFindings([unmatched()]);
    const { findings, patterns } = service({ repository: table.repository });

    const saved = await findings.linkSlot('finding-1', { slotDefinitionId: 'masters', userId: 'admin-1' });

    expect(patterns.added).toEqual([{ sportLeagueId: LEAGUE.id, sportLeagueProviderMappingId: 'pga-balldontlie', slotDefinitionId: 'masters', pattern: 'the masters' }]);
    expect(saved.finding).toMatchObject({ status: ProviderSyncFindingStatus.RESOLVED, statusChangedBy: { id: 'admin-1' } });
  });

  it('refuses a definition it does not offer as 404 SLOT_DEFINITION_NOT_FOUND and adds nothing', async () => {
    const table = inMemoryFindings([unmatched()]);
    const { findings, patterns } = service({ repository: table.repository });

    await expect(findings.linkSlot('finding-1', { slotDefinitionId: 'week-1', userId: 'admin-1' })).rejects.toMatchObject({ code: 'SLOT_DEFINITION_NOT_FOUND'});
    expect(patterns.added).toEqual([]);
  });

  it('refuses a name that already places a tournament as 409 SLOT_NAME_PATTERN_TAKEN and leaves the finding open', async () => {
    const table = inMemoryFindings([unmatched({ providerValue: 'masters tournament' })]);
    const { findings } = service({ repository: table.repository });

    await expect(findings.linkSlot('finding-1', { slotDefinitionId: 'masters', userId: 'admin-1' })).rejects.toMatchObject({ code: 'SLOT_NAME_PATTERN_TAKEN'});
    expect(table.rows[0].status).toBe(ProviderSyncFindingStatus.OPEN);
  });

  it('offers no slots, and links none, for a finding whose league has no mapping to its Provider or that names no Provider', async () => {
    const table = inMemoryFindings([unmatched({ id: 'other', sportLeague: { ...LEAGUE, id: 'league-2' } }), unmatched({ id: 'no-provider', provider: null })]);
    const { findings } = service({ repository: table.repository });

    expect(await findings.slotLinkChoices('other')).toEqual([]);
    expect(await findings.slotLinkChoices('no-provider')).toEqual([]);
    await expect(findings.linkSlot('other', { slotDefinitionId: 'masters', userId: 'admin-1' })).rejects.toMatchObject({ code: 'SLOT_DEFINITION_NOT_FOUND' });
  });

  it('refuses both on a finding that does not offer LINK_SLOT now as 409 SYNC_FINDING_ACTION_NOT_OFFERED', async () => {
    const table = inMemoryFindings([unmatched({ status: ProviderSyncFindingStatus.RESOLVED })]);
    const { findings } = service({ repository: table.repository });

    await expect(findings.slotLinkChoices('finding-1')).rejects.toMatchObject({ code: 'SYNC_FINDING_ACTION_NOT_OFFERED'});
    await expect(findings.linkSlot('finding-1', { slotDefinitionId: 'masters', userId: 'admin-1' })).rejects.toMatchObject({ code: 'SYNC_FINDING_ACTION_NOT_OFFERED'});
  });
});

describe('ProviderSyncFindingService.mapParticipant', () => {
  it('binds the feed\'s id to the league\'s participant under the finding\'s Provider row, and resolves the finding', async () => {
    const table = inMemoryFindings([finding()]);
    const { findings, bound } = service({ repository: table.repository });

    const saved = await findings.mapParticipant('finding-1', { participantId: 'participant-1', userId: 'admin-1' });

    expect(bound).toEqual([['participant-1', PROVIDER.id, 'golfer-9']]);
    expect(saved.finding).toMatchObject({ status: ProviderSyncFindingStatus.RESOLVED, statusChangedBy: { id: 'admin-1' } });
  });

  it('refuses a participant of another league as 422 SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE and binds nothing', async () => {
    const table = inMemoryFindings([finding()]);
    const { findings, bound } = service({ repository: table.repository });

    await expect(findings.mapParticipant('finding-1', { participantId: 'elsewhere', userId: 'admin-1' }))
      .rejects.toMatchObject({ code: 'SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE'});
    expect(bound).toEqual([]);
  });

  it('refuses an unknown participant as 404 PARTICIPANT_NOT_FOUND', async () => {
    const table = inMemoryFindings([finding()]);

    await expect(service({ repository: table.repository }).findings.mapParticipant('finding-1', { participantId: 'nobody', userId: 'admin-1' }))
      .rejects.toMatchObject({ code: 'PARTICIPANT_NOT_FOUND'});
  });

  it('refuses mapping a finding whose kind has no map action, or one already resolved, as 409', async () => {
    const table = inMemoryFindings([
      finding({ id: 'webhook', kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, providerValue: null }),
      finding({ id: 'resolved', status: ProviderSyncFindingStatus.RESOLVED }),
    ]);
    const { findings } = service({ repository: table.repository });

    for (const id of ['webhook', 'resolved']) {
      await expect(findings.mapParticipant(id, { participantId: 'participant-1', userId: 'admin-1' }))
        .rejects.toMatchObject({ code: 'SYNC_FINDING_ACTION_NOT_OFFERED'});
    }
  });

  it('fails loudly for an unmapped participant finding that names no Provider row, rather than binding under a guessed id', async () => {
    const table = inMemoryFindings([finding({ provider: null })]);
    const { findings, bound } = service({ repository: table.repository });

    await expect(findings.mapParticipant('finding-1', { participantId: 'participant-1', userId: 'admin-1' })).rejects.toThrow('names no Provider row');
    expect(bound).toEqual([]);
  });

  it('answers 404 when the finding is gone by the time it is resolved', async () => {
    const table = inMemoryFindings([finding()]);
    const { findings } = service({ repository: { ...table.repository, setStatus: async (id) => { table.rows.splice(table.rows.findIndex((row) => row.id === id), 1); return null; } } });

    await expect(findings.mapParticipant('finding-1', { participantId: 'participant-1', userId: 'admin-1' }))
      .rejects.toMatchObject({ code: 'SYNC_FINDING_NOT_FOUND'});
  });
});

describe('ProviderSyncFindingService.rerunRatingsJob', () => {
  const historyMissing = (overrides: Partial<ProviderSyncFinding> = {}) => finding({ kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, provider: null, providerValue: 'team-1', providerValueName: 'Team One', ...overrides });

  it('answers one rating of the finding\'s league, held to one waiting per league, and leaves the finding for the run to resolve', async () => {
    const jobs = inMemoryBackgroundJobs();
    const table = inMemoryFindings([historyMissing()]);
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
    const { findings } = service({ repository: table.repository, jobs: queue });

    // As the admin route does on two presses: queue the job the service answers.
    const first = await findings.rerunRatingsJob('finding-1', { userId: 'admin-1' });
    await queue.enqueueAll([first.job]);
    await queue.enqueueAll([(await findings.rerunRatingsJob('finding-1', { userId: 'admin-1' })).job]);

    expect(first.finding.finding).toMatchObject({ status: ProviderSyncFindingStatus.OPEN, provider: null });
    expect(jobs.rows.map((row) => [row.type, row.payload, row.dedupeKey])).toEqual([
      [BackgroundJobType.RATE_LEAGUE_PLAYERS, { sportLeagueId: LEAGUE.id }, `RATE_LEAGUE_PLAYERS:${LEAGUE.id}`],
    ]);
  });

  it('refuses a re-run on a finding of another kind, or one already resolved, as 409, and queues nothing', async () => {
    const jobs = inMemoryBackgroundJobs();
    const table = inMemoryFindings([finding({ id: 'unmapped' }), historyMissing({ id: 'resolved', status: ProviderSyncFindingStatus.RESOLVED })]);
    const { findings } = service({ repository: table.repository, jobs: new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart }) });

    for (const id of ['unmapped', 'resolved']) {
      await expect(findings.rerunRatingsJob(id, { userId: 'admin-1' })).rejects.toMatchObject({ code: 'SYNC_FINDING_ACTION_NOT_OFFERED'});
    }
    expect(jobs.rows).toEqual([]);
  });
});

describe('sync finding retention', () => {
  it('deletes findings resolved more than the retention days ago, in batches, until a batch comes back short', async () => {
    const befores: Date[] = [];
    const batches = [500, 3];
    const retention = calledVia(new SyncFindingRetention({
      deleteResolvedBatchBefore: async (before) => { befores.push(before); return batches.shift() ?? 0; },
    }, TEST_TUNING.kept.resolvedFindingsDays, TEST_TUNING.size.deleteBatch), viaSweep);

    const deleted = await retention.purge(NOW);

    expect(deleted).toBeGreaterThanOrEqual(3);
    expect(befores[0]).toEqual(new Date(NOW.getTime() - TEST_TUNING.kept.resolvedFindingsDays * DAY_MS));
    expect(retention.name).toBe('syncFindings');
  });
});

describe('ProviderSyncFindingService event resolves', () => {
  it('resolves the event\'s open findings of the kind whatever Provider they name, since an app check names none', async () => {
    const { findings, table } = service();

    await findings.resolveOfEvent({ kind: ProviderSyncFindingKind.FIELD_CONTEST_CANNOT_OPEN, sportLeagueId: 'nfl', sportEventId: 'playoffs-2027' });

    expect(table.resolved).toEqual([{ resolveOpenOfEvent: { kind: ProviderSyncFindingKind.FIELD_CONTEST_CANNOT_OPEN, sportLeagueId: 'nfl', sportEventId: 'playoffs-2027' } }]);
  });
});
