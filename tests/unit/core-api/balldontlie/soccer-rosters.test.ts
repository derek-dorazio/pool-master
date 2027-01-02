import { Credential } from '../../../../packages/core-api/src/core/config';
import { Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderLeagueRefusedError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { soccerTeamListSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/soccer-contract';
import { createFakeBalldontlie, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readRecordedResponse } from '../../../support/balldontlie-vendor-spec';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * The adapter's roster read for the soccer leagues (#3878): a league read by matchweek (MLS, the
 * Premier League) answers one team at a time, and the World Cup lists an edition's squads, each
 * player through the same roster mapping as every other league's, so a soccer league's Clutch Card
 * has players to pick. Against a fake BALLDONTLIE that checks every request and reply against the
 * league's vendored document. MLS's and the Premier League's teams and rosters are real recordings;
 * the World Cup's rosters answer 401 on our plan, so its squad entries here are written to its
 * document's `FIFARoster`, not recorded.
 */

const API_KEY = 'test-api-key';

function setup(league: string, routes: Record<string, FakeRoute>): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league, apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  const adapter = new BalldontlieAdapter({ tuning: TEST_PROVIDER_CALL_TUNING, apiKey: new Credential(API_KEY), now: () => new Date(Date.UTC(2026, 11, 24)), sleep: () => Promise.resolve() });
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

const requestLine = (api: FakeBalldontlie) => api.requests.map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);

