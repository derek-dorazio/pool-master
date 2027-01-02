import { Credential } from '../../../../packages/core-api/src/core/config';
import { z } from 'zod';
import { SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject, EventGrouping, GameSideStatus, ProviderCode, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { feedScope } from '../../../support/balldontlie-feed-scope';
import { ProviderLeagueUnknownError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { UnsupportedPgaFormatError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/pga-mapping';
import {
  BalldontlieSpecViolation,
  createFakeBalldontlie,
  pagedRoute,
  type FakeBalldontlie,
  type FakeRoute,
} from '../../../support/balldontlie-fake-api';
import { BalldontliePageSchema, readBalldontlieFixture, vendorListOf } from '../../../support/balldontlie-vendor-spec';
import { golfRoundsOf } from '../../../support/live-score-rounds';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { mappedSeasonTypes } from '../../../support/provider-places';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';
import { expectDefined } from '../../../support/expect-defined';
import { pgaTournamentResultSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/pga-contract';

/**
 * The adapter against a fake BALLDONTLIE that checks every request it sends, and every reply
 * it is given, against the vendor's published PGA document (see balldontlie-fake-api.ts). The
 * replies are the fixtures in tests/fixtures/balldontlie/pga.
 */

const API_KEY = 'test-api-key';

/** A fixture's rows, typed by the fields the fake's routes filter on and keeping every other field. */
const rowsOf = <Shape extends z.ZodRawShape>(file: string, shape: Shape) =>
  z.object({ data: z.array(z.looseObject({ id: z.number(), ...shape })) }).parse(readBalldontlieFixture('pga', file)).data;

const tournaments = rowsOf('tournaments-2026.json', { season: z.number() });
const competitors = rowsOf('tournament-competitors-41.json', { tournament_id: z.number(), type: z.string(), player: z.looseObject({ id: z.number() }) });
const players = rowsOf('players.json', { active: z.boolean() });
const liveResults = rowsOf('tournament-results-41-live.json', { tournament: z.looseObject({ id: z.number() }) });
const finalResults = rowsOf('tournament-results-40-final.json', { tournament: z.looseObject({ id: z.number() }) });
const teeGroups = rowsOf('tee-times-41.json', { tournament_id: z.number(), round_number: z.number() });

const byTournamentIds: FakeRoute = pagedRoute(tournaments, (row, query) => {
  const ids = query.getAll('tournament_ids[]').map(Number);
  const season = query.get('season');
  return (ids.length === 0 || ids.includes(row.id)) && (season === null || Number(season) === row.season);
});

const defaultRoutes: Record<string, FakeRoute> = {
  '/pga/v2/tournaments': byTournamentIds,
  '/pga/v2/tournament_competitors': pagedRoute(competitors, (row, query) =>
    row.tournament_id === Number(query.get('tournament_id'))
    && (!query.has('competitor_types[]') || query.getAll('competitor_types[]').includes(row.type))),
  '/pga/v1/players': pagedRoute(players, (row, query) => {
    const ids = query.getAll('player_ids[]').map(Number);
    return (ids.length === 0 || ids.includes(row.id)) && (query.get('active') !== 'true' || row.active);
  }),
  '/pga/v2/tournament_results': pagedRoute([...liveResults, ...finalResults], (row, query) =>
    row.tournament.id === Number(query.get('tournament_id'))),
  '/pga/v2/tee_times': pagedRoute(teeGroups, (row, query) =>
    row.tournament_id === Number(query.get('tournament_id')) && (!query.has('round_number') || row.round_number === Number(query.get('round_number')))),
};

function setup(routes: Record<string, FakeRoute> = defaultRoutes): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league: 'pga', apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  let now = 0;
  const adapter = new BalldontlieAdapter({
    tuning: TEST_PROVIDER_CALL_TUNING,
    apiKey: new Credential(API_KEY),
    now: () => new Date(now),
    sleep: (ms) => { now += ms; return Promise.resolve(); },
  });
  return {
    adapter,
    api,
    restore: () => {
      global.fetch = originalFetch;
      // Every request the adapter sent, and every reply it read, fitted the vendor document.
      expect(api.violations).toEqual([]);
    },
  };
}

const requestLine = (api: FakeBalldontlie) => api.requests.map((request) => `${request.path}?${request.query.toString()}`);

/** A tournament's feed scope: read by the vendor's own id for it, under its league (10h.3b). */
const PGA = feedScope('pga', '2026', [], EventGrouping.EVENT_PER_SLOT);

describe('BalldontlieAdapter (PGA TOUR)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it('identifies itself as the BALLDONTLIE Provider and has a reader for each league code the vendor serves, and none for another', () => {
    const harness = setup();
    restore = harness.restore;
    expect(harness.adapter.providerCode).toBe(ProviderCode.BALLDONTLIE);
    expect(harness.adapter.providerCode).toBe(ProviderCode.BALLDONTLIE);
    expect(['pga', 'nfl', 'nba', 'epl', 'nhl', 'mlb'].every((code) => harness.adapter.hasReaderFor(code))).toBe(true);
    expect(harness.adapter.hasReaderFor('lpga')).toBe(false);
  });

  describe('getUpcomingEvents', () => {
    it('reads the season the Season names and lists its tournaments, leaving out one of unknown state', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = (await harness.adapter.getUpcomingEvents(Sport.GOLF, undefined, { providerLeague: balldontlieLeague('pga'), seasonTypes: mappedSeasonTypes('pga'), providerSeasonId: '2026' })).rows;

      expect(events.map((event) => [event.externalId, event.name])).toEqual([
        ['40', 'Wyndham Championship'],
        ['41', 'BMW Championship'],
        ['42', 'TOUR Championship'],
        ['44', expect.any(String)],
      ]);
      expect(requestLine(harness.api)).toEqual(['/pga/v2/tournaments?season=2026&include_format=true&per_page=100']);
    });

    it('refuses a schedule read that names no Season, rather than reading every season or working one out from a date range', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getUpcomingEvents(Sport.GOLF, { from: new Date('2026-08-01T00:00:00Z'), to: new Date('2026-08-31T23:59:59Z') }, { providerLeague: balldontlieLeague('pga'), seasonTypes: mappedSeasonTypes('pga') })).rejects.toThrow('by Season');
      expect(requestLine(harness.api)).toEqual([]);
    });

    it('throws an unknown-league error, and calls nothing, for a sport it does not cover', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getUpcomingEvents(Sport.TENNIS, undefined, { providerLeague: balldontlieLeague('pga'), seasonTypes: mappedSeasonTypes('pga') })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
      expect(harness.api.requests).toEqual([]);
    });
  });

  describe('getTimedStarts (#2781)', () => {
    const asked = { providerLeague: balldontlieLeague('pga'), providerSeasonId: '2026' };

    it('answers a tournament\'s earliest round-one tee time as its start, read from its round one\'s tee groups alone', async () => {
      const harness = setup();
      restore = harness.restore;

      expect(await harness.adapter.getTimedStarts(Sport.GOLF, ['41'], asked)).toEqual([{ code: '41', startsAt: new Date('2026-08-13T15:40:00.000Z') }]);
      expect(requestLine(harness.api)).toEqual(['/pga/v2/tee_times?tournament_id=41&round_number=1&per_page=100']);
    });

    it('answers nothing for a tournament with no tee times yet, and reads nothing for a code that is not the vendor\'s', async () => {
      const harness = setup();
      restore = harness.restore;

      expect(await harness.adapter.getTimedStarts(Sport.GOLF, ['40', 'golf-masters-2026'], asked)).toEqual([]);
      expect(requestLine(harness.api)).toEqual(['/pga/v2/tee_times?tournament_id=40&round_number=1&per_page=100']);
    });
  });

  describe('getEventDetails', () => {
    it('loads the tournament, its PLAYER field and each golfer\'s world ranking', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('41', PGA);

      expect(detail).toMatchObject({ externalId: '41', name: 'BMW Championship', rounds: 4 });
      expect(detail?.participants).toHaveLength(4);
      expect(detail?.participants.map((participant) => [participant.externalId, participant.name, participant.ranking])).toEqual([
        ['10', 'Michael Brennan', 35],
        ['75', 'Russell Henley', 9],
        ['185', 'Scottie Scheffler', 1],
        ['3', 'Rory McIlroy', 2],
      ]);
      expect(requestLine(harness.api)).toEqual([
        '/pga/v2/tournaments?tournament_ids%5B%5D=41&include_format=true',
        '/pga/v2/tournament_competitors?tournament_id=41&competitor_types%5B%5D=PLAYER&per_page=100',
        '/pga/v1/players?player_ids%5B%5D=10&player_ids%5B%5D=75&player_ids%5B%5D=185&player_ids%5B%5D=3&per_page=100',
      ]);
    });

    it('still loads the whole field when a golfer comes back with no world ranking field at all', async () => {
      const unranked = players.map((player) => (player.id === 75 ? Object.fromEntries(Object.entries(player).filter(([name]) => name !== 'owgr')) : player));
      const harness = setup({ ...defaultRoutes, '/pga/v1/players': pagedRoute(unranked as typeof players) });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('41', PGA);

      expect(detail?.participants.map((participant) => [participant.externalId, participant.ranking])).toEqual([
        ['10', 35], ['75', undefined], ['185', 1], ['3', 2],
      ]);
    });

    it('reads rankings a hundred ids at a time for a large field', async () => {
      const bigField = Array.from({ length: 150 }, (_, index) => ({
        ...competitors[0],
        id: 10_000 + index,
        player: { ...competitors[0].player, id: 2_000 + index },
      }));
      const harness = setup({ ...defaultRoutes, '/pga/v2/tournament_competitors': pagedRoute(bigField) });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('41', PGA);

      expect(detail?.participants).toHaveLength(150);
      const rankingReads = harness.api.requests.filter((request) => request.path === '/pga/v1/players');
      expect(rankingReads.map((request) => request.query.getAll('player_ids[]').length)).toEqual([100, 50]);
      expect(harness.api.requests.filter((request) => request.path === '/pga/v2/tournament_competitors')).toHaveLength(2);
    });

    it('loads the field without the golfer whose competitor row names no player, as a failed row beside it (#4494)', async () => {
      const harness = setup({ ...defaultRoutes, '/pga/v2/tournament_competitors': pagedRoute(competitors.map((row, index) => (index === 0 ? { ...row, player: null } : row))) });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('41', PGA);

      expect(detail?.participants.map((participant) => participant.externalId)).toEqual(['75', '185', '3']);
      expect(detail?.failedRows).toEqual([{
        entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE,
        providerCode: ProviderCode.BALLDONTLIE, error: expect.stringContaining('is a PLAYER with no player') as unknown,
      }]);
    });

    it('loads the field without the golfer whose world ranking row does not read, as a failed row naming them, and refuses the field when such a row names no player (#4494)', async () => {
      const nameless = players.map((player) => (player.id === 75 ? { ...player, display_name: '' } : player));
      const harness = setup({ ...defaultRoutes, '/pga/v1/players': pagedRoute(nameless) });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('41', PGA);

      expect(detail?.participants.map((participant) => participant.externalId)).toEqual(['10', '185', '3']);
      expect(detail?.failedRows).toMatchObject([{ entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT, disposition: SyncWriteDisposition.FAILED, externalId: '75' }]);

      harness.restore();
      const noId = setup({ ...defaultRoutes, '/pga/v1/players': pagedRoute(nameless.map(({ id, ...player }) => (id === 75 ? player : { id, ...player })) as typeof players) });
      restore = noId.restore;
      await expect(noId.adapter.getEventDetails('41', PGA)).rejects.toThrow('a player has no id');
    });

    it('answers null for an id the vendor does not have', async () => {
      const harness = setup();
      restore = harness.restore;

      expect(await harness.adapter.getEventDetails('999', PGA)).toBeNull();
    });

    it('answers null without calling the vendor for an id that cannot be a tournament id', async () => {
      const harness = setup();
      restore = harness.restore;

      expect(await harness.adapter.getEventDetails('golf-masters-2026', PGA)).toBeNull();
      expect(await harness.adapter.getEventDetails('0', PGA)).toBeNull();
      expect(harness.api.requests).toEqual([]);
    });
  });

  describe('getLeagueParticipants', () => {
    it('lists every active PGA TOUR golfer', async () => {
      const harness = setup();
      restore = harness.restore;

      const golfers = (await harness.adapter.getLeagueParticipants(Sport.GOLF, { providerLeague: balldontlieLeague('pga'), providerSeasonId: '2025' })).rows;

      expect(golfers.map((golfer) => golfer.externalId).sort()).toEqual(['10', '185', '3', '75']);
      expect(requestLine(harness.api)).toEqual(['/pga/v1/players?active=true&per_page=100']);
    });
  });

  describe('getLiveScores', () => {
    it('returns every started round of a live stroke-play tournament in the GOLF category', async () => {
      const harness = setup();
      restore = harness.restore;

      const scores = await harness.adapter.getLiveScores('41', PGA);

      expect(scores).toMatchObject({ category: 'GOLF', externalEventId: '41' });
      expect(golfRoundsOf(scores)).toContainEqual({ participantExternalId: '185', round: 3, strokes: 67, scoreToPar: -3, place: { position: 1, tied: false }, status: null, thru: 12 });
      expect(golfRoundsOf(scores)).toContainEqual({ participantExternalId: '10', round: 2, strokes: 73, scoreToPar: 3, status: GameSideStatus.FINISHED, missedCut: true });
      expect(requestLine(harness.api)).toEqual([
        '/pga/v2/tournaments?tournament_ids%5B%5D=41&include_format=true',
        '/pga/v2/tournament_results?tournament_id=41&per_page=100',
      ]);
    });

    it('fails, rather than answering nothing, for a tournament the vendor does not have', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getLiveScores('999', PGA)).rejects.toThrow('BALLDONTLIE has no PGA TOUR tournament 999.');
      await expect(harness.adapter.getLiveScores('not-a-number', PGA)).rejects.toThrow('BALLDONTLIE reads no enabled league with an event not-a-number.');
    });

    it('refuses a team-format tournament without reading its results', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getLiveScores('44', PGA)).rejects.toBeInstanceOf(UnsupportedPgaFormatError);
      expect(harness.api.requests.map((request) => request.path)).toEqual(['/pga/v2/tournaments']);
    });

    it('sets aside each golfer whose result cannot be read as a failed row naming them, and reads the others\' rounds (#4494)', async () => {
      const harness = setup({
        ...defaultRoutes,
        // Each fits the vendor document (thru and position are free strings) but is not a value the adapter knows.
        '/pga/v2/tournament_results': pagedRoute(liveResults.map((result, index) => (index === 0 ? { ...result, thru: 'TEE 10:40' } : result))),
      });
      restore = harness.restore;

      const scores = await harness.adapter.getLiveScores('41', PGA);

      const [unread] = vendorListOf(pgaTournamentResultSchema).parse(readBalldontlieFixture('pga', 'tournament-results-41-live.json')).data;
      const golferId = String(expectDefined(unread.competitor.player).id);
      expect(scores).toMatchObject({ notStartedExternalIds: [], failedRows: [{
        entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE,
        providerCode: ProviderCode.BALLDONTLIE, externalId: golferId, name: unread.competitor.player?.display_name, error: expect.stringContaining('TEE 10:40') as unknown,
      }] });
      const read = new Set(golfRoundsOf(scores).map((round) => round.participantExternalId));
      expect([read.size, read.has(golferId)]).toEqual([3, false]);
    });
  });

  describe('payload capture', () => {
    it('keeps the raw responses of reads made inside a capture session for the sync run, and none outside', async () => {
      const harness = setup();
      restore = harness.restore;

      const session = harness.adapter.beginProviderPayloadCapture();
      await harness.adapter.getLiveScores('41', PGA);
      expect(session.consumeProviderPayloads()).toEqual([]);

      await session.run(() => harness.adapter.getLiveScores('41', PGA));

      expect(session.consumeProviderPayloads().map((capture) => [capture.operation, capture.path])).toEqual([
        ['balldontlie.request', '/pga/v2/tournaments?tournament_ids%5B%5D=41&include_format=true'],
        ['balldontlie.request', '/pga/v2/tournament_results?tournament_id=41&per_page=100'],
      ]);
    });
  });
});

