/**
 * Prisma adapter for ProviderSyncFindingRepository (#1999): the sync findings table, one row per
 * kind and subject (its NULLS NOT DISTINCT unique index is in the migration).
 */
import { testSlotName } from '@poolmaster/shared/display-strings';
import { Prisma } from '@prisma/client';
import type {
  BackgroundJobRepository,
  EventNameReader,
  OpenStartFinding,
  ProviderSyncFindingAboutOverride,
  ProviderSyncFindingLeagueCount,
  ProviderSyncFindingSubjectCounts,
  ProviderSyncFindingLeagueValues,
  ProviderSyncFindingMovedSubject,
  ProviderSyncFindingOpenCount,
  ProviderSyncFindingKindDefinitionReader,
  ProviderSyncFindingRepository,
  SportLeagueFailedSync,
} from '@poolmaster/shared/db';
import {
  ProviderSyncFindingStatus,
  type ProviderSyncFinding,
  type SetupCheckOpenFindings,
  ProviderSyncFindingKind,
  type ProviderSyncFindingKindDefinition,
  type ProviderSyncFindingOpened,
  type ProviderSyncFindingRaise,
  ProviderSyncFindingSeverity,
  type ProviderSyncFindingStatusChange,
  type ProviderSyncFindingOwnSubject,
  type ProviderSyncFindingSubject,
  type ProviderSyncKind,
  type ProviderSeasonPlace,
  type ProviderSeasonType,
  type EventName,
  type BackgroundJobRequest,
  type ProviderRowRef,
  onlyOne,
  adminOverrideSubjectKeyOf,
  type AdminOverrideFact,
} from '@poolmaster/shared/domain';
import { eventNameIn } from './event-names';
import { UNDECIDED_FIELD_ROUND_WHERE } from './season-slot-select';
import { mayFailOnConstraint } from '../core/unit-of-work';
import type { ClientFor, TransactionClientFor } from '../composition/model-owners';

const FINDING_INCLUDE = {
  sportLeague: { select: { id: true, name: true, sport: { select: { sport: true, urlSegment: true } } } },
  sportEvent: { select: { id: true, name: true } },
  provider: { select: { id: true, name: true, namesOurKeys: true } },
  participant: { select: { id: true, name: true } },
  seasonSlot: { select: { id: true, label: true, definition: { select: { name: true, slotKind: true, weekNumber: true } } } },
  cup: { select: { id: true, league: { select: { name: true } }, sportLeagueSeason: { select: { championshipYear: true } }, cupDefinition: { select: { nameKind: true, properName: true } } } },
  adminOverride: { select: { id: true, fact: true, sportEventId: true, seasonSlotId: true, participantId: true, sportEventRoundMatchGameId: true, sportEventRoundMatchGameSideResultId: true, sportEventParticipantId: true, sportLeagueSeasonId: true, sportEventSlotParticipantValuationId: true, sportEventRoundMatchGamePlayerStatId: true } },
  sportLeagueCompetition: { select: { id: true, code: true, name: true } },
  sportLeagueSeason: { select: { id: true, name: true } },
  sportEventRoundMatch: { select: { id: true, matchNumber: true, sportEventRound: { select: { roundNumber: true, eventSlot: { select: { seasonSlot: { select: { seriesGames: true, seriesFormat: true } } } } } } } },
  statusChangedBy: { select: { id: true, firstName: true, lastName: true, username: true, email: true } },
} as const satisfies Prisma.ProviderSyncFindingInclude;

type FindingRow = Prisma.ProviderSyncFindingGetPayload<{ include: typeof FINDING_INCLUDE }>;

/** What the findings are handed of other owners. */
export interface ProviderSyncFindingRepositoryDeps {
  /** The job queue owner's write of the jobs a raise starts. */
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
  /** The events owner's names of the events findings are about. */
  readonly eventNames: EventNameReader;
  /** What each finding kind is (#4423): attached to each finding read, and asked for the kinds of a group. */
  readonly kindDefinitions: ProviderSyncFindingKindDefinitionReader;
}

export class PrismaProviderSyncFindingRepository implements ProviderSyncFindingRepository {
  constructor(private readonly prisma: ClientFor<'ingestion'>, private readonly deps: ProviderSyncFindingRepositoryDeps) {}

  async raise(raises: readonly ProviderSyncFindingRaise[], seenAt: Date, jobs: readonly BackgroundJobRequest[] = []): Promise<ProviderSyncFindingOpened[]> {
    const bySubject = new Map(raises.map((raise) => [subjectKey(raise), raise]));
    if (bySubject.size === 0) return [];
    const raise = () => this.raiseOnce([...bySubject.values()], seenAt, jobs);
    try {
      return await raise();
    } catch (error) {
      // A second writer added the same subject between the read and the insert; the raise then tries once more.
      if (!isUniqueViolation(error)) throw error;
      return raise();
    }
  }

