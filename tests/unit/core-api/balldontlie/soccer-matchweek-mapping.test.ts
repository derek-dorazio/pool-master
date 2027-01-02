import { ProviderEventIdKind, ProviderCode, StartPrecision } from '@poolmaster/shared/domain';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import {
  toMatchweekFieldParticipants,
  toMatchweekGameScoreUpdates,
  toMatchweekGamesEvent,
  toMatchweekScheduledGames,
  toMatchweekSeasonEvents,
  toMatchweekTeamParticipant,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/soccer-matchweek-mapping';
import { soccerMatchSchema, soccerMatchweekEndpoint, soccerTeamListSchema, type SoccerMatch } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/soccer-contract';
import { readBalldontlieFixture, readRecordedResponse, vendorListOf } from '../../../support/balldontlie-vendor-spec';
import { reg } from '../../../support/provider-places';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';

/** The Premier League's games endpoint, which the fixtures were written for. */
const endpoint = soccerMatchweekEndpoint(BALLDONTLIE_PATHS.epl);

const matches2026 = vendorListOf(soccerMatchSchema).parse(readBalldontlieFixture('epl', 'matches-2026.json')).data;
const teams2026 = soccerTeamListSchema.parse(readBalldontlieFixture('epl', 'teams-2026.json')).data;
const matchweek11 = matches2026.filter((match) => match.round_number === 11);
const matchweek12 = matches2026.filter((match) => match.round_number === 12);
const [cityFulham, arsenalChelsea, liverpoolEverton, brentfordLeeds] = matchweek11;
/** A matchweek's matches as the event its slot's code reads them into, under the id it was asked by. */
function matchweekEvent(matches: readonly SoccerMatch[]) {
  return toMatchweekGamesEvent(endpoint, Sport.SOCCER, 'epl-2026-matchweek-11', matches);
}

function withState(match: SoccerMatch, status_state: CompetitionStatusState): SoccerMatch {
  return { ...match, status_state };
}

describe('a Premier League season as one provider event', () => {
  it('is one event under the provider\'s own season id, with an unnamed play per round number its matches carry (a week event\'s name is read from its slot, #2314), earliest first, and a match with no round number as a play with no place, its teams and its id', () => {
    const events = toMatchweekSeasonEvents(endpoint, Sport.SOCCER, 2026, matches2026);

    expect(events.map((event) => [event.externalId, event.providerSlots.map((play) => play.place)])).toEqual([['2026', [reg(11), null, reg(12)]]]);
    expect(events[0].providerSlots.every((play) => !('name' in play))).toBe(true);
    expect(events[0].providerSlots.find((play) => play.place === null)).toEqual({
      place: null,
      startsAt: new Date('2026-11-25T19:45:00.000Z'),
      startsAtPrecision: StartPrecision.DATE_TIME,
      endsAt: new Date('2026-11-25T19:45:00.000Z'),
      endsAtPrecision: StartPrecision.DATE_TIME,
      teams: ['6', '11'],
      gameIds: ['900199'],
    });
  });

  it('keeps a match with no round number, a playoff match of a league whose feed numbers only its matchweeks, as a play with no place for the sync to raise, never placing it in a matchweek', () => {
    const events = toMatchweekSeasonEvents(endpoint, Sport.SOCCER, 2026, matches2026.map((match) => ({ ...match, round_number: null })));

    expect(events.map((event) => event.providerSlots.every((play) => play.place === null))).toEqual([true]);
    expect(events[0].providerSlots).toHaveLength(matches2026.filter((match) => match.home_team_id && match.away_team_id).length);
  });

  it('is no event while no match has a round number or both its teams', () => {
    expect(toMatchweekSeasonEvents(endpoint, Sport.SOCCER, 2026, matches2026.map((match) => ({ ...match, round_number: null, away_team_id: null })))).toEqual([]);
  });
});

describe('a Premier League matchweek as an event', () => {
  it('spans its first to its last kick-off', () => {
    expect(matchweekEvent(matchweek11)).toEqual({
      externalId: 'epl-2026-matchweek-11',
      idKind: ProviderEventIdKind.SEASON_SLATE,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.SOCCER,
      startDate: new Date('2026-11-21T12:30:00.000Z'),
      end: { at: new Date('2026-11-23T20:00:00.000Z'), precision: StartPrecision.DATE_TIME },
      teams: ['12', '9', '1', '6', '11', '8', '4', '10', '2', '17'],
      providerSlots: [
        { place: reg(11), startsAt: new Date('2026-11-21T12:30:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-11-23T20:00:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME },
      ],
    });
  });

  it('refuses a match with no kick-off date', () => {
    const undated: SoccerMatch = { ...brentfordLeeds, date: undefined };
    expect(() => matchweekEvent([undated])).toThrow(BalldontlieContractError);
    expect(() => matchweekEvent([undated])).toThrow('match 900114 has no date');
  });
});

describe('a Premier League match listed before its teams are known (#3252)', () => {
  const listedEarly: SoccerMatch = { ...cityFulham, home_team_id: undefined, away_team_id: undefined, status_state: CompetitionStatusState.SCHEDULED };

  it('passes on the match with its place and no teams, adding no team to the field, and refuses one naming one team only', () => {
    expect(toMatchweekScheduledGames(endpoint, [listedEarly])).toEqual([expect.objectContaining({ games: [{ providerGameId: String(cityFulham.id), gameNumber: 1 }], slotPlace: reg(11), teams: null })]);
    expect(toMatchweekFieldParticipants(endpoint, Sport.SOCCER, [listedEarly], teams2026, BALLDONTLIE_PATHS.epl.teams)).toEqual([]);
    expect(() => toMatchweekScheduledGames(endpoint, [{ ...listedEarly, home_team_id: cityFulham.home_team_id }])).toThrow(`has no away_team_id`);
  });
});

describe('Premier League teams', () => {
  it('lists a team under its raw feed id and name, carrying the league\'s keyword and no status, since the feed states none', () => {
    const [arsenal] = teams2026;
    expect(toMatchweekTeamParticipant(Sport.SOCCER, arsenal, BALLDONTLIE_PATHS.epl.teams)).toEqual({
      externalId: '1',
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.SOCCER,
      name: 'Arsenal',
      abbreviation: 'ARS',
    });
    expect(toMatchweekTeamParticipant(Sport.SOCCER, { id: 99, name: 'Newcomers FC', abbreviation: null }, BALLDONTLIE_PATHS.epl.teams).abbreviation).toBeUndefined();
  });

  it('refuses a team with no id or no name', () => {
    expect(() => toMatchweekTeamParticipant(Sport.SOCCER, { name: 'Arsenal' }, BALLDONTLIE_PATHS.epl.teams)).toThrow('a team has no id');
    expect(() => toMatchweekTeamParticipant(Sport.SOCCER, { id: 1 }, BALLDONTLIE_PATHS.epl.teams)).toThrow('team 1 has no name');
  });

  it('gives a matchweek\'s teams once each, in the order they first play, named from the season\'s teams', () => {
    expect(toMatchweekFieldParticipants(endpoint, Sport.SOCCER, [cityFulham, arsenalChelsea, cityFulham], teams2026, BALLDONTLIE_PATHS.epl.teams).map((team) => [team.externalId, team.name])).toEqual([
      ['12', 'Manchester City'],
      ['9', 'Fulham'],
      ['1', 'Arsenal'],
      ['6', 'Chelsea'],
    ]);
  });

  it('refuses a match whose team the season\'s teams do not list, or that names no team', () => {
    expect(() => toMatchweekFieldParticipants(endpoint, Sport.SOCCER, [{ ...cityFulham, away_team_id: 404 }], teams2026, BALLDONTLIE_PATHS.epl.teams)).toThrow('the season\'s teams do not list team 404 of match 900111');
    expect(() => toMatchweekFieldParticipants(endpoint, Sport.SOCCER, [{ ...cityFulham, home_team_id: null }], teams2026, BALLDONTLIE_PATHS.epl.teams)).toThrow('match 900111 has no home_team_id');
  });
});

describe('Premier League match scores', () => {
  it('gives every match\'s teams, state and score, a draw as level scores, leaving out an unknown state', () => {
    expect(toMatchweekGameScoreUpdates(endpoint, [...matchweek11, ...matchweek12])).toEqual([
      { providerGameId: '900111', homeTeamExternalId: '12', awayTeamExternalId: '9', state: ProviderGameState.FINAL, homeScore: 2, awayScore: 1 },
      { providerGameId: '900112', homeTeamExternalId: '1', awayTeamExternalId: '6', state: ProviderGameState.FINAL, homeScore: 1, awayScore: 1 },
      { providerGameId: '900113', homeTeamExternalId: '11', awayTeamExternalId: '8', state: ProviderGameState.IN_PROGRESS, homeScore: 1, awayScore: 0 },
      { providerGameId: '900114', homeTeamExternalId: '4', awayTeamExternalId: '10', state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null },
      { providerGameId: '900115', homeTeamExternalId: '2', awayTeamExternalId: '17', state: ProviderGameState.POSTPONED, homeScore: null, awayScore: null },
      { providerGameId: '900121', homeTeamExternalId: '1', awayTeamExternalId: '12', state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null },
    ]);
  });

  it('reads no score before kick-off, whatever the vendor sends', () => {
    const early: SoccerMatch = { ...withState(liverpoolEverton, CompetitionStatusState.SCHEDULED) };
    expect(toMatchweekGameScoreUpdates(endpoint, [early])[0]).toMatchObject({ state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null });
  });

  it('passes on a final with no score as one, for the writer to skip', () => {
    expect(toMatchweekGameScoreUpdates(endpoint, [{ ...cityFulham, home_score: null }])[0]).toMatchObject({ state: ProviderGameState.FINAL, homeScore: null, awayScore: 1 });
  });

  it('refuses a match with no id, and leaves out one whose two teams are not both stated yet (#2620)', () => {
    expect(() => toMatchweekGameScoreUpdates(endpoint, [{ ...cityFulham, id: undefined }])).toThrow('a match has no id');
    expect(toMatchweekGameScoreUpdates(endpoint, [{ ...cityFulham, away_team_id: null }])).toEqual([]);
  });
});

describe('Premier League teams as the live feed sends them (recorded, #2797)', () => {
  it('reads the recorded 2025 season\'s twenty teams as participants under their feed ids and names', () => {
    const teams = soccerTeamListSchema.parse(readRecordedResponse('epl', 'recorded-teams-2025.json')).data;
    const participants = teams.map((team) => toMatchweekTeamParticipant(Sport.SOCCER, team, BALLDONTLIE_PATHS.epl.teams));
    expect(participants).toHaveLength(20);
    expect(participants[0]).toMatchObject({ externalId: '2', name: 'Arsenal', abbreviation: 'ARS' });
  });
});

describe('MLS through the same mapping (#3857)', () => {
  const mlsMatches = soccerMatchweekEndpoint(BALLDONTLIE_PATHS.mls);

  it('names the league\'s own matches path, never another league\'s, when it refuses a match it cannot use', () => {
    expect(() => toMatchweekGameScoreUpdates(mlsMatches, [{ ...cityFulham, id: undefined }])).toThrow(BALLDONTLIE_PATHS.mls.games);
    expect(() => toMatchweekScheduledGames(mlsMatches, [{ ...cityFulham, date: undefined }])).toThrow(BALLDONTLIE_PATHS.mls.games);
  });

  it('places a match by its round number at the regular-season place of that number, as for every league read by matchweek', () => {
    expect(toMatchweekScheduledGames(mlsMatches, [{ ...cityFulham, round_number: 34 }])).toEqual([expect.objectContaining({ slotPlace: reg(34) })]);
  });

  it('reads the recorded 2025 season\'s thirty clubs as participants under their feed ids and names', () => {
    const teams = soccerTeamListSchema.parse(readRecordedResponse('mls', 'recorded-teams-2025.json')).data;
    const participants = teams.map((team) => toMatchweekTeamParticipant(Sport.SOCCER, team, BALLDONTLIE_PATHS.mls.teams));
    expect(participants).toHaveLength(30);
    expect(participants[0]).toMatchObject({ externalId: '497077', name: 'San Diego FC', abbreviation: 'SD' });
  });
});
