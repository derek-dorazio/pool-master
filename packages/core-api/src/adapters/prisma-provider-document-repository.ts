/**
 * The ProviderDocument table (#3282): loaded provider documents, the newest of a scope being the
 * provider's answer for it, and the rows of ours a document's load syncs.
 */
import type { Prisma } from '@prisma/client';
import type { ProviderDocumentEventTarget, ProviderDocumentGameTarget, ProviderDocumentLoadTime, ProviderDocumentPageCursor, ProviderDocumentRepository, ProviderDocumentScope, ProviderDocumentScopeAt, ProviderDocumentSeasonTarget, ProviderDocumentWrite, StoredProviderDocument } from '@poolmaster/shared/db';
import type { BackgroundJobRequest, ProviderSyncKind } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import { toJsonValue } from './prisma-json-value';
import { syncMayWrite } from './prisma-synced-event';

/** A scope's two id columns: the one its kind has, and null for the other (the table's CHECK). */
function scopeColumns(scope: ProviderDocumentScope): { syncKind: ProviderDocumentScope['syncKind']; providerSeasonId: string | null; eventReadId: string | null } {
  return 'providerSeasonId' in scope
    ? { syncKind: scope.syncKind, providerSeasonId: scope.providerSeasonId, eventReadId: null }
    : { syncKind: scope.syncKind, providerSeasonId: null, eventReadId: scope.eventReadId };
}

function sameColumns(left: ReturnType<typeof scopeColumns>, right: ReturnType<typeof scopeColumns>): boolean {
  return left.syncKind === right.syncKind && left.providerSeasonId === right.providerSeasonId && left.eventReadId === right.eventReadId;
}

/** A mapping to the provider league that its league's sync of `kind` reads (#3288). */
function syncingFrom(providerLeagueId: string, kind: ProviderSyncKind): Prisma.SportLeagueProviderMappingWhereInput {
  return { providerLeagueId, syncKinds: { some: { syncKind: kind } } };
}

