/**
 * The Provider and ProviderLeague tables (#1997): every provider with its leagues in one query,
 * and the Providers page's edits.
 */
import { Prisma, PrismaProviderPlayoffSeeds, PrismaProviderWebhookEventSet } from '@prisma/client';
import type { ProviderLeagueWithItsProvider, ProviderSettingsRepository } from '@poolmaster/shared/db';
import type { ProviderCode, ProviderConnection, ProviderLeagueSettings, ProviderLeagueSettingsCreate, ProviderLeagueSettingsUpdate, ProviderRow, ProviderSettings, ProviderSettingsCreate, ProviderSettingsUpdate } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { mayFailOnConstraint } from '../core/unit-of-work';

const LEAGUE_INCLUDE = {
  sport: { select: { sport: true } },
  syncExpectations: { select: { syncKind: true, expectedGapMinutes: true }, orderBy: { syncKind: 'asc' } },
} satisfies Prisma.ProviderLeagueInclude;

const PROVIDER_INCLUDE = {
  leagues: { include: LEAGUE_INCLUDE, orderBy: { code: 'asc' } },
} satisfies Prisma.ProviderInclude;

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
  };
}

/**
 * The row's connection: its four columns are all set or all null (a CHECK holds the group whole),
 * so one of them null means the provider has none.
 */
function connectionOf({ baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes }: ProviderColumns): ProviderConnection | null {
  if (baseUrl === null || requestsPerMinute === null || webhookPollMinutes === null || webhookRoundPollMinutes === null) return null;
  return { baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes };
}

function toProviderRow(row: ProviderColumns): ProviderRow {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    syncStart: row.syncStart,
    connection: connectionOf(row),
    webhooksEnabled: row.webhooksEnabled,
    hasPlayerStats: row.hasPlayerStats,
    namesOurKeys: row.namesOurKeys,
    isEnabled: row.isEnabled,
  };
}

function toProvider(row: ProviderWithLeaguesRow): ProviderSettings {
  return { ...toProviderRow(row), leagues: row.leagues.map(toProviderLeague) };
}

function toLeagueWithItsProvider(row: LeagueWithProviderRow | null): ProviderLeagueWithItsProvider | null {
  return row === null ? null : { provider: toProviderRow(row.provider), league: toProviderLeague(row) };
}

export class PrismaProviderSettingsRepository implements ProviderSettingsRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findAll(): Promise<ProviderSettings[]> {
    const rows = await this.prisma.provider.findMany({ include: PROVIDER_INCLUDE, orderBy: { code: 'asc' } });
    return rows.map(toProvider);
  }

  async findById(id: string): Promise<ProviderSettings | null> {
    const row = await this.prisma.provider.findUnique({ where: { id }, include: PROVIDER_INCLUDE });
    return row === null ? null : toProvider(row);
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

  async findLeagueById(providerLeagueId: string): Promise<ProviderLeagueWithItsProvider | null> {
    return toLeagueWithItsProvider(await this.prisma.providerLeague.findUnique({ where: { id: providerLeagueId }, include: LEAGUE_WITH_PROVIDER_INCLUDE }));
  }

  async findLeagueByCode(providerCode: ProviderCode, providerLeagueCode: string): Promise<ProviderLeagueWithItsProvider | null> {
    // A provider's leagues are unique by code, and a provider by its own: at most one row.
    return toLeagueWithItsProvider(await this.prisma.providerLeague.findFirst({ where: { code: providerLeagueCode, provider: { code: providerCode } }, include: LEAGUE_WITH_PROVIDER_INCLUDE }));
  }

  async createIfMissing(provider: ProviderSettingsCreate): Promise<ProviderSettings> {
    try {
      const row = await mayFailOnConstraint(() => this.prisma.provider.create({ data: provider, include: PROVIDER_INCLUDE }));
      return toProvider(row);
    } catch (error) {
      // The unique key on a provider's code decides, so two calls at once make one row and both answer it.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      const row = await this.prisma.provider.findUniqueOrThrow({ where: { code: provider.code }, include: PROVIDER_INCLUDE });
      return toProvider(row);
    }
  }

  async update(id: string, updates: ProviderSettingsUpdate): Promise<ProviderSettings | 'NOT_FOUND'> {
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

  async createLeague(providerId: string, league: ProviderLeagueSettingsCreate): Promise<ProviderLeagueSettings | 'CODE_TAKEN'> {
    const { sport, ...columns } = league;
    try {
      const row = await this.prisma.providerLeague.create({
        data: {
          ...columns,
          provider: { connect: { id: providerId } },
          sport: { connect: { sport } },
          // A league added here is one no feed reads: it sends no webhook events and no playoff seeds.
          webhookEventSet: PrismaProviderWebhookEventSet.NONE,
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

  async findIdsByCodes(codes: readonly ProviderCode[]): Promise<Map<ProviderCode, string>> {
    if (codes.length === 0) return new Map();
    const rows = await this.prisma.provider.findMany({ where: { code: { in: [...new Set(codes)] } }, select: { id: true, code: true } });
    return new Map(rows.map((row) => [row.code, row.id]));
  }
}
