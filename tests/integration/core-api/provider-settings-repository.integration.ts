import { randomUUID } from 'crypto';
import { ProviderCode, ProviderSyncKind, ProviderSyncStart, Sport } from '@poolmaster/shared/domain';
import { cleanupTestData, eachCallAsWriteRoute, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners, sportIdOf } from '../helpers';

// The Provider and ProviderLeague port against real Postgres (#1997): the refusals the
// Providers page's edits answer with, from the database's own keys and constraints. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const repository = () => eachCallAsWriteRoute(integrationOwners().ingestion.providerSettings, ['createIfMissing', 'edit', 'updateLeague', 'createLeague']);

async function seededProvider() {
  return getPrisma().provider.findUniqueOrThrow({
    where: { code: ProviderCode.BALLDONTLIE },
    include: { leagues: { orderBy: { code: 'asc' } } },
  });
}

describe('PrismaProviderSettingsRepository', () => {
  it('answers NOT_FOUND for an update of a provider id no row has, and null when reading one', async () => {
    const missing = randomUUID();

    await expect(repository().edit(missing, { connection: { requestsPerMinute: 10 } })).resolves.toBe('NOT_FOUND');
    await expect(repository().findById(missing)).resolves.toBeNull();
  });

  it('passes on a refusal it does not own unchanged, such as a rate the CHECK constraint refuses', async () => {
    const provider = await seededProvider();

    await expect(repository().edit(provider.id, { connection: { requestsPerMinute: 0 } })).rejects.toThrow();
    await expect(seededProvider()).resolves.toMatchObject({ requestsPerMinute: provider.requestsPerMinute });
  });

  it('changes no league and answers null for a league under another provider id, or a league id no row has', async () => {
    const provider = await seededProvider();
    const [league] = provider.leagues;

    await expect(repository().updateLeague(randomUUID(), league.id, { typicalGameMinutes: league.typicalGameMinutes + 1 })).resolves.toBeNull();
    await expect(repository().updateLeague(provider.id, randomUUID(), { typicalGameMinutes: 30 })).resolves.toBeNull();
    const after = await getPrisma().providerLeague.findUniqueOrThrow({ where: { id: league.id } });
    expect(after.typicalGameMinutes).toBe(league.typicalGameMinutes);
  });

  it('seeds every league a 48-hour stat correction window (#2666), saves a new one, and refuses one outside 1 to 720 hours at the database', async () => {
    const provider = await seededProvider();
    const [league] = provider.leagues;
    expect(provider.leagues.map((each) => each.statCorrectionHours)).toEqual(provider.leagues.map(() => 48));

    await expect(repository().updateLeague(provider.id, league.id, { statCorrectionHours: 72 })).resolves.toMatchObject({ id: league.id, statCorrectionHours: 72 });
    await expect(repository().updateLeague(provider.id, league.id, { statCorrectionHours: 721 })).rejects.toThrow();

    await repository().updateLeague(provider.id, league.id, { statCorrectionHours: league.statCorrectionHours });
  });

  it('[leaves-others] PrismaProviderSettingsRepository.updateLeague changes the league named, leaving the provider\'s other leagues', async () => {
    const provider = await seededProvider();
    const [league, ...others] = provider.leagues;

    await repository().updateLeague(provider.id, league.id, { typicalGameMinutes: league.typicalGameMinutes + 1 });

    try {
      expect(others.length).toBeGreaterThan(0);
      expect(await getPrisma().providerLeague.findMany({ where: { id: { in: others.map((each) => each.id) } }, orderBy: { code: 'asc' } })).toEqual(others);
    } finally {
      await repository().updateLeague(provider.id, league.id, { typicalGameMinutes: league.typicalGameMinutes });
    }
  });

  it('createLeague adds an enabled league that sends no webhook events to the provider, with the weekly poll size it is given, answers CODE_TAKEN for a code the provider already has, and adds none then', async () => {
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER } });
    const code = `repo-${randomUUID().slice(0, 12)}`;
    const columns = { code, name: 'Repository League', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120, pollRankCount: 25 };
    const league = { ...columns, sportId: await sportIdOf(Sport.GOLF) };

    try {
      const added = await repository().createLeague(provider.id, league);
      const again = await repository().createLeague(provider.id, { ...league, name: 'Second' });

      expect(added).toMatchObject({ ...columns, sport: Sport.GOLF, isEnabled: true, webhookEventSet: 'NONE' });
      expect(again).toBe('CODE_TAKEN');
      expect(await getPrisma().providerLeague.findMany({ where: { providerId: provider.id, code }, select: { name: true } })).toEqual([{ name: 'Repository League' }]);
      expect((await repository().findByCode(provider.code))?.leagues.map((each) => each.code)).toContain(code);
    } finally {
      await getPrisma().providerLeague.deleteMany({ where: { providerId: provider.id, code } });
    }
  });

  it('createIfMissing makes the provider row where its code has none (enabled, never called, no league), and answers that same row unchanged when called again', async () => {
    const testData = { code: ProviderCode.TEST_DATA, name: 'Test data', syncStart: ProviderSyncStart.ON_LOAD, namesOurKeys: true, hasPlayerStats: true };

    try {
      const made = await repository().createIfMissing(testData);
      const again = await repository().createIfMissing({ ...testData, name: 'Another name' });

      expect(made).toMatchObject({ ...testData, connection: null, webhooksEnabled: false, isEnabled: true });
      expect(again).toEqual(made);
      expect(await getPrisma().provider.count({ where: { code: ProviderCode.TEST_DATA } })).toBe(1);
    } finally {
      await getPrisma().provider.deleteMany({ where: { code: ProviderCode.TEST_DATA } });
    }
  });

  it('createIfMissing answers a seeded provider as it stands, changing none of its settings', async () => {
    const before = await repository().findById((await seededProvider()).id);

    const answered = await repository().createIfMissing({ code: ProviderCode.BALLDONTLIE, name: 'Renamed', syncStart: ProviderSyncStart.ON_LOAD, namesOurKeys: true, hasPlayerStats: false });

    expect(answered).toEqual(before);
    expect(await repository().findById(answered.id)).toEqual(before);
  });

  it('[leaves-others] PrismaProviderSettingsRepository.updateLeague replaces a league\'s expected gaps between loads as one set, by sync kind, leaving another league\'s and the league\'s other settings', async () => {
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER } });
    const columns = { name: 'Gap League', sportId: await sportIdOf(Sport.GOLF), quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 };
    const codes = [`gap-a-${randomUUID().slice(0, 8)}`, `gap-b-${randomUUID().slice(0, 8)}`];

    try {
      const [first, second] = [await repository().createLeague(provider.id, { ...columns, code: codes[0] }), await repository().createLeague(provider.id, { ...columns, code: codes[1] })];
      if (first === 'CODE_TAKEN' || second === 'CODE_TAKEN') throw new Error('The test leagues were not made');
      const others = [{ syncKind: ProviderSyncKind.ROSTER, expectedGapMinutes: 1440 }];
      await repository().updateLeague(provider.id, second.id, { loadExpectations: others });

      const set = await repository().updateLeague(provider.id, first.id, { loadExpectations: [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 15 }, { syncKind: ProviderSyncKind.FIELD, expectedGapMinutes: 60 }] });
      const replaced = await repository().updateLeague(provider.id, first.id, { loadExpectations: [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 30 }] });
      const untouched = await repository().updateLeague(provider.id, first.id, { typicalGameMinutes: 301 });

      expect(set?.loadExpectations).toEqual([{ syncKind: 'FIELD', expectedGapMinutes: 60 }, { syncKind: 'SCORES', expectedGapMinutes: 15 }]);
      expect(replaced).toMatchObject({ typicalGameMinutes: 300, loadExpectations: [{ syncKind: 'SCORES', expectedGapMinutes: 30 }] });
      expect(untouched).toMatchObject({ typicalGameMinutes: 301, loadExpectations: [{ syncKind: 'SCORES', expectedGapMinutes: 30 }] });
      const held = (await repository().findAll()).find((each) => each.id === provider.id)?.leagues ?? [];
      expect(held.find((league) => league.id === second.id)?.loadExpectations).toEqual(others);
      expect((await repository().updateLeague(provider.id, first.id, { loadExpectations: [] }))?.loadExpectations).toEqual([]);
    } finally {
      await getPrisma().providerLeague.deleteMany({ where: { providerId: provider.id, code: { in: codes } } });
    }
  });

  it('refuses at the database an expected gap outside a minute to thirty days, and a second gap for one sync kind, saving neither', async () => {
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER } });
    const code = `gap-c-${randomUUID().slice(0, 8)}`;

    try {
      const league = await repository().createLeague(provider.id, { code, name: 'Gap League', sportId: await sportIdOf(Sport.GOLF), quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 });
      if (league === 'CODE_TAKEN') throw new Error('The test league was not made');

      await expect(getPrisma().providerLeagueSyncExpectation.create({ data: { providerLeagueId: league.id, syncKind: 'SCORES', expectedGapMinutes: 0 } })).rejects.toThrow();
      await expect(getPrisma().providerLeagueSyncExpectation.create({ data: { providerLeagueId: league.id, syncKind: 'SCORES', expectedGapMinutes: 43_201 } })).rejects.toThrow();
      await getPrisma().providerLeagueSyncExpectation.create({ data: { providerLeagueId: league.id, syncKind: 'SCORES', expectedGapMinutes: 43_200 } });
      await expect(getPrisma().providerLeagueSyncExpectation.create({ data: { providerLeagueId: league.id, syncKind: 'SCORES', expectedGapMinutes: 5 } })).rejects.toThrow();
      expect((await repository().findByCode(provider.code))?.leagues.find((each) => each.id === league.id)?.loadExpectations).toEqual([{ syncKind: 'SCORES', expectedGapMinutes: 43_200 }]);
    } finally {
      await getPrisma().providerLeague.deleteMany({ where: { providerId: provider.id, code } });
    }
  });
});

