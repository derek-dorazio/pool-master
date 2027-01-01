import { Credential } from '../../../packages/core-api/src/core/config';
import { ProviderCode, ProviderSyncKind, ProviderSyncStart, ProviderWebhookEventSet, Sport, type ProviderLeagueSettings, type ProviderSettings, type SportConfig } from '@poolmaster/shared/domain';
import type { ProviderSettingsRepository } from '@poolmaster/shared/db';
import type { StatsReadingLeague } from '../../../packages/core-api/src/modules/sport-catalog/clutch-card-offering-reader';
import { ProviderSettingsService } from '../../../packages/core-api/src/modules/ingestion/provider-settings-service';
import { ProviderWebhookSwitch } from '../../../packages/core-api/src/modules/ingestion/provider-webhook-switch';
import { BALLDONTLIE_TEST_LEAGUES, balldontlieTestProvider, poolmasterTestProvider, providerRowOf } from '../../support/balldontlie-provider-rows';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';

/** Each sport's row, its id read off its value. */
const findBySport = (sport: Sport): Promise<SportConfig> => Promise.resolve({ id: `sport-${sport}`, sport } as SportConfig);
const sportOfId = (sportId: string): Sport => expectDefined(Object.values(Sport).find((sport) => `sport-${sport}` === sportId));

/** The provider rows in memory, with the repository's answers and what the table holds now. */
function rowsRepository(initial: ProviderSettings[]): ProviderSettingsRepository & { rowsNow(): ProviderSettings[] } {
  let rows = initial;
  return {
    rowsNow: () => rows,
    findAll: () => Promise.resolve(rows),
    findById: (id) => Promise.resolve(rows.find((row) => row.id === id) ?? null),
    findRowByCode: (code) => Promise.resolve(rows.find((row) => row.code === code) ?? null),
    findByCode: (code) => Promise.resolve(rows.find((row) => row.code === code) ?? null),
    findEnabled: () => Promise.resolve(rows.filter((row) => row.isEnabled).map((row) => ({ ...row, leagues: row.leagues.filter((league) => league.isEnabled) }))),
    findLeagueById: (id) => Promise.resolve(rows.flatMap((row) => row.leagues.filter((league) => league.id === id).map((league) => ({ provider: providerRowOf(row), league })))[0] ?? null),
    findLeagueByCode: (code, leagueCode) => Promise.resolve(rows.filter((row) => row.code === code).flatMap((row) => row.leagues.filter((league) => league.code === leagueCode).map((league) => ({ provider: providerRowOf(row), league })))[0] ?? null),
    createIfMissing: (provider) => {
      const existing = rows.find((row) => row.code === provider.code);
      if (existing !== undefined) return Promise.resolve(existing);
      const made: ProviderSettings = { ...provider, id: `provider-${provider.code}`, connection: null, webhooksEnabled: false, isEnabled: true, leagues: [] };
      rows = [...rows, made];
      return Promise.resolve(made);
    },
    findNames: () => { throw new Error('The provider settings service reads no provider by its name alone'); },
    findIdsByCodes: (codes) => Promise.resolve(new Map(rows.filter((row) => codes.includes(row.code)).map((row) => [row.code, row.id]))),
    findPollRankCounts: () => { throw new Error('The provider settings service reads no poll size'); },
    findPlayerDataOfLeagues: () => { throw new Error('The provider settings service reads no league\'s player data by itself'); },
    findMappedLeagues: () => { throw new Error('The provider settings service reads no sport league\'s mapping'); },
    findSyncsCardLeagues: () => { throw new Error('The provider settings service reads no sport league\'s mapping'); },
    findPacedLeagues: () => { throw new Error('The provider settings service reads no sport league\'s mapping'); },
    findLeaguesToCall: () => { throw new Error('The provider settings service reads no sport league\'s mapping'); },
    findProvidersOfLeagues: () => { throw new Error('The provider settings service reads no sport league\'s mapping'); },
    findLeagueRef: () => { throw new Error('The provider settings service reads no sport league\'s mapping'); },
    findPlayoffSeedSource: () => { throw new Error('The provider settings service reads no playoff seeds'); },
    holdProviderOfLeague: () => { throw new Error('The provider settings service holds no provider by itself'); },
    holdForStatsEdit: () => { throw new Error('The provider settings service holds no provider by itself'); },
    findBoxScoreWaits: () => { throw new Error('The provider settings service reads no box score wait by itself'); },
    findStatCorrectionHours: () => { throw new Error('The provider settings service reads no correction window by itself'); },
    edit: (id, updates) => {
      const row = rows.find((each) => each.id === id);
      if (row === undefined) return Promise.resolve('NOT_FOUND' as const);
      const { connection, ...settings } = updates;
      const saved = { ...row, ...settings, connection: row.connection === null ? null : { ...row.connection, ...connection } };
      rows = rows.map((each) => (each.id === id ? saved : each));
      return Promise.resolve(saved);
    },
    createLeague: (providerId, league) => {
      const row = rows.find((each) => each.id === providerId);
      if (row === undefined) return Promise.reject(new Error('The service reads the provider before it adds a league'));
      if (row.leagues.some((each) => each.code === league.code)) return Promise.resolve('CODE_TAKEN' as const);
      const { sportId, ...columns } = league;
      const saved: ProviderLeagueSettings = { ...columns, sport: sportOfId(sportId), id: `league-${league.code}`, providerId, webhookEventSet: ProviderWebhookEventSet.NONE, loadExpectations: [], isEnabled: true, listsPlayers: true, pollRankCount: league.pollRankCount ?? null };
      rows = rows.map((each) => (each.id === providerId ? { ...each, leagues: [...each.leagues, saved] } : each));
      return Promise.resolve(saved);
    },
    updateLeague: (providerId, leagueId, updates) => {
      const row = rows.find((each) => each.id === providerId);
      const league = row?.leagues.find((each) => each.id === leagueId);
      if (row === undefined || league === undefined) return Promise.resolve(null);
      const saved: ProviderLeagueSettings = { ...league, ...updates };
      rows = rows.map((each) => (each.id === providerId ? { ...each, leagues: each.leagues.map((one) => (one.id === leagueId ? saved : one)) } : each));
      return Promise.resolve(saved);
    },
  };
}

