import { expectDefined } from '../../../support/expect-defined';
import { ProviderEventIdKind, ProviderSeasonType, seasonPlace, ProviderCode, StartPrecision } from '@poolmaster/shared/domain';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { ncaafGameSchema, ncaafTeamListSchema, type NcaafGame } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaaf-contract';
import {
  teamsOfGames,
  toNcaafScheduledGames,
  toCfpGameScoreUpdates,
  toNcaafSeasonEvent,
  toNcaafTeamParticipant,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaaf-mapping';
import { readBalldontlieFixture, readRecordedResponse, vendorListOf } from '../../../support/balldontlie-vendor-spec';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import { timed } from '../../../support/timed-starts';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';

const gamesIn = (file: string): NcaafGame[] => vendorListOf(ncaafGameSchema).parse(readBalldontlieFixture('ncaaf', file)).data;
const season2025 = gamesIn('games-2025-season.json');
const season2026 = gamesIn('games-2026-season-partial.json');
describe('a college football game listed before its teams are known (#3252)', () => {
  const [first] = season2025;
  const listedEarly: NcaafGame = { ...first, home_team: undefined, visitor_team: undefined, status_state: CompetitionStatusState.SCHEDULED };

  it('passes on a title game listed before its teams with its kickoff and no teams, as no play of the season and no team of the field', () => {
    expect(toNcaafScheduledGames([listedEarly], BALLDONTLIE_PATHS.ncaaf.games)).toEqual([{ games: [{ providerGameId: String(first.id), gameNumber: 1 }], teams: null, scheduledAt: timed(new Date(first.date as string)) }]);
    expect(toNcaafSeasonEvent(Sport.FOOTBALL, 2025, [listedEarly], BALLDONTLIE_PATHS.ncaaf.games).providerSlots).toEqual([]);
    expect(teamsOfGames(Sport.FOOTBALL, [listedEarly], BALLDONTLIE_PATHS.ncaaf.games)).toEqual([]);
  });

  it('refuses a game naming one team only', () => {
    expect(() => toNcaafScheduledGames([{ ...listedEarly, home_team: first.home_team }], BALLDONTLIE_PATHS.ncaaf.games)).toThrow(`game ${String(first.id)} has no visitor_team`);
  });
});

describe('a college football season as one provider event', () => {
  it('is the Season\'s slate under the vendor\'s season id, never an id built for it, carrying every game of its season as a play at its feed week with no season type (#2165), with its two teams\' feed ids and its own feed id, spanning its first game to its last', () => {
    const event = toNcaafSeasonEvent(Sport.FOOTBALL, 2025, season2025, BALLDONTLIE_PATHS.ncaaf.games);
    expect(event).toEqual({
      externalId: '2025',
      idKind: ProviderEventIdKind.SEASON_SLATE,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.FOOTBALL,
      startDate: new Date('2025-11-29T17:00:00.000Z'),
      end: { at: new Date('2026-01-20T00:30:00.000Z'), precision: StartPrecision.DATE_TIME },
      teams: [...new Set(season2025.flatMap((game) => [String(game.home_team?.id), String(game.visitor_team?.id)]))],
      providerSlots: season2025.map((game) => ({
        place: seasonPlace(ProviderSeasonType.WHOLE_SEASON, game.week), startsAt: new Date(game.date as string), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(game.date as string), endsAtPrecision: StartPrecision.DATE_TIME, teams: [String(game.home_team?.id), String(game.visitor_team?.id)], gameIds: [String(game.id)],
      })),
    });
  });

  it('lists every game as a one-game match naming no place or round (its round is that of the slot a root admin confirms it on), home side as the feed names it, by the game\'s own feed id, for a bowl or title-game event to make its Matches from (#2154)', () => {
    const [first] = season2025;
    expect(toNcaafScheduledGames(season2025, BALLDONTLIE_PATHS.ncaaf.games)).toHaveLength(season2025.length);
    expect(toNcaafScheduledGames([first], BALLDONTLIE_PATHS.ncaaf.games)).toEqual([{
      games: [{ providerGameId: String(first.id), gameNumber: 1 }],
      teams: { homeExternalId: String(first.home_team?.id), awayExternalId: String(first.visitor_team?.id) },
      scheduledAt: timed(new Date(first.date as string)),
    }]);
  });

  it('names no place for a game the feed sends no week for, so it is placed as any game with no place is (#2165)', () => {
    const [weekless] = gamesIn('games-2025-season.json');
    delete weekless.week;
    expect(toNcaafSeasonEvent(Sport.FOOTBALL, 2025, [weekless], BALLDONTLIE_PATHS.ncaaf.games).providerSlots.map((play) => play.place)).toEqual([null]);
  });

  it('refuses a game with no date, since it cannot be placed in any window', () => {
    const [undated] = gamesIn('games-2025-season.json');
    delete undated.date;
    expect(() => toNcaafSeasonEvent(Sport.FOOTBALL, 2025, [undated], BALLDONTLIE_PATHS.ncaaf.games)).toThrow(BalldontlieContractError);
  });

  it('names each team its games have once, by the feed\'s raw id, with no status the feed does not state', () => {
    const teams = teamsOfGames(Sport.FOOTBALL, season2025, BALLDONTLIE_PATHS.ncaaf.games);
    expect(new Set(teams.map((team) => team.externalId)).size).toBe(teams.length);
    expect(teams.find((team) => team.externalId === '93')).toEqual({
      externalId: '93',
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.FOOTBALL,
      name: 'Navy Midshipmen',
      abbreviation: 'NAVY',
      conference: { providerCode: 'American' },
    });
  });

  it('refuses a team with no id or no full name', () => {
    expect(() => toNcaafTeamParticipant(Sport.FOOTBALL, { full_name: 'Indiana Hoosiers' }, '/ncaaf/v1/teams')).toThrow('a team has no id');
    expect(() => toNcaafTeamParticipant(Sport.FOOTBALL, { id: 64 }, '/ncaaf/v1/teams')).toThrow('team 64 has no full_name');
  });

  it('carries no abbreviation or conference the vendor leaves out', () => {
    const team = toNcaafTeamParticipant(Sport.FOOTBALL, { id: 64, full_name: 'Indiana Hoosiers' }, '/ncaaf/v1/teams');
    expect([team.abbreviation, team.conference]).toEqual([undefined, undefined]);
  });
});

describe('College Football Playoff game scores', () => {
  it('passes on each game\'s teams, kickoff, state and score, the national championship among them', () => {
    const updates = toCfpGameScoreUpdates(season2025, BALLDONTLIE_PATHS.ncaaf.games);
    expect(updates.at(-1)).toEqual({
      providerGameId: '5041',
      homeTeamExternalId: '64',
      awayTeamExternalId: '76',
      scheduledAt: '2026-01-20T00:30:00.000Z',
      state: ProviderGameState.FINAL,
      homeScore: 27,
      awayScore: 21,
    });
  });

  it('passes on a live score, a scheduled game with no score, and leaves out a game whose state is unknown', () => {
    expect(toCfpGameScoreUpdates(season2026, BALLDONTLIE_PATHS.ncaaf.games)).toEqual([
      expect.objectContaining({ providerGameId: '6002', state: ProviderGameState.FINAL }),
      expect.objectContaining({ providerGameId: '6011', state: ProviderGameState.IN_PROGRESS, homeScore: 14, awayScore: 10 }),
      expect.objectContaining({ providerGameId: '6012', state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null }),
    ]);
  });

  it('passes on a final with no score as one, for the writer to skip', () => {
    const [game] = gamesIn('games-2025-season.json');
    delete game.home_score;
    delete game.away_score;
    expect(toCfpGameScoreUpdates([game], BALLDONTLIE_PATHS.ncaaf.games)).toEqual([expect.objectContaining({ state: ProviderGameState.FINAL, homeScore: null, awayScore: null })]);
  });

  it('refuses a game with no id, and leaves out one whose two teams are not both stated yet, scoring the rest (#2620)', () => {
    const [noId, noTeam, other] = gamesIn('games-2025-season.json');
    delete noId.id;
    delete noTeam.visitor_team;
    expect(() => toCfpGameScoreUpdates([noId], BALLDONTLIE_PATHS.ncaaf.games)).toThrow('game (no id) has no id');
    expect(toCfpGameScoreUpdates([noTeam, other], BALLDONTLIE_PATHS.ncaaf.games).map((update) => update.providerGameId)).toEqual([String(other.id)]);
  });
});

describe('College football game periods (#2476)', () => {
  const [final, doubleOvertime, live] = gamesIn('games-periods.json');
  const periodsOf = (game: NcaafGame) => toCfpGameScoreUpdates([game], BALLDONTLIE_PATHS.ncaaf.games)[0].periodScores;

  it('gives a final game\'s four quarters and no overtime when the last period played was the fourth', () => {
    expect(periodsOf(final)).toEqual([
      { kind: 'REGULAR', periodNumber: 1, home: 3, away: 7 },
      { kind: 'REGULAR', periodNumber: 2, home: 0, away: 10 },
      { kind: 'REGULAR', periodNumber: 3, home: 6, away: 3 },
      { kind: 'REGULAR', periodNumber: 4, home: 0, away: 7 },
    ]);
  });

  it('gives every overtime of a game as one overtime period, the one total the feed sends for them', () => {
    expect(periodsOf(doubleOvertime)?.slice(4)).toEqual([{ kind: 'OVERTIME', periodNumber: 1, home: 14, away: 7 }]);
  });

  it('gives a game in its third quarter only the first two, the periods before the one in play', () => {
    expect(periodsOf(live)).toEqual([
      { kind: 'REGULAR', periodNumber: 1, home: 7, away: 3 },
      { kind: 'REGULAR', periodNumber: 2, home: 3, away: 7 },
    ]);
  });
});

describe('college football teams as the live feed sends them (recorded, #2797)', () => {
  it('parses every team of the recorded teams list, whose conference the feed sends as the conference\'s numeric id, or null for a team in none, where the document says a string', () => {
    const teams = ncaafTeamListSchema.parse(readRecordedResponse('ncaaf', 'recorded-teams.json')).data;
    expect(teams.length).toBeGreaterThan(130);
    expect(teams.some((team) => team.conference === null)).toBe(true);
    expect(toNcaafTeamParticipant(Sport.FOOTBALL, expectDefined(teams.find((team) => team.conference === null)), BALLDONTLIE_PATHS.ncaaf.teams)).not.toHaveProperty('conference');
  });

  it('keeps a team\'s numeric conference id as its conference provider code, exactly as the feed sends it', () => {
    const teams = ncaafTeamListSchema.parse(readRecordedResponse('ncaaf', 'recorded-teams.json')).data;
    const bostonCollege = expectDefined(teams.find((team) => team.id === 1));
    expect(toNcaafTeamParticipant(Sport.FOOTBALL, bostonCollege, BALLDONTLIE_PATHS.ncaaf.teams)).toMatchObject({
      externalId: '1', name: 'Boston College Eagles', abbreviation: 'BC', conference: { providerCode: '1' },
    });
  });
});