  private raiseOnce(raises: readonly ProviderSyncFindingRaise[], seenAt: Date, jobs: readonly BackgroundJobRequest[]): Promise<ProviderSyncFindingOpened[]> {
    return mayFailOnConstraint(() => this.prisma.$transaction(async (tx) => {
      const opened = await raiseIn(tx, raises, seenAt);
      await this.deps.jobQueue.enqueueAll(jobs);
      return opened;
    }));
  }

  async findOpenLeagueValues({ kind, sportLeagueId, provider, providerValues }: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; providerValues: readonly string[] }): Promise<Set<string>> {
    if (providerValues.length === 0) return new Set();
    const rows = await this.prisma.providerSyncFinding.findMany({
      where: { kind, sportLeagueId, providerId: provider.id, providerValue: { in: [...providerValues] }, status: ProviderSyncFindingStatus.OPEN },
      select: { providerValue: true },
    });
    return new Set(rows.flatMap((row) => (row.providerValue === null ? [] : [row.providerValue])));
  }

  async resolveOpenBelowError(filter: { sportLeagueId: string; providers: readonly ProviderRowRef[] }, resolvedAt: Date): Promise<number> {
    if (filter.providers.length === 0) return 0;
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: { sportLeagueId: filter.sportLeagueId, providerId: { in: filter.providers.map((provider) => provider.id) }, status: ProviderSyncFindingStatus.OPEN, severity: { in: [ProviderSyncFindingSeverity.WARNING, ProviderSyncFindingSeverity.INFO] } },
      data: { status: ProviderSyncFindingStatus.RESOLVED, statusChangedAt: resolvedAt, statusChangedByUserId: null },
    });
    return count;
  }

  async countOpen(filter: { sportLeagueId: string; severity: ProviderSyncFindingSeverity }): Promise<number> {
    return this.prisma.providerSyncFinding.count({ where: { sportLeagueId: filter.sportLeagueId, severity: filter.severity, status: ProviderSyncFindingStatus.OPEN } });
  }

  /**
   * Cases:
   * - kinds open: each kind's count and its first seen finding
   * - leaves-others: another league's findings, a resolved one, another kind and another severity are left out
   */
  async findOpenOfLeagueKinds(sportLeagueId: string, kinds: readonly ProviderSyncFindingKind[], severities: readonly ProviderSyncFindingSeverity[]): Promise<SetupCheckOpenFindings[]> {
    if (kinds.length === 0) return [];
    const where: Prisma.ProviderSyncFindingWhereInput = { sportLeagueId, status: ProviderSyncFindingStatus.OPEN, kind: { in: [...kinds] }, severity: { in: [...severities] } };
    const [counts, firsts] = await Promise.all([
      this.prisma.providerSyncFinding.groupBy({ by: ['kind'], where, _count: { _all: true }, orderBy: { kind: 'asc' } }),
      this.prisma.providerSyncFinding.findMany({ where, distinct: ['kind'], orderBy: [{ kind: 'asc' }, { firstSeenAt: 'asc' }, { id: 'asc' }], select: { id: true, kind: true, seasonSlotId: true, firstSeenAt: true } }),
    ]);
    const firstOf = new Map(firsts.map((first) => [first.kind, first]));
    return counts.flatMap((group) => {
      const first = firstOf.get(group.kind);
      return first === undefined ? [] : [{ kind: group.kind, kindDefinition: this.deps.kindDefinitions.definitionOf(group.kind), count: group._count._all, firstFindingId: first.id, firstSeasonSlotId: first.seasonSlotId, firstSeenAt: first.firstSeenAt }];
    });
  }

  async countOpenNotAboutOverridesByLeague(severities: readonly ProviderSyncFindingSeverity[]): Promise<ProviderSyncFindingLeagueCount[]> {
    const groups = await this.prisma.providerSyncFinding.groupBy({
      by: ['sportLeagueId'],
      where: { ...openOfSeverities(severities), adminOverrideId: null },
      _count: { _all: true },
      orderBy: { sportLeagueId: 'asc' },
    });
    return groups.map((group) => ({ sportLeagueId: group.sportLeagueId, count: group._count._all }));
  }

  async countOpenByLeagueAndSeverity(): Promise<ProviderSyncFindingOpenCount[]> {
    const groups = await this.prisma.providerSyncFinding.groupBy({
      by: ['sportLeagueId', 'severity'],
      where: { status: ProviderSyncFindingStatus.OPEN, NOT: { kind: ProviderSyncFindingKind.SYNC_FAILED, syncRunId: { not: null } } },
      _count: { _all: true },
    });
    return groups.map((group) => ({ sportLeagueId: group.sportLeagueId, severity: group.severity, count: group._count._all }));
  }

  async findFailedSyncs(): Promise<SportLeagueFailedSync[]> {
    const rows = await this.prisma.providerSyncFinding.findMany({
      relationLoadStrategy: 'join',
      where: { kind: ProviderSyncFindingKind.SYNC_FAILED, status: ProviderSyncFindingStatus.OPEN },
      select: { sportLeagueId: true, syncKind: true, lastSeenAt: true, syncRun: { select: { id: true, errorMessage: true } } },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ sportLeagueId, syncKind, lastSeenAt, syncRun }) => {
      // The migration's check gives every SYNC_FAILED finding its sync kind.
      if (syncKind === null) throw new Error(`A SYNC_FAILED finding of sport league ${sportLeagueId} has no sync kind`);
      return { sportLeagueId, syncKind, lastFailedAt: lastSeenAt, run: syncRun };
    });
  }

  async findOpenStartFindings(): Promise<OpenStartFinding[]> {
    return this.prisma.providerSyncFinding.findMany({
      where: { status: ProviderSyncFindingStatus.OPEN, kind: { in: this.kindsWith((definition) => definition.isStartFinding) } },
      select: { id: true, kind: true, status: true, sportLeagueId: true, sportEventId: true, seasonSlotId: true, providerValue: true },
      orderBy: { id: 'asc' },
    });
  }

  async openAboutOverrides(severities: readonly ProviderSyncFindingSeverity[]): Promise<ProviderSyncFindingAboutOverride[]> {
    const rows = await this.prisma.providerSyncFinding.findMany({
      where: { ...openOfSeverities(severities), adminOverrideId: { not: null } },
      select: { id: true, sportLeagueId: true, adminOverride: FINDING_INCLUDE.adminOverride },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
    });
    return rows.flatMap(({ id, sportLeagueId, adminOverride }) => (adminOverride === null ? [] : [{ id, sportLeagueId, adminOverride: findingOverrideOf(adminOverride) }]));
  }

  async countOpenOfSeveritiesBySubject(sportLeagueId: string, severities: readonly ProviderSyncFindingSeverity[]): Promise<ProviderSyncFindingSubjectCounts> {
    const groups = await this.prisma.providerSyncFinding.groupBy({
      by: ['seasonSlotId', 'sportEventId'],
      where: { ...openOfSeverities(severities), sportLeagueId, OR: [{ seasonSlotId: { not: null } }, { sportEventId: { not: null } }] },
      _count: { _all: true },
    });
    const bySeasonSlot = new Map<string, number>();
    const bySportEvent = new Map<string, number>();
    for (const group of groups) {
      if (group.seasonSlotId !== null) bySeasonSlot.set(group.seasonSlotId, (bySeasonSlot.get(group.seasonSlotId) ?? 0) + group._count._all);
      if (group.sportEventId !== null) bySportEvent.set(group.sportEventId, (bySportEvent.get(group.sportEventId) ?? 0) + group._count._all);
    }
    return { bySeasonSlot, bySportEvent };
  }

  async resolveOpenOfEvent(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, sportEventId: question.sportEventId }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfEventAtProvider(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string; provider: ProviderRowRef }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, sportEventId: question.sportEventId, providerId: question.provider.id }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfEventAtProviderExceptValues(
    question: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string; provider: ProviderRowRef; exceptProviderValues: readonly string[] },
    resolvedAt: Date,
  ): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        sportLeagueId: question.sportLeagueId, sportEventId: question.sportEventId, providerId: question.provider.id, providerValue: exceptThese(question.exceptProviderValues),
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfEventAndMatch(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string; sportEventRoundMatchId: string }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        sportLeagueId: question.sportLeagueId, sportEventId: question.sportEventId,
        OR: [{ sportEventRoundMatchId: null }, { sportEventRoundMatchId: question.sportEventRoundMatchId }],
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfEventMatches(
    question: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string; provider: ProviderRowRef; sportEventRoundMatchIds: readonly string[] },
    resolvedAt: Date,
  ): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        sportLeagueId: question.sportLeagueId, sportEventId: question.sportEventId, providerId: question.provider.id, sportEventRoundMatchId: { in: [...question.sportEventRoundMatchIds] },
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfEventValues(
    question: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string; provider: ProviderRowRef; providerValues: readonly string[] },
    resolvedAt: Date,
  ): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        sportLeagueId: question.sportLeagueId, sportEventId: question.sportEventId, providerId: question.provider.id, providerValue: { in: [...question.providerValues] },
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfSyncRun(
    question: { kinds: readonly ProviderSyncFindingKind[]; sportLeagueId: string; sportEventId: string | null; provider: ProviderRowRef; syncKind: ProviderSyncKind },
    resolvedAt: Date,
  ): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: {
        kind: { in: [...question.kinds] }, status: ProviderSyncFindingStatus.OPEN,
        sportLeagueId: question.sportLeagueId, sportEventId: question.sportEventId, providerId: question.provider.id, syncKind: question.syncKind,
      },
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfLeaguesAtSyncKind(question: { kind: ProviderSyncFindingKind; provider: ProviderRowRef; sportLeagueIds: readonly string[]; syncKind: ProviderSyncKind }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { providerId: question.provider.id, sportLeagueId: { in: [...question.sportLeagueIds] }, syncKind: question.syncKind }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfProviderExceptLeagueSyncKinds(
    question: { kind: ProviderSyncFindingKind; provider: ProviderRowRef; except: readonly { sportLeagueId: string; syncKind: ProviderSyncKind }[] },
    resolvedAt: Date,
  ): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        providerId: question.provider.id,
        syncKind: { not: null },
        // None of the pairs still held: an empty list leaves every finding with a sync kind to resolve.
        NOT: question.except.map(({ sportLeagueId, syncKind }) => ({ sportLeagueId, syncKind })),
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfProviders(question: { kind: ProviderSyncFindingKind; providers: readonly { provider: ProviderRowRef; exceptSportLeagueIds?: readonly string[] }[] }, resolvedAt: Date): Promise<number> {
    if (question.providers.length === 0) return 0;
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        OR: question.providers.map(({ provider, exceptSportLeagueIds }) => ({
          providerId: provider.id,
          ...(exceptSportLeagueIds !== undefined && { sportLeagueId: { notIn: [...exceptSportLeagueIds] } }),
        })),
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfProviderExceptValues(question: { kind: ProviderSyncFindingKind; provider: ProviderRowRef; exceptProviderValues: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { providerId: question.provider.id, providerValue: exceptThese(question.exceptProviderValues) }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfProviderExceptSlots(question: { kind: ProviderSyncFindingKind; provider: ProviderRowRef; exceptSeasonSlotIds: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { providerId: question.provider.id, seasonSlotId: exceptThese(question.exceptSeasonSlotIds) }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfProviderExceptSeasons(question: { kind: ProviderSyncFindingKind; provider: ProviderRowRef; exceptSportLeagueSeasonIds: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { providerId: question.provider.id, sportLeagueSeasonId: exceptThese(question.exceptSportLeagueSeasonIds) }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfProviderEventsExceptSlots(
    question: { kind: ProviderSyncFindingKind; provider: ProviderRowRef; sportEventIds: readonly string[]; except: readonly { sportEventId: string; seasonSlotId: string }[] },
    resolvedAt: Date,
  ): Promise<number> {
    if (question.sportEventIds.length === 0) return 0;
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        providerId: question.provider.id,
        sportEventId: { in: [...question.sportEventIds] },
        // None of the pairs still held: an empty list leaves every finding of the events read to resolve.
        NOT: question.except.map(({ sportEventId, seasonSlotId }) => ({ sportEventId, seasonSlotId })),
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfSeasonSlots(question: { kind: ProviderSyncFindingKind; seasonSlotIds: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { seasonSlotId: { in: [...question.seasonSlotIds] } }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfSlotFinish(seasonSlotIds: readonly string[], resolvedAt: Date): Promise<number> {
    if (seasonSlotIds.length === 0) return 0;
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: { kind: { in: this.kindsWith((definition) => definition.resolvesOnSlotFinish) }, status: ProviderSyncFindingStatus.OPEN, seasonSlotId: { in: [...seasonSlotIds] } },
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfSeasonSlotNotSeenSince(question: { kind: ProviderSyncFindingKind; seasonSlotId: string; lastSeenBefore: Date }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { seasonSlotId: question.seasonSlotId, lastSeenAt: { lt: question.lastSeenBefore } }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfCup(question: { kind: ProviderSyncFindingKind; cupId: string }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { cupId: question.cupId }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfOverrides(question: { kind: ProviderSyncFindingKind; adminOverrideIds: readonly string[]; resolvedByUserId: string | null }, resolvedAt: Date): Promise<number> {
    if (question.adminOverrideIds.length === 0) return 0;
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { adminOverrideId: { in: [...question.adminOverrideIds] } }),
      data: { ...resolvedBySync(resolvedAt), statusChangedByUserId: question.resolvedByUserId },
    });
    return count;
  }

  async hasOpenOfOverride(question: { kind: ProviderSyncFindingKind; adminOverrideId: string }): Promise<boolean> {
    const row = await this.prisma.providerSyncFinding.findFirst({ where: openOfKind(question.kind, { adminOverrideId: question.adminOverrideId }), select: { id: true } });
    return row !== null;
  }

  async resolveOpenOfSeason(question: { kind: ProviderSyncFindingKind; sportLeagueSeasonId: string }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({ where: openOfKind(question.kind, { sportLeagueSeasonId: question.sportLeagueSeasonId }), data: resolvedBySync(resolvedAt) });
    return count;
  }

  async resolveOpenOfLeagues(question: { kind: ProviderSyncFindingKind; sportLeagueIds: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: { in: [...question.sportLeagueIds] } }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfLeagueExceptParticipants(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; exceptParticipantIds: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, participantId: exceptThese(question.exceptParticipantIds) }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfLeagueAtProvider(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, providerId: question.provider.id }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfLeagueAtProviderNotSeenSince(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; lastSeenBefore: Date }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, providerId: question.provider.id, lastSeenAt: { lt: question.lastSeenBefore } }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfLeagueValues(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; providers: readonly ProviderRowRef[]; providerValues: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, providerId: { in: question.providers.map((provider) => provider.id) }, providerValue: { in: [...question.providerValues] } }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfLeagueCompetitionValues(
    question: { kind: ProviderSyncFindingKind; sportLeagueId: string; providers: readonly ProviderRowRef[]; competitionValues: readonly { sportLeagueCompetitionId: string; providerValue: string }[] },
    resolvedAt: Date,
  ): Promise<number> {
    if (question.competitionValues.length === 0) return 0;
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        sportLeagueId: question.sportLeagueId,
        providerId: { in: question.providers.map((provider) => provider.id) },
        OR: question.competitionValues.map(({ sportLeagueCompetitionId, providerValue }) => ({ sportLeagueCompetitionId, providerValue })),
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfLeagueExceptValues(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; exceptProviderValues: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, providerId: question.provider.id, providerValue: exceptThese(question.exceptProviderValues) }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfLeagueWithoutEventValues(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; providerValues: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        sportLeagueId: question.sportLeagueId, sportEventId: null, providerId: question.provider.id, providerValue: { in: [...question.providerValues] },
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfCompetitionWithoutEventExceptValues(
    question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; sportLeagueCompetitionId: string; exceptProviderValues: readonly string[] },
    resolvedAt: Date,
  ): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        sportLeagueId: question.sportLeagueId,
        sportLeagueCompetitionId: question.sportLeagueCompetitionId,
        sportEventId: null,
        providerId: question.provider.id,
        providerValue: exceptThese(question.exceptProviderValues),
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfLeagueSlots(question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; seasonSlotIds: readonly string[] }, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, providerId: question.provider.id, seasonSlotId: { in: [...question.seasonSlotIds] } }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfSeasonValueExceptSlots(
    question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; providerValue: string; exceptSeasonSlotIds: readonly string[] },
    resolvedAt: Date,
  ): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        sportLeagueId: question.sportLeagueId, providerId: question.provider.id, providerValue: question.providerValue, seasonSlotId: exceptThese(question.exceptSeasonSlotIds),
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenOfSeasonEventsExceptValues(
    question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; sportLeagueSeasonId: string; exceptProviderValues: readonly string[] },
    resolvedAt: Date,
  ): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, {
        sportLeagueId: question.sportLeagueId,
        providerId: question.provider.id,
        sportEvent: { sportLeagueSeasonId: question.sportLeagueSeasonId },
        providerValue: exceptThese(question.exceptProviderValues),
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async resolveOpenMovedSubjects(
    question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; subjects: readonly ProviderSyncFindingMovedSubject[] },
    resolvedAt: Date,
  ): Promise<number> {
    if (question.subjects.length === 0) return 0;
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, providerId: question.provider.id, OR: question.subjects.map(movedFromWhere) }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }

  async escalateOpenOfLeagueValues(
    question: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; providerValues: readonly string[] },
    severity: ProviderSyncFindingSeverity,
    seenAt: Date,
  ): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(question.kind, { sportLeagueId: question.sportLeagueId, providerId: question.provider.id, providerValue: { in: [...question.providerValues] } }),
      data: { severity, lastSeenAt: seenAt, seenCount: { increment: 1 } },
    });
    return count;
  }

  /** The kinds whose definition has the fact (#4423). */
  private kindsWith(fact: (definition: ProviderSyncFindingKindDefinition) => boolean): ProviderSyncFindingKind[] {
    return this.deps.kindDefinitions.allDefinitions().filter(fact).map((definition) => definition.code);
  }

  /** Findings from their rows, each event among them named (#2314). */
  private async toFindings(rows: readonly FindingRow[]): Promise<ProviderSyncFinding[]> {
    const names = await this.deps.eventNames.namesOf(rows.flatMap((row) => (row.sportEvent === null ? [] : [row.sportEvent])));
    return rows.map((row) => toFinding(row, this.deps.kindDefinitions.definitionOf(row.kind), names));
  }

  async findAll(): Promise<ProviderSyncFinding[]> {
    const rows = await this.prisma.providerSyncFinding.findMany({
      include: FINDING_INCLUDE,
      // The severity enum is declared most serious first (ERROR, WARNING, INFO), so it sorts that way.
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
    });
    return this.toFindings(rows);
  }

  async findOpenOfLeagueValues(questions: readonly ProviderSyncFindingLeagueValues[]): Promise<ProviderSyncFinding[]> {
    if (questions.length === 0) return [];
    const rows = await this.prisma.providerSyncFinding.findMany({
      where: {
        OR: questions.map(({ kind, sportLeagueId, providerValues }) => openOfKind(kind, { sportLeagueId, providerValue: { in: [...providerValues] } })),
      },
      include: FINDING_INCLUDE,
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
    });
    return this.toFindings(rows);
  }

  async findById(id: string): Promise<ProviderSyncFinding | null> {
    const row = await this.prisma.providerSyncFinding.findUnique({ where: { id }, include: FINDING_INCLUDE });
    return row === null ? null : onlyOne(await this.toFindings([row]), 'finding');
  }

  /**
   * A root admin sets the status they chose (`PROVIDER_SYNC_FINDING_STATUS_MOVES` is any to any),
   * guarded on the status they saw (#3022): a RESOLVED the sync wrote after their read is left
   * alone, and the answer is null.
   */
  async setStatus(id: string, change: ProviderSyncFindingStatusChange): Promise<ProviderSyncFinding | null> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: { id, status: change.from },
      data: {
        status: change.status,
        waiveNote: change.waiveNote,
        statusChangedAt: change.changedAt,
        statusChangedByUserId: change.changedByUserId,
      },
    });
    return count === 0 ? null : this.findById(id);
  }

  async deleteResolvedBatchBefore(before: Date, limit: number): Promise<number> {
    const batch = await this.prisma.providerSyncFinding.findMany({
      where: { status: ProviderSyncFindingStatus.RESOLVED, statusChangedAt: { lt: before } },
      select: { id: true },
      orderBy: { statusChangedAt: 'asc' },
      take: limit,
    });
    if (batch.length === 0) return 0;
    const { count } = await this.prisma.providerSyncFinding.deleteMany({
      // Still resolved: one opened again since the read is kept.
      where: { id: { in: batch.map((row) => row.id) }, status: ProviderSyncFindingStatus.RESOLVED },
    });
    return count;
  }

  async resolveEventRoundNotScored(sportEventId: string, resolvedAt: Date): Promise<number> {
    const { count } = await this.prisma.providerSyncFinding.updateMany({
      where: openOfKind(ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED, {
        sportEventId,
        NOT: { seasonSlot: { eventSlot: { sportEventId, rounds: { some: UNDECIDED_FIELD_ROUND_WHERE } } } },
      }),
      data: resolvedBySync(resolvedAt),
    });
    return count;
  }
}