async function setup({ secret, rows = [balldontlieTestProvider({ webhooksEnabled: false })], allowsTestData = true, readingStats = [] }: { secret?: string; rows?: ProviderSettings[]; allowsTestData?: boolean; readingStats?: ReadingLeague[] } = {}) {
  const repository = rowsRepository(rows);
  // What the Provider table holds after a save, as every task reads it at its next piece of work (#3383).
  const table = {
    all: () => repository.rowsNow(),
    byCode: (code: ProviderCode) => repository.rowsNow().find((row) => row.code === code),
    enabledLeagues: (code: ProviderCode) => repository.rowsNow().find((row) => row.code === code)?.leagues.filter((league) => league.isEnabled) ?? [],
    findLeague: (id: string) => repository.rowsNow().flatMap((provider) => provider.leagues.filter((league) => league.id === id).map((league) => ({ provider, league }))).at(0),
  };
  const logger = fakeLogger();
  const webhooks = new ProviderWebhookSwitch(repository, secret === undefined ? {} : { [ProviderCode.BALLDONTLIE]: new Credential(secret) });
  const clutchCards = {
    holdLeaguesReadingStatsFrom: jest.fn().mockResolvedValue(readingStats.map(({ contests, ...league }) => ({ ...league, unfinishedCount: contests.length }))),
    findUnfinishedPlayerPickContests: jest.fn((ids: readonly string[]) => {
      const contests = readingStats.filter((league) => ids.includes(league.id)).flatMap((league) => league.contests.map((contest) => ({ ...contest, sportLeagueId: league.id, sportLeagueName: league.name })));
      return Promise.resolve({ contests, total: contests.length });
    }),
  };
  return { service: new ProviderSettingsService({ repository, webhooks, allowsTestData, logger, clutchCards, sports: { findBySport } }), table, logger, repository, clutchCards };
}

const PROVIDER_ID = balldontlieTestProvider().id;

/** A sport league reading the provider's player stats, with its unfinished player-pick contests. */
type ReadingLeague = Omit<StatsReadingLeague, 'unfinishedCount'> & { contests: { id: string; name: string }[] };