describe('the spec-checking fake BALLDONTLIE', () => {
  const call = async (url: string, init?: RequestInit) => {
    const api = createFakeBalldontlie({ league: 'pga', apiKey: API_KEY, routes: defaultRoutes });
    return api.fetch(`https://api.balldontlie.io${url}`, { headers: { Authorization: API_KEY }, ...init });
  };

  it('rejects a path the vendor document does not declare', async () => {
    await expect(call('/pga/v3/tournaments')).rejects.toThrow(BalldontlieSpecViolation);
  });

  it('rejects an undeclared query parameter, a repeated scalar one and a value outside its schema', async () => {
    await expect(call('/pga/v2/tournaments?tour=pga')).rejects.toThrow('does not declare');
    await expect(call('/pga/v2/tournaments?season=2025&season=2026')).rejects.toThrow('sent "season" 2 times');
    await expect(call('/pga/v2/tournaments?per_page=500')).rejects.toThrow('per_page=500');
    await expect(call('/pga/v2/tournaments?include_format=yes')).rejects.toThrow('include_format=yes');
  });

  it('rejects a request missing a required parameter, and a write', async () => {
    await expect(call('/pga/v2/tournament_results')).rejects.toThrow('left out required query parameter "tournament_id"');
    await expect(call('/pga/v2/tournaments', { method: 'POST' })).rejects.toThrow('the adapter only reads');
  });

  it('rejects a served reply that does not fit the document', async () => {
    const api = createFakeBalldontlie({
      league: 'pga',
      apiKey: API_KEY,
      routes: { '/pga/v2/tournaments': () => ({ body: { data: [{ id: 'forty' }] } }) },
    });
    await expect(api.fetch('https://api.balldontlie.io/pga/v2/tournaments', { headers: { Authorization: API_KEY } }))
      .rejects.toThrow('does not fit the vendor document');
  });

  it('drops format_type from tournaments unless include_format=true is sent, as the vendor documents', async () => {
    const formatTypes = async (url: string) => {
      const page = BalldontliePageSchema.parse(await (await call(url)).json());
      return page.data.map((row) => row['format_type']);
    };

    expect((await formatTypes('/pga/v2/tournaments?per_page=2')).every((value) => value === undefined)).toBe(true);
    expect((await formatTypes('/pga/v2/tournaments?per_page=2&include_format=false')).every((value) => value === undefined)).toBe(true);
    expect(await formatTypes('/pga/v2/tournaments?per_page=2&include_format=true')).toEqual(['STROKE_PLAY', 'STROKE_PLAY']);
  });

  it('answers 404 for a declared path no route serves, and passes a raw body through', async () => {
    expect((await call('/pga/v1/courses')).status).toBe(404);
    const api = createFakeBalldontlie({
      league: 'pga',
      apiKey: API_KEY,
      routes: { '/pga/v1/courses': () => ({ status: 503, rawBody: 'down' }) },
    });
    const response = await api.fetch(new URL('https://api.balldontlie.io/pga/v1/courses'), { headers: { Authorization: API_KEY } });
    expect([response.status, await response.text()]).toEqual([503, 'down']);
  });
});
