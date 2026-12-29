/**
 * The Provider and ProviderLeague tables (#1997): every provider with its leagues in one query,
 * and the Providers page's edits.
 */
import { Prisma, PrismaProviderPlayoffSeeds, PrismaProviderWebhookEventSet } from '@prisma/client';
import type { PacedProviderLeague, SyncsCardProviderLeague, PlayoffSeedSource, ProviderLeaguePlayerData, ProviderOfLeague, ProviderLeagueRowCreate, ProviderLeagueSettingsWithProvider, ProviderSettingsRepository, BoxScoreWaitSettings } from '@poolmaster/shared/db';
import { ProviderSyncStart, type MappedProviderLeague, type ProviderCode, type ProviderLeagueWithProvider, type ProviderLeagueSettings, type ProviderLeagueSettingsUpdate, type ProviderRow, type ProviderSettings, type ProviderSettingsCreate, type ProviderSettingsEdit } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { mayFailOnConstraint } from '../core/unit-of-work';
import { memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';
import { PROVIDER_LEAGUE_WITH_PROVIDER_SELECT, providerConnectionOf, SELECTED_MAPPING_SELECT, toMappedProviderLeague, toProviderLeagueWithProvider } from './prisma-sync-provider';
import type { RowLocks } from './row-locks';

/** A provider league's expected gaps between loads (`ProviderLeagueSettings.loadExpectations`), by sync kind. */
const LOAD_EXPECTATIONS_SELECT = {
  syncExpectations: { select: { syncKind: true, expectedGapMinutes: true }, orderBy: { syncKind: 'asc' } },
} satisfies Prisma.ProviderLeagueSelect & Prisma.ProviderLeagueInclude;

const LEAGUE_INCLUDE = {
  sport: { select: { sport: true } },
  ...LOAD_EXPECTATIONS_SELECT,
} satisfies Prisma.ProviderLeagueInclude;

const PROVIDER_INCLUDE = {
  leagues: { include: LEAGUE_INCLUDE, orderBy: { code: 'asc' } },
} satisfies Prisma.ProviderInclude;

/** A provider league as a sport league's mapping to it is read. */
const MAPPED_LEAGUE_SELECT = SELECTED_MAPPING_SELECT.providerLeague.select;

/** `MAPPED_LEAGUE_SELECT` with what a Syncs card shows of the provider league (#3282, #3383). */
const SYNCS_CARD_LEAGUE_SELECT = {
  ...MAPPED_LEAGUE_SELECT,
  provider: { select: { ...MAPPED_LEAGUE_SELECT.provider.select, webhooksEnabled: true } },
  ...LOAD_EXPECTATIONS_SELECT,
} satisfies Prisma.ProviderLeagueSelect;

/** `MAPPED_LEAGUE_SELECT` with what the provider league paces (#3384). */
const PACED_LEAGUE_SELECT = {
  ...MAPPED_LEAGUE_SELECT,
  isEnabled: true,
  webhookEventSet: true,
  quietAfterMinutes: true,
  typicalGameMinutes: true,
  ...LOAD_EXPECTATIONS_SELECT,
} satisfies Prisma.ProviderLeagueSelect;

const LEAGUE_WITH_PROVIDER_INCLUDE = { ...LEAGUE_INCLUDE, provider: true } satisfies Prisma.ProviderLeagueInclude;

type ProviderColumns = Prisma.ProviderGetPayload<true>;
type ProviderWithLeaguesRow = Prisma.ProviderGetPayload<{ include: typeof PROVIDER_INCLUDE }>;
type ProviderLeagueRow = ProviderWithLeaguesRow['leagues'][number];
type LeagueWithProviderRow = Prisma.ProviderLeagueGetPayload<{ include: typeof LEAGUE_WITH_PROVIDER_INCLUDE }>;

function toProviderLeague(row: ProviderLeagueRow): ProviderLeagueSettings {
  return {
    id: row.id,
    providerId: row.providerId,
    code: row.code,
    name: row.name,
    sport: row.sport.sport,
    webhookEventSet: row.webhookEventSet,
    quietAfterMinutes: row.quietAfterMinutes,
    typicalGameMinutes: row.typicalGameMinutes,
    statCorrectionHours: row.statCorrectionHours,
    loadExpectations: row.syncExpectations,
    isEnabled: row.isEnabled,
    listsPlayers: row.listsPlayers,
    pollRankCount: row.pollRankCount,
  };
}

function toProviderRow(row: ProviderColumns): ProviderRow {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    syncStart: row.syncStart,
    connection: providerConnectionOf(row),
    webhooksEnabled: row.webhooksEnabled,
    hasPlayerStats: row.hasPlayerStats,
    namesOurKeys: row.namesOurKeys,
    isEnabled: row.isEnabled,
  };
}