/**
 * "Any subject but these" for a finding's nullable subject column (#2997): a finding naming no
 * subject never matches, whether the list is empty or not. SQL `NOT IN` never matches null, but
 * Prisma drops an empty `notIn` as no filter, so `not: null` holds the empty list to the same
 * answer: missing data never resolves a finding by itself.
 */
function exceptThese(values: readonly string[]): { not: null; notIn: string[] } {
  return { not: null, notIn: [...values] };
}

/**
 * The private where-builder every question shares (#2979): the OPEN findings of the kind, about the
 * subject the question names. Each question calls it with its own fixed subject.
 */
function openOfKind(kind: ProviderSyncFindingKind, subject: Prisma.ProviderSyncFindingWhereInput): Prisma.ProviderSyncFindingWhereInput {
  return { ...subject, kind, status: ProviderSyncFindingStatus.OPEN };
}

/** A resolve by the sync: no user changed it. */
function resolvedBySync(resolvedAt: Date): Prisma.ProviderSyncFindingUncheckedUpdateManyInput {
  return { status: ProviderSyncFindingStatus.RESOLVED, statusChangedAt: resolvedAt, statusChangedByUserId: null };
}

/** A finding about the subject's event and provider value naming another participant than it does (#2388). */
function movedFromWhere({ sportEventId, providerValue, participantId }: ProviderSyncFindingMovedSubject): Prisma.ProviderSyncFindingWhereInput {
  return {
    sportEventId,
    providerValue,
    // A null participant matches no comparison, so "another participant" spells it out.
    ...(participantId === null
      ? { participantId: { not: null } }
      : { OR: [{ participantId: null }, { participantId: { not: participantId } }] }),
  };
}