describe('BalldontlieAdapter (soccer rosters)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it.each([
    {
      league: 'mls', document: 'mls', teams: '/mls/v1/teams', rosters: '/mls/v1/rosters', recordedTeam: '497077', players: 30,
      first: { externalId: '193855', name: 'Aiden Harangi', teamExternalId: '497077', teamName: 'San Diego FC', positionCode: 'D' },
      left: null,
    },
    {
      league: 'epl', document: 'epl', teams: '/epl/v2/teams', rosters: '/epl/v2/rosters', recordedTeam: '2', players: 38,
      first: { externalId: '35', name: 'Ben White', teamExternalId: '2', teamName: 'Arsenal', positionCode: 'D' },
      left: 'Ethan Nwaneri',
    },
  ])('reads the $league roster team by team for the Season asked, each active player with their club and position code, and leaves out one the club no longer lists as active', async ({ league, document, teams, rosters, recordedTeam, players, first, left }) => {
    const recordedTeams = soccerTeamListSchema.parse(readRecordedResponse(document, 'recorded-teams-2025.json'));
    const harness = setup(document, {
      [teams]: () => ({ body: recordedTeams }),
      [rosters]: (request) => ({ body: request.query.get('team_id') === recordedTeam ? readRecordedResponse(document, 'recorded-rosters-2025.json') : { data: [] } }),
    });
    restore = harness.restore;

    const { rows: roster } = await harness.adapter.getRoster(Sport.SOCCER, { providerLeague: balldontlieLeague(league, { sport: Sport.SOCCER }), providerSeasonId: '2025' });

    expect(roster).toHaveLength(players);
    expect(roster[0]).toEqual(first);
    expect(new Set(roster.map((player) => player.positionCode))).toEqual(new Set(['D', 'M', 'F', 'G']));
    expect(roster.some((player) => player.name === left)).toBe(false);
    expect(requestLine(harness.api)).toEqual([
      `${teams}?season=2025`,
      ...recordedTeams.data.map((team) => `${rosters}?team_id=${String(team.id ?? '')}&season=2025`),
    ]);
  });

  it('reads a World Cup edition\'s squads as its roster, each player with the nation they play for and their position code', async () => {
    const harness = setup('fifa', {
      '/fifa/worldcup/v1/teams': () => ({ body: { data: [{ id: 7, name: 'Argentina', abbreviation: 'ARG' }, { id: 9, name: 'France', abbreviation: 'FRA' }] } }),
      '/fifa/worldcup/v1/rosters': () => ({
        body: {
          data: [
            { team_id: 7, position: 'F', player: { id: 101, name: 'Lionel Messi' }, appearances: 7, assists: 3, goals: 7, minutes_played: 690, red_cards: 0, starts: 7, yellow_cards: 1 },
            { team_id: 9, position: 'G', player: { id: 202, name: 'Hugo Lloris' }, appearances: 7, assists: 0, goals: 0, minutes_played: 690, red_cards: 0, starts: 7, yellow_cards: 0 },
          ],
          meta: { per_page: 100 },
        },
      }),
    });
    restore = harness.restore;

    const { rows: roster } = await harness.adapter.getRoster(Sport.SOCCER, { providerLeague: balldontlieLeague('worldcup'), providerSeasonId: '2022' });

    expect(roster).toEqual([
      { externalId: '101', name: 'Lionel Messi', teamExternalId: '7', teamName: 'Argentina', positionCode: 'F' },
      { externalId: '202', name: 'Hugo Lloris', teamExternalId: '9', teamName: 'France', positionCode: 'G' },
    ]);
    expect(requestLine(harness.api)).toEqual(['/fifa/worldcup/v1/teams?seasons[]=2022', '/fifa/worldcup/v1/rosters?seasons[]=2022&per_page=100']);
  });

  it('reads the current World Cup squads when no edition is asked, and keeps a player whose entry names no nation or position with neither', async () => {
    const harness = setup('fifa', {
      '/fifa/worldcup/v1/teams': () => ({ body: { data: [{ id: 7, name: 'Argentina', abbreviation: 'ARG' }] } }),
      '/fifa/worldcup/v1/rosters': () => ({
        body: {
          data: [{ position: null, player: { id: 303, name: 'Ángel Di María' }, appearances: 0, assists: 0, goals: 0, minutes_played: 0, red_cards: 0, starts: 0, yellow_cards: 0 }],
          meta: { per_page: 100 },
        },
      }),
    });
    restore = harness.restore;

    const { rows: roster } = await harness.adapter.getRoster(Sport.SOCCER, { providerLeague: balldontlieLeague('worldcup') });

    expect(roster).toEqual([{ externalId: '303', name: 'Ángel Di María', teamExternalId: null, teamName: null, positionCode: null }]);
    expect(requestLine(harness.api)).toEqual(['/fifa/worldcup/v1/teams?', '/fifa/worldcup/v1/rosters?per_page=100']);
  });

  it('reads the current MLS rosters when no Season is asked, reads no roster for a team the list gives no id, and keeps a player whose entry names no club, no position or one name only', async () => {
    const harness = setup('mls', {
      '/mls/v1/teams': () => ({ body: { data: [{ id: 497077, name: 'San Diego FC', abbreviation: 'SD' }, { name: 'Unnumbered FC', abbreviation: 'UFC' }] } }),
      '/mls/v1/rosters': () => ({ body: { data: [{ player: { id: 193855, first_name: 'Aiden', last_name: 'Harangi' }, position_abbreviation: null, is_active: true }, { player: { id: 193856, first_name: null, last_name: 'Solo' }, is_active: true }, { player: { id: 193857, first_name: 'Mono', last_name: null }, is_active: true }] } }),
    });
    restore = harness.restore;

    const { rows: roster } = await harness.adapter.getRoster(Sport.SOCCER, { providerLeague: balldontlieLeague('mls', { sport: Sport.SOCCER }) });

    expect(roster).toEqual([
      { externalId: '193855', name: 'Aiden Harangi', teamExternalId: null, teamName: null, positionCode: null },
      { externalId: '193856', name: 'Solo', teamExternalId: null, teamName: null, positionCode: null },
      { externalId: '193857', name: 'Mono', teamExternalId: null, teamName: null, positionCode: null },
    ]);
    expect(requestLine(harness.api)).toEqual(['/mls/v1/teams?', '/mls/v1/rosters?team_id=497077']);
  });

  it('says the plan refuses MLS when its rosters read is refused', async () => {
    const harness = setup('mls', {
      '/mls/v1/teams': () => ({ body: readRecordedResponse('mls', 'recorded-teams-2025.json') }),
      '/mls/v1/rosters': () => ({ status: 401, body: { error: 'Unauthorized' } }),
    });
    restore = harness.restore;

    await expect(harness.adapter.getRoster(Sport.SOCCER, { providerLeague: balldontlieLeague('mls', { sport: Sport.SOCCER }), providerSeasonId: '2025' })).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
  });
});