function toProvider(row: ProviderWithLeaguesRow): ProviderSettings {
  return { ...toProviderRow(row), leagues: row.leagues.map(toProviderLeague) };
}

function toLeagueSettingsWithProvider(row: LeagueWithProviderRow | null): ProviderLeagueSettingsWithProvider | null {
  return row === null ? null : { provider: toProviderRow(row.provider), league: toProviderLeague(row) };
}

export class PrismaProviderSettingsRepository implements ProviderSettingsRepository {
  constructor(private readonly prisma: ClientFor<'ingestion'>, private readonly locks: Pick<RowLocks, 'providerForStatsEdit' | 'providerOfLeagueForStatsRead'>) {}

  async findPlayerDataOfLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, ProviderLeaguePlayerData>> {
    if (providerLeagueIds.length === 0) return new Map();
    const rows = await this.prisma.providerLeague.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(providerLeagueIds)] } },
      select: { id: true, listsPlayers: true, provider: { select: { hasPlayerStats: true } } },
    });
    return new Map(rows.map((row) => [row.id, { listsPlayers: row.listsPlayers, hasPlayerStats: row.provider.hasPlayerStats }]));
  }

  async findMappedLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, MappedProviderLeague>> {
    if (providerLeagueIds.length === 0) return new Map();
    const rows = await memoizedReadMany(this.prisma, ReadMemoKey.mappedProviderLeague, [...new Set(providerLeagueIds)], (missing) => this.prisma.providerLeague.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...missing] } },
      select: MAPPED_LEAGUE_SELECT,
    }));
    return new Map(rows.map((row) => [row.id, toMappedProviderLeague(row)]));
  }

  async findSyncsCardLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, SyncsCardProviderLeague>> {
    if (providerLeagueIds.length === 0) return new Map();
    const rows = await this.prisma.providerLeague.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...new Set(providerLeagueIds)] } }, select: SYNCS_CARD_LEAGUE_SELECT });
    return new Map(rows.map((row) => {
      const { provider } = row;
      return [row.id, {
        ...toMappedProviderLeague(row),
        syncProvider: {
          providerId: provider.id,
          providerLeagueId: row.id,
          name: provider.name,
          startsOnLoad: provider.syncStart === ProviderSyncStart.ON_LOAD,
          namesOurKeys: provider.namesOurKeys,
          loadExpectations: row.syncExpectations,
        },
        syncProviderSwitch: { code: provider.code, isEnabled: provider.isEnabled, webhooksEnabled: provider.webhooksEnabled },
      }] as const;
    }));
  }

  async findPacedLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, PacedProviderLeague>> {
    if (providerLeagueIds.length === 0) return new Map();
    const rows = await this.prisma.providerLeague.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...new Set(providerLeagueIds)] } }, select: PACED_LEAGUE_SELECT });
    return new Map(rows.map((row) => {
      const { isEnabled, webhookEventSet, quietAfterMinutes, typicalGameMinutes, statCorrectionHours, syncExpectations, provider: { syncStart, hasPlayerStats } } = row;
      return [row.id, { mapped: toMappedProviderLeague(row), pace: { isEnabled, webhookEventSet, quietAfterMinutes, typicalGameMinutes, statCorrectionHours, loadExpectations: syncExpectations, provider: { syncStart, hasPlayerStats } } }];
    }));
  }

  async findLeaguesToCall(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, ProviderLeagueWithProvider>> {
    if (providerLeagueIds.length === 0) return new Map();
    const rows = await this.prisma.providerLeague.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...new Set(providerLeagueIds)] } }, select: PROVIDER_LEAGUE_WITH_PROVIDER_SELECT });
    return new Map(rows.map((row) => [row.id, toProviderLeagueWithProvider(row)]));
  }

  async findProvidersOfLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, ProviderOfLeague>> {
    if (providerLeagueIds.length === 0) return new Map();
    const rows = await this.prisma.providerLeague.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(providerLeagueIds)] } },
      select: { id: true, provider: { select: { id: true, code: true, name: true, namesOurKeys: true } } },
    });
    return new Map(rows.map((row) => [row.id, row.provider]));
  }

  async findLeagueRef(providerCode: ProviderCode, providerLeagueCode: string): Promise<{ id: string; providerId: string } | null> {
    // A provider's leagues are unique by code, and a provider by its own: at most one row.
    return this.prisma.providerLeague.findFirst({ where: { code: providerLeagueCode, provider: { code: providerCode } }, select: { id: true, providerId: true } });
  }

  async findPlayoffSeedSource(providerLeagueId: string): Promise<PlayoffSeedSource | null> {
    return this.prisma.providerLeague.findUnique({ relationLoadStrategy: 'join', where: { id: providerLeagueId }, select: { playoffSeeds: true, provider: { select: { id: true, code: true } } } });
  }

  async holdProviderOfLeague(providerLeagueId: string): Promise<void> {
    await this.locks.providerOfLeagueForStatsRead(providerLeagueId);
  }

  async holdForStatsEdit(providerId: string): Promise<void> {
    await this.locks.providerForStatsEdit(providerId);
  }

  async findAll(): Promise<ProviderSettings[]> {
    const rows = await this.prisma.provider.findMany({ include: PROVIDER_INCLUDE, orderBy: { code: 'asc' } });
    return rows.map(toProvider);
  }

  async findById(id: string): Promise<ProviderRow | null> {
    const row = await this.prisma.provider.findUnique({ where: { id } });
    return row === null ? null : toProviderRow(row);
  }

  async findRowByCode(code: ProviderCode): Promise<ProviderRow | null> {
    const row = await this.prisma.provider.findUnique({ where: { code } });
    return row === null ? null : toProviderRow(row);
  }

  async findByCode(code: ProviderCode): Promise<ProviderSettings | null> {
    const row = await this.prisma.provider.findUnique({ where: { code }, include: PROVIDER_INCLUDE });
    return row === null ? null : toProvider(row);
  }

  async findEnabled(): Promise<ProviderSettings[]> {
    const rows = await this.prisma.provider.findMany({
      where: { isEnabled: true },
      include: { leagues: { ...PROVIDER_INCLUDE.leagues, where: { isEnabled: true } } },
      orderBy: { code: 'asc' },
    });
    return rows.map(toProvider);
  }

  async findLeagueById(providerLeagueId: string): Promise<ProviderLeagueSettingsWithProvider | null> {
    return toLeagueSettingsWithProvider(await this.prisma.providerLeague.findUnique({ where: { id: providerLeagueId }, include: LEAGUE_WITH_PROVIDER_INCLUDE }));
  }

  async findLeagueByCode(providerCode: ProviderCode, providerLeagueCode: string): Promise<ProviderLeagueSettingsWithProvider | null> {
    // A provider's leagues are unique by code, and a provider by its own: at most one row.
    return toLeagueSettingsWithProvider(await this.prisma.providerLeague.findFirst({ where: { code: providerLeagueCode, provider: { code: providerCode } }, include: LEAGUE_WITH_PROVIDER_INCLUDE }));
  }

  async createIfMissing(provider: ProviderSettingsCreate): Promise<ProviderRow> {
    try {
      return toProviderRow(await mayFailOnConstraint(() => this.prisma.provider.create({ data: provider })));
    } catch (error) {
      // The unique key on a provider's code decides, so two calls at once make one row and both answer it.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      return toProviderRow(await this.prisma.provider.findUniqueOrThrow({ where: { code: provider.code } }));
    }
  }

  async edit(id: string, updates: ProviderSettingsEdit): Promise<ProviderSettings | 'NOT_FOUND'> {
    try {
      const { connection, ...settings } = updates;
      const row = await this.prisma.provider.update({ where: { id }, data: { ...settings, ...connection }, include: PROVIDER_INCLUDE });
      return toProvider(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return 'NOT_FOUND';
      throw error;
    }
  }

  async updateLeague(providerId: string, leagueId: string, updates: ProviderLeagueSettingsUpdate): Promise<ProviderLeagueSettings | null> {
    // One statement scoped to the provider, so a league of another provider is never changed.
    const { loadExpectations, ...columns } = updates;
    // An update that names no column changes no row, so the league is looked for instead.
    const found = Object.keys(columns).length === 0
      ? await this.prisma.providerLeague.count({ where: { id: leagueId, providerId } })
      : (await this.prisma.providerLeague.updateMany({ where: { id: leagueId, providerId }, data: columns })).count;
    if (found === 0) return null;
    if (loadExpectations !== undefined) {
      // The league's expectations are replaced as one set, in two statements however many it has.
      await this.prisma.providerLeagueSyncExpectation.deleteMany({ where: { providerLeagueId: leagueId } });
      await this.prisma.providerLeagueSyncExpectation.createMany({ data: loadExpectations.map((expectation) => ({ ...expectation, providerLeagueId: leagueId })) });
    }
    const row = await this.prisma.providerLeague.findUniqueOrThrow({ where: { id: leagueId }, include: LEAGUE_INCLUDE });
    return toProviderLeague(row);
  }

  async createLeague(providerId: string, league: ProviderLeagueRowCreate): Promise<ProviderLeagueSettings | 'CODE_TAKEN'> {
    try {
      const row = await this.prisma.providerLeague.create({
        data: {
          ...league,
          providerId,
          // A league added here is one no feed reads: it sends no webhook events and no playoff seeds.
          webhookEventSet: PrismaProviderWebhookEventSet.NONE,
          // Its provider's documents are loaded (the service adds none to a feed), and a loaded
          // ROSTER document lists the league's players (#3878).
          listsPlayers: true,
          playoffSeeds: PrismaProviderPlayoffSeeds.NOT_SENT,
        },
        include: LEAGUE_INCLUDE,
      });
      return toProviderLeague(row);
    } catch (error) {
      // The provider's unique key on a league's code: the database decides, so two adds at once cannot both succeed.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'CODE_TAKEN';
      throw error;
    }
  }

  async findNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.provider.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  async findIdsByCodes(codes: readonly ProviderCode[]): Promise<Map<ProviderCode, string>> {
    if (codes.length === 0) return new Map();
    const rows = await this.prisma.provider.findMany({ where: { code: { in: [...new Set(codes)] } }, select: { id: true, code: true } });
    return new Map(rows.map((row) => [row.code, row.id]));
  }

  async findPollRankCounts(providerLeagueIds: readonly string[]): Promise<Map<string, number>> {
    if (providerLeagueIds.length === 0) return new Map();
    // A provider league that sends no poll holds null, and is left out by the filter.
    const leagues = await this.prisma.providerLeague.findMany({
      where: { id: { in: [...new Set(providerLeagueIds)] }, pollRankCount: { not: null } },
      select: { id: true, pollRankCount: true },
    });
    return new Map(leagues.flatMap((league) => (league.pollRankCount === null ? [] : [[league.id, league.pollRankCount] as const])));
  }

  async findStatCorrectionHours(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (providerLeagueIds.length === 0) return new Map();
    const leagues = await this.prisma.providerLeague.findMany({
      where: { id: { in: [...new Set(providerLeagueIds)] } },
      select: { id: true, statCorrectionHours: true },
    });
    return new Map(leagues.map((league) => [league.id, league.statCorrectionHours] as const));
  }

  async findBoxScoreWaits(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, BoxScoreWaitSettings>> {
    if (providerLeagueIds.length === 0) return new Map();
    const leagues = await this.prisma.providerLeague.findMany({
      where: { id: { in: [...new Set(providerLeagueIds)] } },
      select: { id: true, finalBoxScoreWaitMinutes: true, provider: { select: { id: true, code: true, syncStart: true } } },
    });
    return new Map(leagues.map(({ id, finalBoxScoreWaitMinutes, provider }) => [id, {
      providerId: provider.id, providerCode: provider.code, waitMinutes: finalBoxScoreWaitMinutes, syncStart: provider.syncStart,
    }] as const));
  }
}
