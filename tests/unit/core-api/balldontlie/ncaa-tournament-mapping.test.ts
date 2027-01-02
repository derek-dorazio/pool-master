import { ProviderEventIdKind, StartPrecision, ProviderCode } from '@poolmaster/shared/domain';
import type { ProviderScheduledGame } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import { ncaabBracketGameSchema, ncaaBracketGameSchema, ncaaTeamListSchema, NCAA_MEN, NCAA_WOMEN, type NcaaBracketGame, type NcaaGame, type NcaaTournamentLeague } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-contract';
import {
  toNcaaFieldParticipants,
  toNcaaGameScoreUpdates,
  toNcaaScheduledGames,
  toNcaaTeamParticipant,
  toNcaaTournamentEvent,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-mapping';
import { readBalldontlieFixture, vendorListOf } from '../../../support/balldontlie-vendor-spec';
import { ncaaFullBracket } from '../../../support/ncaa-full-bracket';
import { post } from '../../../support/provider-places';

const bracketIn = (file: string, league = 'ncaab'): NcaaBracketGame[] => vendorListOf(ncaaBracketGameSchema).parse(readBalldontlieFixture(league, file)).data;
const bracket2025 = bracketIn('bracket-2025.json');
const [firstFour2025, duke2025, , championship2025] = bracket2025;
const bracket2026 = bracketIn('bracket-2026-partial.json');
const [final2026, live2026, , unknown2026, halfDecided2026, championship2026] = bracket2026;
const womens2025 = bracketIn('bracket-2025.json', 'ncaaw');

function withState(game: NcaaBracketGame, status_state: CompetitionStatusState): NcaaBracketGame {
  return { ...game, status_state };
}

describe('an NCAA men\'s tournament as an event', () => {
  it('is the Season\'s slate under the Season\'s provider id, spanning the First Four to the championship', () => {
    expect(toNcaaTournamentEvent(NCAA_MEN, Sport.BASKETBALL, '2025', bracket2025)).toEqual({
      externalId: '2025',
      idKind: ProviderEventIdKind.SEASON_SLATE,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.BASKETBALL,
      startDate: new Date('2026-03-17T23:40:00.000Z'),
      end: { at: new Date('2026-04-07T01:20:00.000Z'), precision: StartPrecision.DATE_TIME },
      teams: ['251', '152', '150', '2561', '194', '2628', '57'],
      providerSlots: [
        { place: post(1), startsAt: new Date('2026-03-17T23:40:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-03-17T23:40:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME },
        { place: post(2), startsAt: new Date('2026-03-19T16:15:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-03-19T19:00:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME },
        { place: post(7), startsAt: new Date('2026-04-07T01:20:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-04-07T01:20:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME },
      ],
    });
  });

  it('leaves its undated championship left out of the dates', () => {
    expect(toNcaaTournamentEvent(NCAA_MEN, Sport.BASKETBALL, '2026', bracket2026)).toMatchObject({
      startDate: new Date('2027-03-18T16:15:00.000Z'),
      end: { at: new Date('2027-03-20T17:00:00.000Z'), precision: StartPrecision.DATE_TIME },
    });
  });

  it('refuses a bracket with no dated game, naming the season', () => {
    expect(() => toNcaaTournamentEvent(NCAA_MEN, Sport.BASKETBALL, '2026', [championship2026])).toThrow(BalldontlieContractError);
    expect(() => toNcaaTournamentEvent(NCAA_MEN, Sport.BASKETBALL, '2026', [championship2026])).toThrow('the 2026 bracket has no game with a date');
  });
});

describe('NCAA men\'s basketball teams', () => {
  it('lists a team under its raw feed id and full name, with the vendor\'s conference id as its conference code and no status the feed does not state', () => {
    const [duke] = ncaaTeamListSchema.parse(readBalldontlieFixture('ncaab', 'teams.json')).data;
    expect(toNcaaTeamParticipant(NCAA_MEN, Sport.BASKETBALL, duke)).toEqual({
      externalId: '150',
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.BASKETBALL,
      name: 'Duke Blue Devils',
      abbreviation: 'DUKE',
      conference: { providerCode: '7' },
    });
  });

  it('refuses a team with no id or no full name', () => {
    expect(() => toNcaaTeamParticipant(NCAA_MEN, Sport.BASKETBALL, { full_name: 'Duke Blue Devils' })).toThrow('a team has no id');
    expect(() => toNcaaTeamParticipant(NCAA_MEN, Sport.BASKETBALL, { id: 150 })).toThrow('team 150 has no full_name');
  });

  it('lists the bracket\'s decided teams once each, each with its seed, the First Four\'s two teams among them', () => {
    const field = toNcaaFieldParticipants(NCAA_MEN, Sport.BASKETBALL, bracket2025);
    expect(field.map((team) => [team.externalId, team.name, team.seed])).toEqual([
      ['251', 'Texas Longhorns', 11],
      ['152', 'NC State Wolfpack', 11],
      ['150', 'Duke Blue Devils', 1],
      ['2561', 'Siena Saints', 16],
      ['194', 'Ohio State Buckeyes', 8],
      ['2628', 'TCU Horned Frogs', 9],
      ['57', 'Florida Gators', 1],
    ]);
  });

  it('lists a First Four team before its game is played, while it shows only in the First Four', () => {
    const scheduledFirstFour = withState(firstFour2025, CompetitionStatusState.SCHEDULED);
    expect(toNcaaFieldParticipants(NCAA_MEN, Sport.BASKETBALL, [scheduledFirstFour, duke2025]).map((team) => team.externalId)).toEqual(['251', '152', '150', '2561']);
  });

  it('lists a First Four winner once after it plays, though it now shows in a round of 64 game too', () => {
    const texasInRoundOf64: NcaaBracketGame = { ...duke2025, away_team: firstFour2025.home_team };
    expect(toNcaaFieldParticipants(NCAA_MEN, Sport.BASKETBALL, [firstFour2025, texasInRoundOf64]).map((team) => team.externalId)).toEqual(['251', '152', '150']);
  });

  it('names no team for a side still to be decided, and takes the short name or no seed when that is all the bracket gives', () => {
    const tbdGame: NcaaBracketGame = { ...halfDecided2026, home_team: { id: 9, name: 'Wildcats', full_name: null, seed: null } };
    expect(toNcaaFieldParticipants(NCAA_MEN, Sport.BASKETBALL, [tbdGame, championship2026]).map((team) => [team.externalId, team.name, team.seed])).toEqual([
      ['9', 'Wildcats', undefined],
    ]);
  });

  it('refuses a decided team with no name at all', () => {
    const nameless: NcaaBracketGame = { ...duke2025, home_team: { id: 150, full_name: null } };
    expect(() => toNcaaFieldParticipants(NCAA_MEN, Sport.BASKETBALL, [nameless])).toThrow('a team of bracket game 401856490 has no name');
  });
});

describe('NCAA men\'s tournament game scores', () => {
  it('gives each game whose teams are decided, the First Four\'s included, leaving out an unknown state', () => {
    expect(toNcaaGameScoreUpdates(NCAA_MEN, bracket2026)).toEqual([
      { providerGameId: '401900101', homeTeamExternalId: '57', awayTeamExternalId: '2390', state: ProviderGameState.FINAL, homeScore: 81, awayScore: 58 },
      { providerGameId: '401900102', homeTeamExternalId: '194', awayTeamExternalId: '2628', state: ProviderGameState.IN_PROGRESS, homeScore: 44, awayScore: 47 },
      { providerGameId: '401900103', homeTeamExternalId: '150', awayTeamExternalId: '2561', state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null },
    ]);
    expect(toNcaaGameScoreUpdates(NCAA_MEN, [firstFour2025, unknown2026])).toEqual([
      { providerGameId: '401856478', homeTeamExternalId: '251', awayTeamExternalId: '152', state: ProviderGameState.FINAL, homeScore: 68, awayScore: 59 },
    ]);
  });

  it('reads no score before tip-off, whatever the vendor sends', () => {
    const early = withState(live2026, CompetitionStatusState.POSTPONED);
    expect(toNcaaGameScoreUpdates(NCAA_MEN, [early])[0]).toMatchObject({ state: ProviderGameState.POSTPONED, homeScore: null, awayScore: null });
  });

  it('passes on a final with no score as one, for the writer to skip', () => {
    const scoreless: NcaaBracketGame = { ...final2026, home_team: { ...final2026.home_team, score: null } };
    expect(toNcaaGameScoreUpdates(NCAA_MEN, [scoreless])[0]).toMatchObject({ state: ProviderGameState.FINAL, homeScore: null, awayScore: 58 });
  });

  it('refuses a game with both teams decided but no game id or no round', () => {
    expect(() => toNcaaGameScoreUpdates(NCAA_MEN, [{ ...championship2025, game_id: null }])).toThrow('a bracket game with both teams has no game_id');
    expect(() => toNcaaGameScoreUpdates(NCAA_MEN, [{ ...championship2025, round: undefined }])).toThrow('bracket game 401856550 has no round');
  });
});

describe('the NCAA women\'s tournament, whose bracket numbers the First Four round 0 and the championship round 6', () => {
  it('is an event of its own, spanning its round 0 First Four to its round 6 championship', () => {
    expect(toNcaaTournamentEvent(NCAA_WOMEN, Sport.BASKETBALL, '2025', womens2025)).toEqual({
      externalId: '2025',
      idKind: ProviderEventIdKind.SEASON_SLATE,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.BASKETBALL,
      startDate: new Date('2026-03-18T23:00:00.000Z'),
      end: { at: new Date('2026-04-05T19:00:00.000Z'), precision: StartPrecision.DATE_TIME },
      teams: ['2390', '2569', '41', '2636', '150', '2655', '2579'],
      providerSlots: [
        { place: post(0), startsAt: new Date('2026-03-18T23:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-03-18T23:00:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME },
        { place: post(1), startsAt: new Date('2026-03-20T19:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-03-20T21:30:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME },
        { place: post(6), startsAt: new Date('2026-04-05T19:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-04-05T19:00:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME },
      ],
    });
  });

  it('lists a women\'s team under the feed\'s raw id with the women\'s tour, apart from the men\'s team of the same school', () => {
    const [, duke] = ncaaTeamListSchema.parse(readBalldontlieFixture('ncaaw', 'teams.json')).data;
    expect(toNcaaTeamParticipant(NCAA_WOMEN, Sport.BASKETBALL, duke)).toMatchObject({ externalId: '150', name: 'Duke Blue Devils', abbreviation: 'DUKE' });
  });

  it('lists the round 0 First Four\'s teams in the field with every round 1 team, each with its seed', () => {
    expect(toNcaaFieldParticipants(NCAA_WOMEN, Sport.BASKETBALL, womens2025).map((team) => [team.externalId, team.seed])).toEqual([
      ['2390', 16],
      ['2569', 16],
      ['41', 1],
      ['2636', 16],
      ['150', 3],
      ['2655', 14],
      ['2579', 1],
    ]);
  });

  it('gives game scores from the round 0 First Four on', () => {
    expect(toNcaaGameScoreUpdates(NCAA_WOMEN, womens2025).map((game) => [game.providerGameId, game.homeTeamExternalId, game.awayTeamExternalId, game.homeScore, game.awayScore])).toEqual([
      ['401856700', '2390', '2569', 62, 55],
      ['401856710', '41', '2636', 88, 50],
      ['401856711', '150', '2655', 74, 61],
      ['401856772', '41', '2579', 72, 66],
    ]);
  });

});

describe('an NCAA men\'s tournament\'s games from the vendor\'s bracket (#1728)', () => {
  const whole = vendorListOf(ncaabBracketGameSchema).parse({ data: ncaaFullBracket() }).data;
  const firstFourPlayed = vendorListOf(ncaabBracketGameSchema).parse({ data: ncaaFullBracket({ firstFourFinal: true }) }).data;

  it('gives every game with both teams coded by the vendor\'s own round, the First Four\'s included and no round counted from it, a First Four side\'s game once its winner shows in it', () => {
    const paired = (games: ProviderScheduledGame[]) => games.filter((game) => game.teams !== null);
    expect(paired(toNcaaScheduledGames(whole)).map((game) => game.slotPlace)).toEqual([post(1), post(1), ...Array.from({ length: 30 }, () => post(2))]);
    expect(paired(toNcaaScheduledGames(firstFourPlayed))).toHaveLength(34);
    expect(paired(toNcaaScheduledGames(womens2025)).map((game) => game.slotPlace)).toEqual([post(0), post(1), post(1), post(6)]);
  });

  it('gives a later round\'s game with neither team decided yet with no teams, its round and its kickoff (#3252), and leaves out one with one team decided, the bracket\'s state while the other side is still to play', () => {
    const teamless = toNcaaScheduledGames(whole).filter((game) => game.teams === null);
    expect(teamless.map((game) => game.slotPlace)).toEqual([post(3), post(4), post(5), post(6), post(7)]);
    const [final] = whole.filter((game) => game.round === 7);
    const oneSide = { ...final, home_team: { id: 101, seed: '1', name: 'Duke' } };
    expect(toNcaaScheduledGames([oneSide])).toEqual([]);
    expect(toNcaaScheduledGames([final])).toEqual([{ games: [{ providerGameId: String(final.game_id), gameNumber: 1 }], slotPlace: post(7), teams: null, scheduledAt: final.date ? { at: new Date(final.date), precision: StartPrecision.DATE_TIME } : null }]);
  });
});

describe('NCAA basketball games list periods (#2476)', () => {
  /** Each games list row's update, read through the bracket game naming the same game id, as the scores job joins them. */
  function toNcaaListedGameScoreUpdates(league: NcaaTournamentLeague, games: readonly NcaaGame[]) {
    const bracket = games.map((game) => ({
      game_id: game.id ?? 1, round: 2, status_state: CompetitionStatusState.FINAL,
      home_team: { id: game.home_team?.id ?? null }, away_team: { id: game.visitor_team?.id ?? null },
    }));
    return toNcaaGameScoreUpdates(league, bracket, games);
  }

  const mens = vendorListOf(NCAA_MEN.gameSchema).parse(readBalldontlieFixture('ncaab', 'games-tournament-day-2027.json')).data;
  const womens = vendorListOf(NCAA_WOMEN.gameSchema).parse(readBalldontlieFixture('ncaaw', 'games-conference-tournament-2026.json')).data;

  it('gives a men\'s final game its two halves, and each of two overtimes as its own overtime period, in the order played', () => {
    const doubleOvertime = toNcaaListedGameScoreUpdates(NCAA_MEN, mens).find((game) => game.providerGameId === '7001001');
    expect(doubleOvertime?.periodScores).toEqual([
      { kind: 'REGULAR', periodNumber: 1, home: 35, away: 37 },
      { kind: 'REGULAR', periodNumber: 2, home: 36, away: 34 },
      { kind: 'OVERTIME', periodNumber: 1, home: 9, away: 9 },
      { kind: 'OVERTIME', periodNumber: 2, home: 8, away: 5 },
    ]);
  });

  it('gives a men\'s game in its second half only the first, though the feed sends the second half\'s points so far', () => {
    expect(toNcaaListedGameScoreUpdates(NCAA_MEN, mens).find((game) => game.providerGameId === '401900102')?.periodScores)
      .toEqual([{ kind: 'REGULAR', periodNumber: 1, home: 33, away: 36 }]);
  });

  it('gives a women\'s final game its four quarters and its one overtime from the per-overtime list', () => {
    const [overtime] = toNcaaListedGameScoreUpdates(NCAA_WOMEN, womens);
    expect(overtime.periodScores?.map((period) => [period.kind, period.periodNumber, period.home, period.away])).toEqual([
      ['REGULAR', 1, 18, 17], ['REGULAR', 2, 16, 18], ['REGULAR', 3, 17, 16], ['REGULAR', 4, 15, 15], ['OVERTIME', 1, 12, 4],
    ]);
  });

  it('gives a women\'s game its overtime total as overtime 1 where the feed lists no overtime one by one', () => {
    const [game] = womens;
    const [update] = toNcaaListedGameScoreUpdates(NCAA_WOMEN, [{ ...game, periods: { ...game.periods, overtime: [{ home: 12, away: 4 }] } }]);
    expect(update.periodScores?.at(-1)).toEqual({ kind: 'OVERTIME', periodNumber: 1, home: 12, away: 4 });
    expect(vendorListOf(NCAA_WOMEN.gameSchema).parse({ data: [{ status_state: 'final', home_score_ot: 6, away_score_ot: 2, home_ot_scores: null, away_ot_scores: null }] }).data[0].periods.overtime)
      .toEqual([{ home: 6, away: 2 }]);
  });

  it('gives a women\'s game in its third quarter only the first two', () => {
    expect(toNcaaListedGameScoreUpdates(NCAA_WOMEN, womens)[1].periodScores?.map((period) => period.periodNumber)).toEqual([1, 2]);
  });

  it('leaves out a bracket game whose games list row the vendor cannot classify, though the bracket calls it final', () => {
    const [game] = mens;
    expect(toNcaaListedGameScoreUpdates(NCAA_MEN, [{ ...game, status_state: CompetitionStatusState.UNKNOWN }])).toEqual([]);
  });

  it('names a games list row with no home team rather than scoring its bracket game without one', () => {
    const [game] = mens;
    expect(() => toNcaaGameScoreUpdates(NCAA_MEN, [{ game_id: game.id, round: 2, status_state: CompetitionStatusState.FINAL, home_team: { id: 1 }, away_team: { id: 2 } }], [{ ...game, home_team: undefined }]))
      .toThrow(BalldontlieContractError);
  });
});
