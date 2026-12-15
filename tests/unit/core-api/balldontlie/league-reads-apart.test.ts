import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderLeagueRefusedError, ProviderLeagueUnknownError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { feedScope } from '../../../support/balldontlie-feed-scope';
import { BALLDONTLIE_TEST_LEAGUES } from '../../../support/balldontlie-provider-rows';
import { reg, mappedSeasonTypes } from '../../../support/provider-places';

/**
 * Each league of a sport is read on its own (#1797): a league the plan refuses, or whose read
 * fails, is left out of its sport's teams and logged, and its neighbours still list. Events are
 * read for one league at a time, by its code (#2005).
 * On BALLDONTLIE's free plan college football answers 401, which used to fail the NFL's list too.
 * Football (the NFL and college football) is the sport under test, against the same fake
 * BALLDONTLIE the per-league tests use, which checks every request and reply against the
 * vendor's documents.
 */

const API_KEY = 'test-api-key';
const NOW = Date.UTC(2026, 10, 10);

const refused: FakeRoute = () => ({ status: 401, body: { error: 'Unauthorized' } });
const failing: FakeRoute = () => ({ status: 400, body: { error: 'Bad request' } });

const nflRoutes: Record<string, FakeRoute> = {
  '/nfl/v1/games': pagedRoute(z.object({ data: z.array(z.looseObject({ id: z.number() })) }).parse(readBalldontlieFixture('nfl', 'games-2026-week-12.json')).data),
  '/nfl/v1/standings': () => ({ body: { data: [] } }),
  '/nfl/v1/teams': () => ({ body: readBalldontlieFixture('nfl', 'teams.json') }),
};
const freePlan: Record<string, FakeRoute> = { ...nflRoutes, '/ncaaf/v1/games': refused, '/ncaaf/v1/teams': refused };

function setup(routes: Record<string, FakeRoute>, logger?: FastifyBaseLogger, league: string[] = ['nfl', 'ncaaf'], enabled?: readonly string[]): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league, apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  let now = NOW;
  const adapter = new BalldontlieAdapter({
    connection: () => ({ baseUrl: 'https://api.balldontlie.io', requestsPerMinute: 600 }),
    apiKey: API_KEY,
    leagues: enabled === undefined ? BALLDONTLIE_TEST_LEAGUES : BALLDONTLIE_TEST_LEAGUES.filter((row) => enabled.includes(row.code)),
    now: () => new Date(now),
    sleep: (ms) => { now += ms; return Promise.resolve(); },
    ...(logger && { logger }),
  });
  return {
    adapter,
    api,
    restore: () => {
      global.fetch = originalFetch;
      expect(api.violations).toEqual([]);
    },
  };
}

const pathsRead = (api: FakeBalldontlie) => [...new Set(api.requests.map((request) => request.path))].sort();

describe('BalldontlieAdapter reads each league of a sport on its own', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it('reads only the league with the code asked for, so the NFL year import never asks for college football', async () => {
    const harness = setup(freePlan);
    restore = harness.restore;

    const events = await harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeagueCode: 'nfl', seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026' });

    expect(events.map((event) => event.externalId)).toEqual(['2026']);
    expect(pathsRead(harness.api)).toEqual(['/nfl/v1/games']);
  });

  it('throws a league refusal naming the provider, the league and the status when the plan refuses the one league asked for', async () => {
    const harness = setup(freePlan);
    restore = harness.restore;

    const read = harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeagueCode: 'ncaaf', seasonTypes: mappedSeasonTypes('ncaaf'), providerSeasonId: '2026' });

    await expect(read).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
    await expect(read).rejects.toMatchObject({ providerName: 'BALLDONTLIE', league: 'College Football', status: 401 });
  });

  it('throws a league refusal naming the PGA TOUR when the plan refuses golf\'s tournaments, so a refused golf import gets the clear error too', async () => {
    const harness = setup({ '/pga/v2/tournaments': refused }, undefined, ['pga']);
    restore = harness.restore;

    const read = harness.adapter.getUpcomingEvents(Sport.GOLF, undefined, { providerLeagueCode: 'pga', seasonTypes: mappedSeasonTypes('pga'), providerSeasonId: '2026' });

    await expect(read).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
    await expect(read).rejects.toMatchObject({ providerName: 'BALLDONTLIE', league: 'PGA TOUR', status: 401 });
  });

  it('passes on any other failure of the one league asked for unchanged, so an outage still shows as one', async () => {
    const harness = setup({ ...nflRoutes, '/nfl/v1/games': failing });
    restore = harness.restore;

    const read = harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeagueCode: 'nfl', seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026' });

    await expect(read).rejects.not.toBeInstanceOf(ProviderLeagueRefusedError);
    await expect(read).rejects.toThrow('/nfl/v1/games');
  });

  it('throws an unknown-league error and reads nothing when the code asked for names no enabled league of the sport, rather than listing nothing as if the league were empty', async () => {
    const harness = setup({ ...nflRoutes, '/ncaaf/v1/games': pagedRoute([]), '/ncaaf/v1/teams': () => ({ body: { data: [] } }) });
    restore = harness.restore;

    const read = harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeagueCode: 'xfl', seasonTypes: mappedSeasonTypes('xfl'), providerSeasonId: '2026' });

    await expect(read).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    await expect(read).rejects.toMatchObject({ providerName: 'BALLDONTLIE', providerLeagueCode: 'xfl' });
    expect(pathsRead(harness.api)).toEqual([]);
  });

  it('throws an unknown-league error for a code that names an enabled league of another sport, reading nothing', async () => {
    const harness = setup(nflRoutes);
    restore = harness.restore;

    await expect(harness.adapter.getUpcomingEvents(Sport.GOLF, undefined, { providerLeagueCode: 'nfl', seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026' })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    expect(pathsRead(harness.api)).toEqual([]);
  });

  it('gives no event details and reads no PGA TOUR tournament for an event whose scope names golf when golf is not enabled, or that has no scope', async () => {
    const harness = setup(nflRoutes, undefined, ['nfl'], ['nfl']);
    restore = harness.restore;

    await expect(harness.adapter.getEventDetails('401', feedScope('pga', null))).resolves.toBeNull();
    await expect(harness.adapter.getEventDetails('401', null)).resolves.toBeNull();
    expect(pathsRead(harness.api)).toEqual([]);
  });

  it('fails a live-score read naming the id, and reads no PGA TOUR tournament, for an event whose scope names golf when golf is not enabled', async () => {
    const harness = setup(nflRoutes, undefined, ['nfl'], ['nfl']);
    restore = harness.restore;

    await expect(harness.adapter.getLiveScores('401', feedScope('pga', null))).rejects.toThrow('401');
    expect(pathsRead(harness.api)).toEqual([]);
  });

  it('gives no event details for an NFL week when the NFL is not enabled, reading nothing', async () => {
    const harness = setup({}, undefined, ['pga'], ['pga']);
    restore = harness.restore;

    await expect(harness.adapter.getEventDetails('2026', feedScope('nfl', '2026', [reg(12)]))).resolves.toBeNull();
    expect(pathsRead(harness.api)).toEqual([]);
  });
});