describe('ProviderSettingsService (#1997)', () => {
  it('saves a provider\'s settings to its row, which every task reads at its next piece of work', async () => {
    const { service, table } = await setup();

    const saved = await service.updateProvider(PROVIDER_ID, { connection: { requestsPerMinute: 600, baseUrl: 'https://api.example.test' } });

    expect(saved).toMatchObject({ provider: { connection: { requestsPerMinute: 600, baseUrl: 'https://api.example.test' } }, webhookSecretSet: false });
    expect(table.byCode(ProviderCode.BALLDONTLIE)?.connection?.requestsPerMinute).toBe(600);
  });

  it('refuses to switch webhooks on while the signing secret is not set, logging it and saving nothing', async () => {
    const { service, table, logger } = await setup();

    await expect(service.updateProvider(PROVIDER_ID, { webhooksEnabled: true, connection: { requestsPerMinute: 9 } }))
      .rejects.toMatchObject({ code: 'PROVIDER_WEBHOOK_SECRET_MISSING', statusCode: 422 });
    expect(table.byCode(ProviderCode.BALLDONTLIE)?.connection?.requestsPerMinute).toBe(600);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providerSettings.webhookSecretMissing' }), expect.any(String));
  });

  it('switches webhooks on once the signing secret is set', async () => {
    const { service } = await setup({ secret: 'whsec' });

    expect(await service.updateProvider(PROVIDER_ID, { webhooksEnabled: true })).toMatchObject({ provider: { webhooksEnabled: true }, webhookSecretSet: true });
  });

  it('answers 404 PROVIDER_NOT_FOUND for a provider with no row, whatever is changed', async () => {
    const { service } = await setup();
    const missing = '00000000-0000-4000-8000-000000000000';

    await expect(service.updateProvider(missing, { connection: { requestsPerMinute: 9 } })).rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 404 });
    await expect(service.updateProvider(missing, { webhooksEnabled: true })).rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 404 });
  });

  it('saves one of a provider\'s leagues, and this task takes the provider with it at once', async () => {
    const { service, table } = await setup();
    const mlb = BALLDONTLIE_TEST_LEAGUES.find((league) => league.code === 'mlb');

    const saved = await service.updateLeague(PROVIDER_ID, mlb?.id ?? '', { typicalGameMinutes: 200, isEnabled: false });

    expect(saved).toMatchObject({ code: 'mlb', typicalGameMinutes: 200, isEnabled: false });
    expect(table.enabledLeagues(ProviderCode.BALLDONTLIE).map((league) => league.code)).not.toContain('mlb');
  });

  it('answers 404 PROVIDER_LEAGUE_NOT_FOUND for a league the provider does not have', async () => {
    const { service } = await setup();

    await expect(service.updateLeague(PROVIDER_ID, '00000000-0000-4000-8000-000000000000', { isEnabled: false }))
      .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_NOT_FOUND', statusCode: 404 });
  });

  describe('turning a provider\'s player stats off while a Clutch Card runs (#3536)', () => {
    /** A sport league whose box scores sync reads the provider, offering the Clutch Card while the provider sends player stats. */
    const reading = (name: string, contests: ReadingLeague['contests'], hasPlayerStats = true): ReadingLeague => ({
      id: `sl-${name}`,
      name,
      platformScoringProfileId: 'scoring-1',
      platformRatingProfileId: 'rating-1',
      playerPlatformTierProfileId: 'tiers-1',
      syncProviders: [
        { syncKind: ProviderSyncKind.ROSTER, mapping: { providerHasPlayerStats: hasPlayerStats, providerLeagueListsPlayers: true } },
        { syncKind: ProviderSyncKind.BOX_SCORES, mapping: { providerHasPlayerStats: hasPlayerStats, providerLeagueListsPlayers: true } },
      ],
      contests,
    });
    const withStats = () => [balldontlieTestProvider({ webhooksEnabled: false, hasPlayerStats: true })];

    it('refuses with 409 PROVIDER_CLUTCH_CARD_RUNNING, naming each stranded league\'s unfinished Clutch Cards in its message and its details, and saves nothing', async () => {
      const { service, table, clutchCards } = await setup({
        rows: withStats(),
        readingStats: [reading('PGA Tour', [{ id: 'c1', name: 'Masters Clutch Card' }]), reading('LPGA Tour', [])],
      });

      const refused: unknown = await service.updateProvider(PROVIDER_ID, { hasPlayerStats: false }).catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: 'PROVIDER_CLUTCH_CARD_RUNNING', statusCode: 409 });
      expect(refused instanceof Error ? refused.message : '').toContain('Masters Clutch Card (PGA Tour)');
      expect(refused).toMatchObject({ details: { strandedClutchCards: [{ contestId: 'c1', name: 'Masters Clutch Card', sportLeagueId: 'sl-PGA Tour', sportLeagueName: 'PGA Tour' }], strandedClutchCardTotal: 1 } });
      expect(clutchCards.findUnfinishedPlayerPickContests).toHaveBeenCalledWith(['sl-PGA Tour']);
      expect(clutchCards.holdLeaguesReadingStatsFrom).toHaveBeenCalledWith(PROVIDER_ID);
      expect(table.byCode(ProviderCode.BALLDONTLIE)?.hasPlayerStats).toBe(true);
    });

    it('turns them off when no league offering the Clutch Card has one unfinished, and holds nothing for any other edit', async () => {
      const off = await setup({ rows: withStats(), readingStats: [reading('LPGA Tour', []), reading('Old Tour', [{ id: 'c2', name: 'Not offered' }], false)] });
      expect(await off.service.updateProvider(PROVIDER_ID, { hasPlayerStats: false })).toMatchObject({ provider: { hasPlayerStats: false } });

      const other = await setup({ rows: withStats() });
      await other.service.updateProvider(PROVIDER_ID, { hasPlayerStats: true, connection: { requestsPerMinute: 9 } });
      expect(other.clutchCards.holdLeaguesReadingStatsFrom).not.toHaveBeenCalled();
    });
  });

  describe('a provider league\'s expected gaps between loads (#3282)', () => {
    const TOUR = { ...BALLDONTLIE_TEST_LEAGUES[0], id: '00000000-0000-4000-8000-00000000aa01', providerId: poolmasterTestProvider().id, code: 'tour' };
    const EXPECTATIONS = [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 15 }];

    it('saves them on a league of a provider whose reads return loaded documents, and this task holds them at once', async () => {
      const { service, table } = await setup({ rows: [poolmasterTestProvider({ leagues: [TOUR] })] });

      const saved = await service.updateLeague(TOUR.providerId, TOUR.id, { loadExpectations: EXPECTATIONS });

      expect(saved.loadExpectations).toEqual(EXPECTATIONS);
      expect(table.findLeague(TOUR.id)?.league.loadExpectations).toEqual(EXPECTATIONS);
    });

    it('refuses them with 422 PROVIDER_TAKES_NO_DOCUMENTS on a league of a provider the API calls, naming the provider and saving nothing', async () => {
      const { service, table } = await setup();
      const mlb = BALLDONTLIE_TEST_LEAGUES.find((league) => league.code === 'mlb');

      await expect(service.updateLeague(PROVIDER_ID, mlb?.id ?? '', { typicalGameMinutes: 200, loadExpectations: EXPECTATIONS }))
        .rejects.toMatchObject({ code: 'PROVIDER_TAKES_NO_DOCUMENTS', statusCode: 422, message: 'BALLDONTLIE is read over the network, so nothing is loaded for its leagues and they take no expected gap between loads.' });
      expect(table.findLeague(mlb?.id ?? '')?.league).toMatchObject({ typicalGameMinutes: mlb?.typicalGameMinutes, loadExpectations: [] });
    });

    it('takes an empty list for any league: there is nothing to refuse in having no expectation', async () => {
      const { service } = await setup();
      const mlb = BALLDONTLIE_TEST_LEAGUES.find((league) => league.code === 'mlb');

      await expect(service.updateLeague(PROVIDER_ID, mlb?.id ?? '', { loadExpectations: [] })).resolves.toMatchObject({ loadExpectations: [] });
    });
  });

  describe('a provider that is never called (#3282)', () => {
    const POOLMASTER_ID = poolmasterTestProvider().id;
    const NEW_LEAGUE = { code: 'tour', name: 'Harbor Tour', sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 };

    it('refuses with 422 PROVIDER_NOT_CALLED a change to its connection or switching its webhooks on, saving nothing', async () => {
      const { service, table } = await setup({ rows: [poolmasterTestProvider()] });

      await expect(service.updateProvider(POOLMASTER_ID, { connection: { requestsPerMinute: 9 } })).rejects.toMatchObject({ code: 'PROVIDER_NOT_CALLED', statusCode: 422 });
      await expect(service.updateProvider(POOLMASTER_ID, { webhooksEnabled: true })).rejects.toMatchObject({ code: 'PROVIDER_NOT_CALLED', statusCode: 422 });
      expect(table.byCode(ProviderCode.POOLMASTER)).toMatchObject({ connection: null, webhooksEnabled: false });
    });

    it('saves its other settings, leaving it with no connection', async () => {
      const { service } = await setup({ rows: [poolmasterTestProvider()] });

      await expect(service.updateProvider(POOLMASTER_ID, { hasPlayerStats: true })).resolves.toMatchObject({ provider: { hasPlayerStats: true, connection: null } });
    });

    it('adds a league to it, enabled, and this task serves the league at once, before its next read of the rows', async () => {
      const { service, table } = await setup({ rows: [poolmasterTestProvider()] });

      const saved = await service.createLeague(POOLMASTER_ID, NEW_LEAGUE);

      expect(saved).toMatchObject({ ...NEW_LEAGUE, providerId: POOLMASTER_ID, isEnabled: true });
      expect(table.enabledLeagues(ProviderCode.POOLMASTER).map((league) => league.code)).toEqual(['tour']);
    });

    it('refuses with 409 PROVIDER_LEAGUE_CODE_TAKEN a second league with a code it already has, naming the code', async () => {
      const { service, table } = await setup({ rows: [poolmasterTestProvider()] });
      await service.createLeague(POOLMASTER_ID, NEW_LEAGUE);

      await expect(service.createLeague(POOLMASTER_ID, { ...NEW_LEAGUE, name: 'Another' }))
        .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_CODE_TAKEN', statusCode: 409, message: 'PoolMaster already has a league with the code "tour".' });
      expect(table.byCode(ProviderCode.POOLMASTER)?.leagues).toHaveLength(1);
    });

    it('refuses with 422 PROVIDER_LEAGUES_NOT_ADDABLE a league for a provider the API calls, whose leagues are the ones its feed reads', async () => {
      const { service, table } = await setup();

      await expect(service.createLeague(PROVIDER_ID, NEW_LEAGUE)).rejects.toMatchObject({ code: 'PROVIDER_LEAGUES_NOT_ADDABLE', statusCode: 422 });
      expect(table.byCode(ProviderCode.BALLDONTLIE)?.leagues.map((league) => league.code)).not.toContain('tour');
    });

    it('answers 404 PROVIDER_NOT_FOUND for a league added to a provider with no row', async () => {
      const { service } = await setup({ rows: [poolmasterTestProvider()] });

      await expect(service.createLeague('00000000-0000-4000-8000-000000000000', NEW_LEAGUE)).rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 404 });
    });
  });

  describe('the test data provider (#3282)', () => {
    it('makes the TEST_DATA row where there is none, answers its id, and this task holds it at once as a provider that names our keys and syncs on load', async () => {
      const { service, table } = await setup();

      const made = await service.createTestDataProvider();

      const held = table.byCode(ProviderCode.TEST_DATA);
      expect(made).toEqual({ providerId: held?.id });
      expect(held).toMatchObject({ code: ProviderCode.TEST_DATA, namesOurKeys: true, syncStart: ProviderSyncStart.ON_LOAD, isEnabled: true });
    });

    it('[run-twice] answers the same row the second time and holds one TEST_DATA provider', async () => {
      const { service, table } = await setup();
      const first = await service.createTestDataProvider();

      const second = await service.createTestDataProvider();

      expect(second).toEqual(first);
      expect(table.all().filter((provider) => provider.code === ProviderCode.TEST_DATA)).toHaveLength(1);
    });

    it('refuses with 403 TEST_DATA_NOT_ALLOWED where the environment allows no test data, writes no row and logs the refusal', async () => {
      const { service, table, repository, logger } = await setup({ allowsTestData: false });

      await expect(service.createTestDataProvider()).rejects.toMatchObject({ code: 'TEST_DATA_NOT_ALLOWED', statusCode: 403 });

      expect(table.byCode(ProviderCode.TEST_DATA)).toBeUndefined();
      expect((await repository.findAll()).map((row) => row.code)).not.toContain(ProviderCode.TEST_DATA);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providerSettings.testDataRefused' }), expect.any(String));
    });
  });
});
