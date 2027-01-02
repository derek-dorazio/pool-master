import { Credential } from '../../../../packages/core-api/src/core/config';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { Sport, type ProviderEventScope } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderLeagueRefusedError, ProviderLeagueUnknownError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { feedScope } from '../../../support/balldontlie-feed-scope';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { reg, mappedSeasonTypes } from '../../../support/provider-places';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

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

function setup(routes: Record<string, FakeRoute>, logger?: FastifyBaseLogger, league: string[] = ['nfl', 'ncaaf']): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league, apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  let now = NOW;
  const adapter = new BalldontlieAdapter({
    tuning: TEST_PROVIDER_CALL_TUNING,
    apiKey: new Credential(API_KEY),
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

/** The scope with its league's row switched off, as a read finds it after a root admin turns the league off. */
const switchedOff = (scope: ProviderEventScope): ProviderEventScope => ({ ...scope, providerLeague: { ...scope.providerLeague, league: { ...scope.providerLeague.league, isEnabled: false } } });

const pathsRead = (api: FakeBalldontlie) => [...new Set(api.requests.map((request) => request.path))].sort();

describe('BalldontlieAdapter reads each league of a sport on its own', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it('reads only the league with the code asked for, so the NFL year import never asks for college football', async () => {
    const harness = setup(freePlan);
    restore = harness.restore;

    const events = (await harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeague: balldontlieLeague('nfl'), seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026' })).rows;

    expect(events.map((event) => event.externalId)).toEqual(['2026']);
    expect(pathsRead(harness.api)).toEqual(['/nfl/v1/games']);
  });

  it('throws a league refusal naming the provider, the league and the status when the plan refuses the one league asked for', async () => {
    const harness = setup(freePlan);
    restore = harness.restore;

    const read = harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeague: balldontlieLeague('ncaaf'), seasonTypes: mappedSeasonTypes('ncaaf'), providerSeasonId: '2026' });

    await expect(read).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
    await expect(read).rejects.toMatchObject({ providerName: 'BALLDONTLIE', league: 'College Football', status: 401 });
  });

  it('throws a league refusal naming the PGA TOUR when the plan refuses golf\'s tournaments, so a refused golf import gets the clear error too', async () => {
    const harness = setup({ '/pga/v2/tournaments': refused }, undefined, ['pga']);
    restore = harness.restore;

    const read = harness.adapter.getUpcomingEvents(Sport.GOLF, undefined, { providerLeague: balldontlieLeague('pga'), seasonTypes: mappedSeasonTypes('pga'), providerSeasonId: '2026' });

    await expect(read).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
    await expect(read).rejects.toMatchObject({ providerName: 'BALLDONTLIE', league: 'PGA TOUR', status: 401 });
  });

  it('passes on any other failure of the one league asked for unchanged, so an outage still shows as one', async () => {
    const harness = setup({ ...nflRoutes, '/nfl/v1/games': failing });
    restore = harness.restore;

    const read = harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeague: balldontlieLeague('nfl'), seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026' });

    await expect(read).rejects.not.toBeInstanceOf(ProviderLeagueRefusedError);
    await expect(read).rejects.toThrow('/nfl/v1/games');
  });

  it('throws an unknown-league error and reads nothing when the league row asked for names a league the adapter has no reader for, rather than listing nothing as if the league were empty', async () => {
    const harness = setup({ ...nflRoutes, '/ncaaf/v1/games': pagedRoute([]), '/ncaaf/v1/teams': () => ({ body: { data: [] } }) });
    restore = harness.restore;

    const read = harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeague: balldontlieLeague('xfl', { sport: Sport.FOOTBALL }), seasonTypes: mappedSeasonTypes('xfl'), providerSeasonId: '2026' });

    await expect(read).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    await expect(read).rejects.toMatchObject({ providerName: 'BALLDONTLIE', providerLeagueCode: 'xfl' });
    expect(pathsRead(harness.api)).toEqual([]);
  });

  it('throws an unknown-league error and reads nothing for a league whose row, as the read was handed it, is switched off', async () => {
    const harness = setup(nflRoutes);
    restore = harness.restore;

    const read = harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeague: balldontlieLeague('nfl', { isEnabled: false }), seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026' });

    await expect(read).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    expect(pathsRead(harness.api)).toEqual([]);
  });

  it('reads the same league on the next call once its row is handed over switched on, with nothing rebuilt', async () => {
    const harness = setup(nflRoutes);
    restore = harness.restore;
    const options = { seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026' };

    await expect(harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { ...options, providerLeague: balldontlieLeague('nfl', { isEnabled: false }) })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    await expect(harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { ...options, providerLeague: balldontlieLeague('nfl') })).resolves.not.toMatchObject({ rows: [] });
    expect(pathsRead(harness.api)).toContain('/nfl/v1/games');
  });

  it('throws an unknown-league error for a league row of another sport than the one asked for, reading nothing', async () => {
    const harness = setup(nflRoutes);
    restore = harness.restore;

    await expect(harness.adapter.getUpcomingEvents(Sport.GOLF, undefined, { providerLeague: balldontlieLeague('nfl'), seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026' })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    expect(pathsRead(harness.api)).toEqual([]);
  });

  it('gives no event details and reads no PGA TOUR tournament for an event whose scope names golf when golf\'s league row is switched off, or that has no scope', async () => {
    const harness = setup(nflRoutes, undefined, ['nfl']);
    restore = harness.restore;

    await expect(harness.adapter.getEventDetails('401', switchedOff(feedScope('pga', null)))).resolves.toBeNull();
    await expect(harness.adapter.getEventDetails('401', null)).resolves.toBeNull();
    expect(pathsRead(harness.api)).toEqual([]);
  });

  it('fails a live-score read naming the id, and reads no PGA TOUR tournament, for an event whose scope names golf when golf\'s league row is switched off', async () => {
    const harness = setup(nflRoutes, undefined, ['nfl']);
    restore = harness.restore;

    await expect(harness.adapter.getLiveScores('401', switchedOff(feedScope('pga', null)))).rejects.toThrow('401');
    expect(pathsRead(harness.api)).toEqual([]);
  });

  it('gives no event details for an NFL week when the NFL\'s league row is switched off, reading nothing', async () => {
    const harness = setup({}, undefined, ['pga']);
    restore = harness.restore;

    await expect(harness.adapter.getEventDetails('2026', switchedOff(feedScope('nfl', '2026', [reg(12)])))).resolves.toBeNull();
    expect(pathsRead(harness.api)).toEqual([]);
  });
});