export class PrismaProviderDocumentRepository implements ProviderDocumentRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async store(write: ProviderDocumentWrite, jobs: readonly BackgroundJobRequest[]): Promise<{ id: string }> {
    return this.prisma.$transaction(async (tx) => {
      const stored = await tx.providerDocument.create({
        data: {
          providerLeagueId: write.providerLeagueId,
          ...scopeColumns(write.scope),
          shapeVersion: write.shapeVersion,
          document: toJsonValue(write.document),
          loadedByUserId: write.loadedByUserId,
          loadedAt: write.loadedAt,
        },
        select: { id: true },
      });
      await insertBackgroundJobs(tx, jobs);
      return stored;
    });
  }

  async findNewest(providerLeagueIds: readonly string[], scope: ProviderDocumentScope): Promise<StoredProviderDocument | null> {
    if (providerLeagueIds.length === 0) return null;
    const ofScope = 'providerSeasonId' in scope
      ? { syncKind: scope.syncKind, providerSeasonId: scope.providerSeasonId, eventReadId: null }
      : { syncKind: scope.syncKind, providerSeasonId: null, eventReadId: scope.eventReadId };
    return this.prisma.providerDocument.findFirst({
      where: { providerLeagueId: { in: [...providerLeagueIds] }, ...ofScope },
      orderBy: [{ loadedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, shapeVersion: true, document: true, loadedAt: true },
    });
  }

  async deleteReplacedPageLoadedBefore(before: Date, limit: number, after: ProviderDocumentPageCursor | null): Promise<{ deleted: number; next: ProviderDocumentPageCursor | null }> {
    const page = await this.prisma.providerDocument.findMany({
      where: {
        loadedAt: { lt: before },
        ...(after === null ? {} : { OR: [{ loadedAt: { gt: after.loadedAt } }, { loadedAt: after.loadedAt, id: { gt: after.id } }] }),
      },
      select: { id: true, providerLeagueId: true, syncKind: true, providerSeasonId: true, eventReadId: true, loadedAt: true },
      orderBy: [{ loadedAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    const last = page.at(-1);
    if (last === undefined) return { deleted: 0, next: null };
    const next = page.length < limit ? null : { loadedAt: last.loadedAt, id: last.id };
    const scopes = page.filter((row, index) => page.findIndex((other) => other.providerLeagueId === row.providerLeagueId && sameColumns(other, row)) === index);
    const newest = await this.prisma.providerDocument.groupBy({
      by: ['providerLeagueId', 'syncKind', 'providerSeasonId', 'eventReadId'],
      where: { OR: scopes.map((row) => ({ providerLeagueId: row.providerLeagueId, syncKind: row.syncKind, providerSeasonId: row.providerSeasonId, eventReadId: row.eventReadId })) },
      _max: { loadedAt: true },
      orderBy: [{ providerLeagueId: 'asc' }, { syncKind: 'asc' }],
    });
    // A row loaded before its scope's newest load is replaced; the newest itself, and any row loaded at the same instant, stays.
    const replaced = page.filter((row) => {
      const newestAt = newest.find((scope) => scope.providerLeagueId === row.providerLeagueId && sameColumns(scope, row))?._max.loadedAt;
      return newestAt !== undefined && newestAt !== null && row.loadedAt < newestAt;
    });
    if (replaced.length === 0) return { deleted: 0, next };
    const { count } = await this.prisma.providerDocument.deleteMany({ where: { id: { in: replaced.map((row) => row.id) } } });
    return { deleted: count, next };
  }

  async findNewestLoadTimes(providerLeagueIds: readonly string[]): Promise<ProviderDocumentLoadTime[]> {
    if (providerLeagueIds.length === 0) return [];
    const rows = await this.prisma.providerDocument.groupBy({
      by: ['providerLeagueId', 'syncKind'],
      where: { providerLeagueId: { in: [...providerLeagueIds] } },
      _max: { loadedAt: true },
      orderBy: [{ providerLeagueId: 'asc' }, { syncKind: 'asc' }],
    });
    return rows.flatMap(({ providerLeagueId, syncKind, _max }) => (_max.loadedAt === null ? [] : [{ providerLeagueId, syncKind, loadedAt: _max.loadedAt }]));
  }

  async findLoadedScopes(scopes: readonly ProviderDocumentScopeAt[]): Promise<ProviderDocumentScopeAt[]> {
    if (scopes.length === 0) return [];
    const rows = await this.prisma.providerDocument.findMany({
      where: { OR: scopes.map((entry) => ({ providerLeagueId: entry.providerLeagueId, ...scopeColumns(entry.scope) })) },
      distinct: ['providerLeagueId', 'syncKind', 'providerSeasonId', 'eventReadId'],
      select: { providerLeagueId: true, syncKind: true, providerSeasonId: true, eventReadId: true },
      orderBy: [{ providerLeagueId: 'asc' }, { syncKind: 'asc' }],
    });
    // Each row is one of the scopes asked for: its kind's id column is the one set (the table's CHECK).
    return scopes.filter((entry) => rows.some((row) => row.providerLeagueId === entry.providerLeagueId && sameColumns(row, scopeColumns(entry.scope))));
  }

  async findSeasonTargets(providerLeagueId: string, kind: ProviderSyncKind, providerSeasonId: string): Promise<ProviderDocumentSeasonTarget[]> {
    return this.prisma.sportLeagueSeasonProviderMapping.findMany({
      where: { providerSeasonId, sportLeagueProviderMapping: syncingFrom(providerLeagueId, kind) },
      select: { sportLeagueId: true, sportLeagueSeasonId: true },
      orderBy: { sportLeagueSeasonId: 'asc' },
    });
  }

  async findEventTargets(providerLeagueId: string, kind: ProviderSyncKind, eventReadId: string): Promise<ProviderDocumentEventTarget[]> {
    // The mappings first, so each read below starts from an indexed key rather than walking events.
    const mappings = await this.prisma.sportLeagueProviderMapping.findMany({ where: syncingFrom(providerLeagueId, kind), select: { id: true } });
    if (mappings.length === 0) return [];
    const ofSyncing = { sportLeagueProviderMappingId: { in: mappings.map((mapping) => mapping.id) } };
    // The event the provider league names by the id.
    const named = await this.prisma.sportEventProviderMapping.findMany({
      where: { externalId: eventReadId, ...ofSyncing, sportEvent: syncMayWrite(kind) },
      select: { sportEvent: { select: { id: true, sportLeagueId: true } } },
    });
    // The events of the Season it names by the id that have no id of their own there.
    const seasons = await this.prisma.sportLeagueSeasonProviderMapping.findMany({
      where: { providerSeasonId: eventReadId, ...ofSyncing },
      select: { sportLeagueSeasonId: true },
    });
    const ofSeasons = seasons.length === 0 ? [] : await this.prisma.sportEvent.findMany({
      where: { ...syncMayWrite(kind), sportLeagueSeasonId: { in: seasons.map((season) => season.sportLeagueSeasonId) }, providerMappings: { none: ofSyncing } },
      select: { id: true, sportLeagueId: true },
    });
    return [...named.map((row) => row.sportEvent), ...ofSeasons]
      .map((row) => ({ sportLeagueId: row.sportLeagueId, sportEventId: row.id }))
      .sort((left, right) => left.sportEventId.localeCompare(right.sportEventId));
  }

  async findGameTargets(providerLeagueId: string, kind: typeof ProviderSyncKind.SCORES | typeof ProviderSyncKind.BOX_SCORES, providerGameIds: readonly string[]): Promise<ProviderDocumentGameTarget[]> {
    if (providerGameIds.length === 0) return [];
    const rows = await this.prisma.sportEventRoundMatchGameProviderMapping.findMany({
      where: { externalId: { in: [...providerGameIds] }, game: { movedToGameId: null }, sportLeagueProviderMapping: syncingFrom(providerLeagueId, kind) },
      select: { sportLeagueId: true, sportEventRoundMatchGameId: true, externalId: true, game: { select: { sportEventId: true } } },
      orderBy: { sportEventRoundMatchGameId: 'asc' },
    });
    return rows.map((row) => ({ sportLeagueId: row.sportLeagueId, sportEventId: row.game.sportEventId, sportEventRoundMatchGameId: row.sportEventRoundMatchGameId, providerGameId: row.externalId }));
  }
}