describe('PrismaProviderSettingsRepository reads of the rows as they are now (#3383)', () => {
  /** A league under POOLMASTER, deleted when the test ends. */
  async function withLeague<T>(run: (made: { providerId: string; id: string; code: string }) => Promise<T>): Promise<T> {
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER } });
    const code = `read-${randomUUID().slice(0, 12)}`;
    const made = await repository().createLeague(provider.id, { code, name: 'Read League', sportId: await sportIdOf(Sport.GOLF), quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 });
    if (made === 'CODE_TAKEN') throw new Error('The test league was not made');
    try {
      return await run({ providerId: provider.id, id: made.id, code });
    } finally {
      await getPrisma().providerLeague.deleteMany({ where: { id: made.id } });
    }
  }

  it('findByCode answers the provider with every league of its own, enabled or not, and null for a code no row has', async () => {
    const seeded = await seededProvider();
    const [league] = seeded.leagues;
    await getPrisma().providerLeague.update({ where: { id: league.id }, data: { isEnabled: false } });

    try {
      const found = await repository().findByCode(ProviderCode.BALLDONTLIE);

      expect(found).toEqual({ ...(await repository().findById(seeded.id)), leagues: found?.leagues });
      expect(found?.leagues.map((each) => each.id).sort()).toEqual(seeded.leagues.map((each) => each.id).sort());
      expect(found?.leagues.find((each) => each.id === league.id)?.isEnabled).toBe(false);
      await expect(repository().findByCode(ProviderCode.TEST_DATA)).resolves.toBeNull();
    } finally {
      await getPrisma().providerLeague.update({ where: { id: league.id }, data: { isEnabled: true } });
    }
  });

  it('findById and findRowByCode answer the same row of the provider, without its leagues, and null for an id or code no row has', async () => {
    const row = await seededProvider();

    expect(await repository().findRowByCode(ProviderCode.BALLDONTLIE)).toEqual(await repository().findById(row.id));
    expect(await repository().findRowByCode(ProviderCode.BALLDONTLIE)).toMatchObject({ id: row.id, code: ProviderCode.BALLDONTLIE, name: row.name });
    expect(await repository().findRowByCode(ProviderCode.BALLDONTLIE)).not.toHaveProperty('leagues');
    await expect(repository().findRowByCode(ProviderCode.TEST_DATA)).resolves.toBeNull();
    await expect(repository().findById(randomUUID())).resolves.toBeNull();
  });

  it('findLeagueById answers a league with its provider\'s row, its sport and its expected gaps, switched on or off, and null for an id no row has', async () => {
    await withLeague(async ({ providerId, id, code }) => {
      await repository().updateLeague(providerId, id, { isEnabled: false, loadExpectations: [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 15 }] });

      const found = await repository().findLeagueById(id);

      expect(found).toMatchObject({
        provider: { id: providerId, code: ProviderCode.POOLMASTER, connection: null, syncStart: ProviderSyncStart.ON_LOAD, isEnabled: true },
        league: { id, providerId, code, sport: Sport.GOLF, isEnabled: false, loadExpectations: [{ syncKind: 'SCORES', expectedGapMinutes: 15 }] },
      });
      expect(found?.provider).not.toHaveProperty('leagues');
      await expect(repository().findLeagueById(randomUUID())).resolves.toBeNull();
    });
  });

  it('findPlayerDataOfLeagues answers whether each league named lists players and its provider sends player stats, findPlayoffSeedSource one league\'s playoff seeds and provider, and neither anything for an id no row has', async () => {
    const seeded = await seededProvider();
    const [first, second] = seeded.leagues;
    const { playoffSeeds } = await getPrisma().providerLeague.findUniqueOrThrow({ where: { id: first.id }, select: { playoffSeeds: true } });

    expect(await repository().findPlayerDataOfLeagues([first.id, second.id, first.id, randomUUID()])).toEqual(new Map([
      [first.id, { listsPlayers: first.listsPlayers, hasPlayerStats: seeded.hasPlayerStats }],
      [second.id, { listsPlayers: second.listsPlayers, hasPlayerStats: seeded.hasPlayerStats }],
    ]));
    expect(await repository().findPlayerDataOfLeagues([])).toEqual(new Map());
    expect(await repository().findPlayoffSeedSource(first.id)).toEqual({ playoffSeeds, provider: { id: seeded.id, code: ProviderCode.BALLDONTLIE } });
    await expect(repository().findPlayoffSeedSource(randomUUID())).resolves.toBeNull();
  });

  it('findMappedLeagues, findPacedLeagues, findLeaguesToCall and findProvidersOfLeagues each answer the leagues named by id with their provider, leave out an id no league has, and no ids answer none (#3994)', async () => {
    const provider = await seededProvider();
    const [first, second] = provider.leagues;
    const ids = [first.id, second.id, randomUUID()];

    const mapped = await repository().findMappedLeagues(ids);
    const paced = await repository().findPacedLeagues(ids);
    const called = await repository().findLeaguesToCall(ids);

    expect(mapped.get(first.id)).toEqual({
      providerLeagueId: first.id, providerLeagueCode: first.code, providerLeagueName: first.name, providerLeagueListsPlayers: first.listsPlayers, providerLeagueStatCorrectionHours: first.statCorrectionHours,
      providerCode: provider.code, providerName: provider.name, providerRowId: provider.id, providerIsEnabled: provider.isEnabled, providerHasPlayerStats: provider.hasPlayerStats, providerSyncStart: provider.syncStart,
    });
    expect(paced.get(first.id)).toMatchObject({ mapped: mapped.get(first.id), pace: { typicalGameMinutes: first.typicalGameMinutes, quietAfterMinutes: first.quietAfterMinutes, provider: { syncStart: provider.syncStart } } });
    expect(called.get(first.id)).toEqual(await repository().findLeagueById(first.id).then((found) => found && { provider: found.provider, league: expect.objectContaining({ id: first.id, code: first.code, sport: found.league.sport }) as unknown }));
    await expect(repository().findProvidersOfLeagues(ids)).resolves.toEqual(new Map([first, second].map((league) => [league.id, { id: provider.id, code: provider.code, name: provider.name, namesOurKeys: provider.namesOurKeys }])));
    expect([mapped.size, paced.size, called.size]).toEqual([2, 2, 2]);
    await expect(Promise.all([repository().findMappedLeagues([]), repository().findPacedLeagues([]), repository().findLeaguesToCall([]), repository().findProvidersOfLeagues([])])).resolves.toEqual([new Map(), new Map(), new Map(), new Map()]);
  });

  it('findLeagueRef answers the ids of the league of that code under that provider, and null under another provider or for a code it has none of (#3994)', async () => {
    const provider = await seededProvider();
    const [league] = provider.leagues;

    await expect(repository().findLeagueRef(ProviderCode.BALLDONTLIE, league.code)).resolves.toEqual({ id: league.id, providerId: provider.id });
    await expect(repository().findLeagueRef(ProviderCode.POOLMASTER, league.code)).resolves.toBeNull();
    await expect(repository().findLeagueRef(ProviderCode.BALLDONTLIE, 'no-such-league')).resolves.toBeNull();
  });

  it('findLeagueByCode answers the league of that code under that provider with its provider, and null under another provider or for a code it has none of', async () => {
    await withLeague(async ({ providerId, id, code }) => {
      await expect(repository().findLeagueByCode(ProviderCode.POOLMASTER, code)).resolves.toMatchObject({ provider: { id: providerId }, league: { id, code } });
      await expect(repository().findLeagueByCode(ProviderCode.BALLDONTLIE, code)).resolves.toBeNull();
      await expect(repository().findLeagueByCode(ProviderCode.POOLMASTER, `${code}-none`)).resolves.toBeNull();
    });
  });

  it('findLeagueByCode answers a called provider\'s league with the provider\'s connection whole', async () => {
    const seeded = await seededProvider();

    const found = await repository().findLeagueByCode(ProviderCode.BALLDONTLIE, seeded.leagues[0].code);

    expect(found?.provider.connection).toEqual({ baseUrl: seeded.baseUrl, requestsPerMinute: seeded.requestsPerMinute, webhookPollMinutes: seeded.webhookPollMinutes, webhookRoundPollMinutes: seeded.webhookRoundPollMinutes });
  });

  it('findEnabled answers the providers that are switched on, each with only its leagues that are switched on, and reads a row changed a moment ago as it is now', async () => {
    await withLeague(async ({ providerId, id }) => {
      const seeded = await seededProvider();
      const leagueIdsOf = async (code: ProviderCode) => (await repository().findEnabled()).find((each) => each.code === code)?.leagues.map((each) => each.id);

      expect((await repository().findEnabled()).map((each) => each.code).sort()).toEqual([ProviderCode.BALLDONTLIE, ProviderCode.POOLMASTER]);
      expect(await leagueIdsOf(ProviderCode.POOLMASTER)).toContain(id);

      await repository().updateLeague(providerId, id, { isEnabled: false });
      expect(await leagueIdsOf(ProviderCode.POOLMASTER)).not.toContain(id);

      await getPrisma().provider.update({ where: { id: seeded.id }, data: { isEnabled: false } });
      try {
        expect((await repository().findEnabled()).map((each) => each.code)).toEqual([ProviderCode.POOLMASTER]);
      } finally {
        await getPrisma().provider.update({ where: { id: seeded.id }, data: { isEnabled: true } });
      }
    });
  });
});
