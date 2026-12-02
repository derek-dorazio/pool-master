import { ProviderEventIdKind } from '@poolmaster/shared/domain';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import {
  toEplFieldParticipants,
  toEplGameScoreUpdates,
  toEplGamesEvent,
  toEplSeasonEvents,
  toEplTeamParticipant,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/epl-mapping';
import { soccerMatchListSchema, soccerTeamListSchema, type SoccerMatch } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/soccer-contract';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';

const matches2026 = soccerMatchListSchema.parse(readBalldontlieFixture('epl', 'matches-2026.json')).data;
const teams2026 = soccerTeamListSchema.parse(readBalldontlieFixture('epl', 'teams-2026.json')).data;
const matchweek11 = matches2026.filter((match) => match.round_number === 11);
const matchweek12 = matches2026.filter((match) => match.round_number === 12);
const [cityFulham, arsenalChelsea, liverpoolEverton, brentfordLeeds, villaSpurs] = matchweek11;
/** A matchweek's matches as the event its slot's code reads them into, under the id it was asked by. */
function matchweekEvent(matches: readonly SoccerMatch[]) {
  return toEplGamesEvent('epl-2026-matchweek-11', 'Premier League Matchweek 11', matches);
}

function withState(match: SoccerMatch, status_state: CompetitionStatusState): SoccerMatch {
  return { ...match, status_state };
}

describe('a Premier League season as one provider event', () => {
  it('is one event under the provider\'s own season id, with a play per round number its matches carry, named for its matchweek, leaving out a match with no round number', () => {
    const events = toEplSeasonEvents(2026, matches2026);

    expect(events.map((event) => [event.externalId, event.providerSlots.map((play) => [play.code, play.name])])).toEqual([['2026', [['REG:11', 'Premier League Matchweek 11'], ['REG:12', 'Premier League Matchweek 12']]]]);
  });

  it('is no event while no match has a round number', () => {
    expect(toEplSeasonEvents(2026, matches2026.map((match) => ({ ...match, round_number: null })))).toEqual([]);
  });
});

describe('a Premier League matchweek as an event', () => {
  it('is under way while one match is live and others are final or to play, spanning its first to its last kick-off', () => {
    expect(matchweekEvent(matchweek11)).toEqual({
      externalId: 'epl-2026-matchweek-11',
      idKind: ProviderEventIdKind.SEASON_SLATE,
      providerId: 'balldontlie',
      sport: Sport.SOCCER,
      name: 'Premier League Matchweek 11',
      startDate: new Date('2026-11-21T12:30:00.000Z'),
      endDate: new Date('2026-11-23T20:00:00.000Z'),
      status: 'IN_PROGRESS',
      rounds: 1,
      fieldLocked: true,
      providerSlots: [
        { code: 'REG:11', startsAt: new Date('2026-11-21T12:30:00.000Z'), endsAt: new Date('2026-11-23T20:00:00.000Z') },
      ],
    });
  });

  it('is complete once every match is final, a draw among them', () => {
    expect(matchweekEvent([cityFulham, arsenalChelsea]).status).toBe('COMPLETED');
  });

  it('is not over while a postponed match is still to be played', () => {
    expect(matchweekEvent([cityFulham, villaSpurs]).status).toBe('IN_PROGRESS');
  });

  it('is scheduled, with its field open, before any match kicks off', () => {
    expect(matchweekEvent(matchweek12)).toMatchObject({ status: 'SCHEDULED', fieldLocked: false });
  });

  it('refuses a match with no kick-off date', () => {
    const undated: SoccerMatch = { ...brentfordLeeds, date: undefined };
    expect(() => matchweekEvent([undated])).toThrow(BalldontlieContractError);
    expect(() => matchweekEvent([undated])).toThrow('match 900114 has no date');
  });
});

describe('Premier League teams', () => {
  it('lists a team under its raw feed id and name, carrying the league\'s keyword and no status, since the feed states none', () => {
    const [arsenal] = teams2026;
    expect(toEplTeamParticipant(arsenal)).toEqual({
      externalId: '1',
      providerId: 'balldontlie',
      sport: Sport.SOCCER,
      name: 'Arsenal',
      abbreviation: 'ARS',
      metadata: {},
    });
    expect(toEplTeamParticipant({ id: 99, name: 'Newcomers FC', abbreviation: null }).abbreviation).toBeUndefined();
  });

  it('refuses a team with no id or no name', () => {
    expect(() => toEplTeamParticipant({ name: 'Arsenal' })).toThrow('a team has no id');
    expect(() => toEplTeamParticipant({ id: 1 })).toThrow('team 1 has no name');
  });

  it('gives a matchweek\'s teams once each, in the order they first play, named from the season\'s teams', () => {
    expect(toEplFieldParticipants([cityFulham, arsenalChelsea, cityFulham], teams2026).map((team) => [team.externalId, team.name])).toEqual([
      ['12', 'Manchester City'],
      ['9', 'Fulham'],
      ['1', 'Arsenal'],
      ['6', 'Chelsea'],
    ]);
  });

  it('refuses a match whose team the season\'s teams do not list, or that names no team', () => {
    expect(() => toEplFieldParticipants([{ ...cityFulham, away_team_id: 404 }], teams2026)).toThrow('the season\'s teams do not list team 404 of match 900111');
    expect(() => toEplFieldParticipants([{ ...cityFulham, home_team_id: null }], teams2026)).toThrow('match 900111 has no home_team_id');
  });
});

describe('Premier League match scores', () => {
  it('gives every match\'s teams, state and score, a draw as level scores, leaving out an unknown state', () => {
    expect(toEplGameScoreUpdates([...matchweek11, ...matchweek12])).toEqual([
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
    expect(toEplGameScoreUpdates([early])[0]).toMatchObject({ state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null });
  });

  it('passes on a final with no score as one, for the writer to skip', () => {
    expect(toEplGameScoreUpdates([{ ...cityFulham, home_score: null }])[0]).toMatchObject({ state: ProviderGameState.FINAL, homeScore: null, awayScore: 1 });
  });

  it('refuses a match with no id or no team', () => {
    expect(() => toEplGameScoreUpdates([{ ...cityFulham, id: undefined }])).toThrow('a match has no id');
    expect(() => toEplGameScoreUpdates([{ ...cityFulham, away_team_id: null }])).toThrow('match 900111 has no away_team_id');
  });
});
