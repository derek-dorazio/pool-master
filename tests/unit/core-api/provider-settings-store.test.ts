import { ProviderCode, type ProviderSettings } from '@poolmaster/shared/domain';
import { PROVIDER_SETTINGS_REFRESH_MS, ProviderSettingsStore } from '../../../packages/core-api/src/modules/ingestion/provider-settings-store';
import { ProviderWebhookSwitch } from '../../../packages/core-api/src/modules/ingestion/provider-webhook-switch';
import { BALLDONTLIE_TEST_LEAGUES, balldontlieTestProvider, poolmasterTestProvider } from '../../support/balldontlie-provider-rows';
import { fakeLogger } from '../../support/fake-logger';

function storeOf(rows: () => Promise<ProviderSettings[]>, logger = fakeLogger()) {
  return new ProviderSettingsStore({ findAll: rows }, logger);
}

describe('ProviderSettingsStore (#1997)', () => {
  afterEach(() => jest.useRealTimers());

  it('holds nothing before it loads, and every provider with its leagues once it has', async () => {
    const store = storeOf(() => Promise.resolve([balldontlieTestProvider()]));
    expect(store.all()).toEqual([]);

    await store.load();

    expect(store.byCode(ProviderCode.BALLDONTLIE)?.name).toBe('BALLDONTLIE');
    expect(store.enabledLeagues(ProviderCode.BALLDONTLIE)).toHaveLength(BALLDONTLIE_TEST_LEAGUES.length);
  });

  it('lists only a provider\'s enabled leagues, and none for a provider with no row', async () => {
    const leagues = BALLDONTLIE_TEST_LEAGUES.map((league) => (league.code === 'mlb' ? { ...league, isEnabled: false } : league));
    const store = storeOf(() => Promise.resolve([balldontlieTestProvider({ leagues })]));
    await store.load();

    expect(store.enabledLeagues(ProviderCode.BALLDONTLIE).map((league) => league.code)).not.toContain('mlb');
    const empty = storeOf(() => Promise.resolve([]));
    await empty.load();
    expect(empty.enabledLeagues(ProviderCode.BALLDONTLIE)).toEqual([]);
  });

  it('finds a provider league with its provider by the league\'s id, and nothing for an id no provider has', async () => {
    const store = storeOf(() => Promise.resolve([balldontlieTestProvider()]));
    await store.load();
    const nfl = BALLDONTLIE_TEST_LEAGUES.find((league) => league.code === 'nfl');

    expect(store.findLeague(nfl?.id ?? '')).toMatchObject({ provider: { code: ProviderCode.BALLDONTLIE }, league: { code: 'nfl' } });
    expect(store.findLeague('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('takes a saved provider at once, in place of the one it held', async () => {
    const store = storeOf(() => Promise.resolve([balldontlieTestProvider()]));
    await store.load();

    store.replace(balldontlieTestProvider({}, { requestsPerMinute: 600 }));

    expect(store.all()).toHaveLength(1);
    expect(store.byCode(ProviderCode.BALLDONTLIE)?.connection?.requestsPerMinute).toBe(600);
  });

  it('adds a saved provider it did not hold, in Provider code order', async () => {
    const store = storeOf(() => Promise.resolve([balldontlieTestProvider()]));
    await store.load();
    const earlier = { ...balldontlieTestProvider(), id: '00000000-0000-4000-8000-0000000000f1', code: 'AAA_FEED' as ProviderCode };

    store.replace(earlier);

    expect(store.all().map((provider) => provider.id)).toEqual([earlier.id, balldontlieTestProvider().id]);
  });

  it('refreshes every minute by default, and keeps the last rows on a failed read even with no logger', async () => {
    jest.useFakeTimers();
    const reads = [
      Promise.resolve([balldontlieTestProvider({}, { requestsPerMinute: 60 })]),
      Promise.reject(new Error('database down')),
      Promise.resolve([balldontlieTestProvider({}, { requestsPerMinute: 600 })]),
    ];
    const store = new ProviderSettingsStore({ findAll: () => reads.shift() ?? Promise.resolve([]) });
    await store.load();
    store.start();

    await jest.advanceTimersByTimeAsync(PROVIDER_SETTINGS_REFRESH_MS);
    expect(store.byCode(ProviderCode.BALLDONTLIE)?.connection?.requestsPerMinute).toBe(60);
    await jest.advanceTimersByTimeAsync(PROVIDER_SETTINGS_REFRESH_MS);
    store.stop();

    expect(store.byCode(ProviderCode.BALLDONTLIE)?.connection?.requestsPerMinute).toBe(600);
  });

  it('reads the rows again on each refresh, and keeps the last rows and logs when a read fails', async () => {
    jest.useFakeTimers();
    const logger = fakeLogger();
    const reads = [
      Promise.resolve([balldontlieTestProvider({}, { requestsPerMinute: 60 })]),
      Promise.reject(new Error('database down')),
    ];
    const store = storeOf(() => reads.shift() ?? Promise.resolve([]), logger);
    await store.load();
    store.start(1_000);
    store.start(1_000);

    await jest.advanceTimersByTimeAsync(1_000);
    store.stop();

    expect(store.byCode(ProviderCode.BALLDONTLIE)?.connection?.requestsPerMinute).toBe(60);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providerSettings.refreshFailed' }), expect.any(String));
  });

  it('tells its listeners after each read of the rows and after each save it takes, with the new rows already held', async () => {
    let rows = [balldontlieTestProvider()];
    const store = storeOf(() => Promise.resolve(rows));
    const seen: number[] = [];
    store.onRowsChanged(() => seen.push(store.all().length));

    await store.load();
    rows = [balldontlieTestProvider(), poolmasterTestProvider()];
    await store.load();
    store.replace(poolmasterTestProvider({ isEnabled: false }));

    expect(seen).toEqual([1, 2, 2]);
    expect(store.byCode(ProviderCode.POOLMASTER)?.isEnabled).toBe(false);
  });

  it('tells no listener when a read of the rows fails: the rows held did not change', async () => {
    jest.useFakeTimers();
    const reads = [Promise.resolve([balldontlieTestProvider()]), Promise.reject(new Error('database down'))];
    const store = storeOf(() => reads.shift() ?? Promise.resolve([]));
    await store.load();
    const told = jest.fn();
    store.onRowsChanged(told);
    store.start(1_000);

    await jest.advanceTimersByTimeAsync(1_000);
    store.stop();

    expect(told).not.toHaveBeenCalled();
  });

  it('rereadAfterMissedProvider reads the rows again once for many misses at once, logs the provider each time, and holds a provider another task made once the read settles', async () => {
    let rows = [balldontlieTestProvider()];
    const findAll = jest.fn(() => Promise.resolve(rows));
    const logger = fakeLogger();
    const store = new ProviderSettingsStore({ findAll }, logger);
    await store.load();
    rows = [balldontlieTestProvider(), poolmasterTestProvider()];
    findAll.mockClear();

    store.rereadAfterMissedProvider(ProviderCode.POOLMASTER);
    store.rereadAfterMissedProvider(ProviderCode.POOLMASTER);
    expect(store.byCode(ProviderCode.POOLMASTER)).toBeUndefined();
    await new Promise((resolve) => { setImmediate(resolve); });

    expect(store.byCode(ProviderCode.POOLMASTER)?.code).toBe(ProviderCode.POOLMASTER);
    expect(findAll).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providerSettings.providerMissed', providerCode: ProviderCode.POOLMASTER }), expect.any(String));
  });
});

describe('ProviderWebhookSwitch (#1997)', () => {
  async function switchFor(provider: ProviderSettings, secret?: string) {
    const store = storeOf(() => Promise.resolve([provider]));
    await store.load();
    return new ProviderWebhookSwitch(store, secret === undefined ? {} : { [ProviderCode.BALLDONTLIE]: secret });
  }

  it('is on only while the row is enabled, its webhooks switched on and its secret set', async () => {
    expect((await switchFor(balldontlieTestProvider(), 'whsec')).onProviderIds()).toEqual(['balldontlie']);
    expect((await switchFor(balldontlieTestProvider(), 'whsec')).activeSecret(ProviderCode.BALLDONTLIE)).toBe('whsec');
    expect((await switchFor(balldontlieTestProvider())).onProviderIds()).toEqual([]);
    expect((await switchFor(balldontlieTestProvider({ webhooksEnabled: false }), 'whsec')).activeSecret(ProviderCode.BALLDONTLIE)).toBeUndefined();
    expect((await switchFor(balldontlieTestProvider({ isEnabled: false }), 'whsec')).onProviderIds()).toEqual([]);
  });

  it('logs an error for a provider whose webhooks are switched on without its secret, and nothing once it is set', async () => {
    const logger = fakeLogger();
    (await switchFor(balldontlieTestProvider())).warnFlagsWithoutSecret(logger);
    (await switchFor(balldontlieTestProvider(), 'whsec')).warnFlagsWithoutSecret(logger);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providerWebhooks.secretMissing', providerCode: ProviderCode.BALLDONTLIE }), expect.any(String));
  });

  it('lookingAgain finds what the rows held have at once, reads the rows once more for what they lack, and answers undefined after that one read when it is still missing', async () => {
    // Two tasks' stores over the same rows: the first adds a league, the second has not read it yet.
    const added = { ...BALLDONTLIE_TEST_LEAGUES[0], id: 'league-added', code: 'added' };
    let rows = [balldontlieTestProvider()];
    const findAll = jest.fn(() => Promise.resolve(rows));
    const saving = new ProviderSettingsStore({ findAll }, fakeLogger());
    const other = new ProviderSettingsStore({ findAll }, fakeLogger());
    await saving.load();
    await other.load();
    rows = [balldontlieTestProvider({ leagues: [...BALLDONTLIE_TEST_LEAGUES, added] })];
    saving.replace(rows[0]);
    findAll.mockClear();

    await expect(saving.lookingAgain(() => saving.findLeague('league-added'))).resolves.toMatchObject({ league: { code: 'added' } });
    expect(findAll).not.toHaveBeenCalled();
    expect(other.findLeague('league-added')).toBeUndefined();
    await expect(other.lookingAgain(() => other.findLeague('league-added'))).resolves.toMatchObject({ league: { code: 'added' } });
    expect(findAll).toHaveBeenCalledTimes(1);
    await expect(other.lookingAgain(() => other.findLeague('league-nowhere'))).resolves.toBeUndefined();
    expect(findAll).toHaveBeenCalledTimes(2);
  });

  it('rereadAfterMiss lets a lookup that missed a league another task added succeed once its read has settled, starts one read for many misses at once, and logs the league each time', async () => {
    const added = { ...BALLDONTLIE_TEST_LEAGUES[0], id: 'league-added', code: 'added' };
    let rows = [balldontlieTestProvider()];
    let settle: () => void = () => undefined;
    const findAll = jest.fn(() => Promise.resolve(rows));
    const logger = fakeLogger();
    const saving = new ProviderSettingsStore({ findAll }, fakeLogger());
    const other = new ProviderSettingsStore({ findAll }, logger);
    await saving.load();
    await other.load();
    rows = [balldontlieTestProvider({ leagues: [...BALLDONTLIE_TEST_LEAGUES, added] })];
    saving.replace(rows[0]);
    findAll.mockClear();
    findAll.mockImplementationOnce(() => new Promise((resolve) => { settle = () => { resolve(rows); }; }));

    expect(other.findLeague('league-added')).toBeUndefined();
    other.rereadAfterMiss('league-added');
    other.rereadAfterMiss('league-added');
    expect(other.findLeague('league-added')).toBeUndefined();
    settle();
    await new Promise((resolve) => { setImmediate(resolve); });

    expect(other.findLeague('league-added')).toMatchObject({ league: { code: 'added' } });
    expect(findAll).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providerSettings.leagueMissed', providerLeagueId: 'league-added' }), expect.any(String));
    // A later miss, with no read running, starts a read of its own.
    other.rereadAfterMiss('league-nowhere');
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(findAll).toHaveBeenCalledTimes(2);
  });

  it('rereadAfterMiss keeps the rows held and logs the failure when its read fails, and throws nowhere', async () => {
    const logger = fakeLogger();
    const findAll = jest.fn(() => Promise.resolve([balldontlieTestProvider()]));
    const store = new ProviderSettingsStore({ findAll }, logger);
    await store.load();
    findAll.mockRejectedValueOnce(new Error('database away'));

    store.rereadAfterMiss('league-added');
    await new Promise((resolve) => { setImmediate(resolve); });

    expect(store.byCode(ProviderCode.BALLDONTLIE)?.name).toBe('BALLDONTLIE');
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providerSettings.refreshFailed', providerLeagueId: 'league-added', error: 'database away' }), expect.any(String));
  });
});