/**
 * One read of the subjects already kept, one insert of the new ones, one update per severity for
 * the ones seen again, and one more to open the resolved among them.
 */
async function raiseIn(tx: TransactionClientFor<'ingestion'>, raises: readonly ProviderSyncFindingRaise[], seenAt: Date): Promise<ProviderSyncFindingOpened[]> {
  const existing = await tx.providerSyncFinding.findMany({
    where: { OR: raises.map(subjectWhere) },
    select: {
      id: true, kind: true, sportLeagueId: true, sportEventId: true, providerId: true, providerValue: true, providerSeasonType: true, providerPlace: true,
      syncKind: true, participantId: true, seasonSlotId: true, cupId: true, adminOverrideId: true, sportLeagueCompetitionId: true, sportLeagueSeasonId: true, sportEventRoundMatchId: true, status: true,
    },
  });
  const existingByKey = new Map(existing.map((row) => [subjectKey({ ...row, providerSeasonPlace: seasonPlaceOfRow(row) }), row]));
  const fresh = raises.filter((raise) => !existingByKey.has(subjectKey(raise)));
  const created = fresh.length === 0 ? [] : await tx.providerSyncFinding.createManyAndReturn({
    data: fresh.map((raise) => ({
      kind: raise.kind,
      severity: raise.severity,
      status: ProviderSyncFindingStatus.OPEN,
      sportLeagueId: raise.sportLeagueId,
      sportEventId: raise.sportEventId,
      providerId: raise.providerId,
      providerValue: raise.providerValue,
      providerValueName: raise.providerValueName,
      reason: raise.reason ?? null,
      reasonCount: raise.reasonCount ?? null,
      ...seasonPlaceColumnsOf(raise),
      syncKind: raise.syncKind ?? null,
      ...ownSubjectOf(raise),
      syncRunId: raise.syncRunId ?? null,
      firstSeenAt: seenAt,
      lastSeenAt: seenAt,
      statusChangedAt: seenAt,
    })),
    select: { id: true, kind: true, severity: true, sportLeagueId: true },
  });

  const seenAgain = raises.flatMap((raise) => {
    const row = existingByKey.get(subjectKey(raise));
    return row === undefined ? [] : [{ raise, row }];
  });
  // Grouped by what each raise writes again: its severity, and its reason where it gives one
  // (#2677), which a later run may tell otherwise (another count of games on the day).
  const groups = new Map<string, { severity: ProviderSyncFindingSeverity; why: Pick<ProviderSyncFindingRaise, 'reason' | 'reasonCount'> | null; ids: string[] }>();
  for (const { raise, row } of seenAgain) {
    const why = raise.reason === undefined ? null : { reason: raise.reason, reasonCount: raise.reasonCount ?? null };
    const key = JSON.stringify([raise.severity, why]);
    const group = groups.get(key) ?? { severity: raise.severity, why, ids: [] };
    group.ids.push(row.id);
    groups.set(key, group);
  }
  for (const { severity, why, ids } of groups.values()) {
    // poolmaster-allow-query-in-loop: once per severity and reason the batch gives, a handful at most
    await tx.providerSyncFinding.updateMany({
      where: { id: { in: ids } },
      data: { severity, ...(why === null ? {} : { reason: why.reason ?? null, reasonCount: why.reasonCount ?? null }), lastSeenAt: seenAt, seenCount: { increment: 1 } },
    });
  }
  // A raise naming its run keeps it as the latest: a SYNC_FAILED or SYNC_ROWS_FAILED finding, one run per raise.
  for (const { raise, row } of seenAgain) {
    if (raise.syncRunId === undefined || raise.syncRunId === null) continue;
    // poolmaster-allow-query-in-loop: only a run's own outcome raise names its run, one finding per raise
    await tx.providerSyncFinding.update({ where: { id: row.id }, data: { syncRunId: raise.syncRunId } });
  }
  const resolved = seenAgain.filter(({ row }) => row.status === ProviderSyncFindingStatus.RESOLVED);
  // Only those the guarded write reopened are answered as opened (#3514 review): one an admin
  // waived or reopened since the read stays as they left it, and no notice goes out for it.
  const reopenedIds = resolved.length === 0 ? new Set<string>() : new Set((await tx.providerSyncFinding.updateManyAndReturn({
    where: { id: { in: resolved.map(({ row }) => row.id) }, status: ProviderSyncFindingStatus.RESOLVED },
    data: { status: ProviderSyncFindingStatus.OPEN, statusChangedAt: seenAt, statusChangedByUserId: null, waiveNote: null },
    select: { id: true },
  })).map(({ id }) => id));
  const reopened = resolved.filter(({ row }) => reopenedIds.has(row.id));
  return [
    ...created,
    ...reopened.map(({ raise, row }) => ({ id: row.id, kind: raise.kind, severity: raise.severity, sportLeagueId: raise.sportLeagueId })),
  ];
}

function subjectWhere(subject: ProviderSyncFindingSubject): Prisma.ProviderSyncFindingWhereInput {
  return {
    kind: subject.kind,
    sportLeagueId: subject.sportLeagueId,
    sportEventId: subject.sportEventId,
    providerId: subject.providerId,
    providerValue: subject.providerValue,
    ...seasonPlaceColumnsOf(subject),
    syncKind: subject.syncKind ?? null,
    ...ownSubjectOf(subject),
  };
}

/** A subject's season place as the row's typed columns, null where it names none (#2442). */
function seasonPlaceColumnsOf(subject: ProviderSyncFindingSubject): { providerSeasonType: ProviderSeasonType | null; providerPlace: number | null } {
  const place = subject.providerSeasonPlace ?? null;
  return { providerSeasonType: place?.seasonType ?? null, providerPlace: place?.place ?? null };
}

/** A row's season place, from its typed columns; null where it has no season type. */
function seasonPlaceOfRow(row: { providerSeasonType: ProviderSeasonType | null; providerPlace: number | null }): ProviderSeasonPlace | null {
  return row.providerSeasonType === null ? null : { seasonType: row.providerSeasonType, place: row.providerPlace };
}

/** A subject's own-row columns, null where it names none, as the row stores them. */
function ownSubjectOf(subject: ProviderSyncFindingSubject): Record<ProviderSyncFindingOwnSubject, string | null> {
  return {
    participantId: subject.participantId ?? null,
    seasonSlotId: subject.seasonSlotId ?? null,
    cupId: subject.cupId ?? null,
    adminOverrideId: subject.adminOverrideId ?? null,
    sportLeagueCompetitionId: subject.sportLeagueCompetitionId ?? null,
    sportLeagueSeasonId: subject.sportLeagueSeasonId ?? null,
    sportEventRoundMatchId: subject.sportEventRoundMatchId ?? null,
  };
}

/** A subject's parts in a fixed order, to match raises against rows read back in this call. */
function subjectKey(subject: ProviderSyncFindingSubject): string {
  const own = ownSubjectOf(subject);
  return JSON.stringify([
    subject.kind, subject.sportLeagueId, subject.sportEventId, subject.providerId, subject.providerValue,
    subject.providerSeasonPlace?.seasonType ?? null, subject.providerSeasonPlace?.place ?? null, subject.syncKind ?? null,
    own.participantId, own.seasonSlotId, own.cupId, own.adminOverrideId, own.sportLeagueCompetitionId, own.sportLeagueSeasonId, own.sportEventRoundMatchId,
  ]);
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function toFinding(row: FindingRow, kindDefinition: ProviderSyncFindingKindDefinition, names: ReadonlyMap<string, EventName>): ProviderSyncFinding {
  return {
    id: row.id,
    kind: row.kind,
    kindDefinition,
    severity: row.severity,
    status: row.status,
    sportLeague: { id: row.sportLeague.id, name: row.sportLeague.name, sport: row.sportLeague.sport.sport, sportUrlSegment: row.sportLeague.sport.urlSegment },
    sportEvent: row.sportEvent === null ? null : { id: row.sportEvent.id, ...eventNameIn(names, row.sportEvent.id) },
    provider: row.provider,
    providerValue: row.providerValue,
    providerValueName: row.providerValueName,
    reason: row.reason,
    reasonCount: row.reasonCount,
    providerSeasonPlace: seasonPlaceOfRow(row),
    syncKind: row.syncKind,
    participant: row.participant,
    seasonSlot: row.seasonSlot === null ? null : {
      id: row.seasonSlot.id,
      name: row.seasonSlot.label === null ? row.seasonSlot.definition.name : testSlotName({ ...row.seasonSlot.definition, label: row.seasonSlot.label }),
      slotKind: row.seasonSlot.definition.slotKind,
      weekNumber: row.seasonSlot.definition.weekNumber,
    },
    cup: row.cup === null ? null : {
      id: row.cup.id,
      leagueName: row.cup.league.name,
      championshipYear: row.cup.sportLeagueSeason.championshipYear,
      nameKind: row.cup.cupDefinition.nameKind,
      properName: row.cup.cupDefinition.properName,
    },
    adminOverride: row.adminOverride === null ? null : findingOverrideOf(row.adminOverride),
    competition: row.sportLeagueCompetition,
    sportLeagueSeason: row.sportLeagueSeason,
    match: row.sportEventRoundMatch === null ? null : {
      id: row.sportEventRoundMatch.id,
      roundNumber: row.sportEventRoundMatch.sportEventRound.roundNumber,
      matchNumber: row.sportEventRoundMatch.matchNumber,
      seriesGames: row.sportEventRoundMatch.sportEventRound.eventSlot.seasonSlot.seriesGames,
      seriesFormat: row.sportEventRoundMatch.sportEventRound.eventSlot.seasonSlot.seriesFormat,
    },
    waiveNote: row.waiveNote,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    seenCount: row.seenCount,
    statusChangedAt: row.statusChangedAt,
    statusChangedBy: row.statusChangedBy,
  };
}

/** The findings a count of these severities counts (#3303, #3409): OPEN ones of them. Every such count reads this one rule. */
function openOfSeverities(severities: readonly ProviderSyncFindingSeverity[]): Prisma.ProviderSyncFindingWhereInput {
  return { status: ProviderSyncFindingStatus.OPEN, severity: { in: [...severities] } };
}

/** A finding's override as findings name it: its fact and the row it hangs on, read from the one key column its fact sets. */
function findingOverrideOf(override: { id: string; fact: AdminOverrideFact } & { readonly [Key in ReturnType<typeof adminOverrideSubjectKeyOf>]: string | null }): NonNullable<ProviderSyncFinding['adminOverride']> {
  const subjectId = override[adminOverrideSubjectKeyOf(override.fact)];
  if (subjectId === null) throw new Error(`Override ${override.id} of ${override.fact} has no subject key.`);
  return { id: override.id, fact: override.fact, subjectId };
}
