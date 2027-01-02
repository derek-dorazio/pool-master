/**
 * The World Cup's mappings (#1496, 10h.3a): its teams, its matches coded by its row of the games
 * endpoint table, its edition as one event, its games with their codes, its scores, and its group
 * standings as seeds. Its bracket is its Season seats', never the feed's.
 */
import { ProviderEventIdKind, ProviderGameState, Sport, ProviderCode, StartPrecision } from '@poolmaster/shared/domain';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import { fifaMatchSchema, fifaTeamListSchema, WORLD_CUP_MATCHES_ENDPOINT, type FifaMatch } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/fifa-world-cup-contract';
import {
  toWorldCupGamesEvent,
  toWorldCupGameScoreUpdates,
  toWorldCupPlayoffSeeds,
  toWorldCupScheduledGames,
  toWorldCupSeasonEvents,
  toWorldCupTeamParticipant,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/fifa-world-cup-mapping';
import { gamePlaceOf } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/provider-slot-places';
import { readBalldontlieFixture, vendorListOf } from '../../../support/balldontlie-vendor-spec';
import { post } from '../../../support/provider-places';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import { timed } from '../../../support/timed-starts';

const matchesIn = (file: string): FifaMatch[] => vendorListOf(fifaMatchSchema).parse(readBalldontlieFixture('fifa', file)).data;
const edition2022 = matchesIn('matches-2022.json');
const edition2026 = matchesIn('matches-2026-partial.json');
const knockout = (matches: readonly FifaMatch[]) => matches.filter((match) => !match.group);
const knockout2022 = knockout(edition2022);
const knockout2026 = knockout(edition2026);
const [netherlandsUsa, japanCroatia, , final2022] = knockout2022;
const groupMatch2022 = edition2022.find((match) => match.group);

/**
 * The 2026 knockout listing as the vendor gives it once the round of 32 is set: every knockout
 * match from 73 to 104, the round of 32's teams decided, later sides by their source match.
 */
const fullKnockout2026 = matchesIn('matches-2026-knockout.json');
const byVendorNumber = (number: number): FifaMatch => {
  const match = fullKnockout2026.find((each) => each.match_number === number);
  if (!match) throw new Error(`fixture has no match ${String(number)}`);
  return match;
};

describe('World Cup teams', () => {
  it('lists a nation under its raw feed id and name, carrying the league\'s keyword and no status, since the feed states none', () => {
    const [argentina] = fifaTeamListSchema.parse(readBalldontlieFixture('fifa', 'teams.json')).data;
    expect(toWorldCupTeamParticipant(Sport.SOCCER, argentina, '/fifa/worldcup/v1/teams')).toEqual({
      externalId: '9',
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.SOCCER,
      name: 'Argentina',
      abbreviation: 'ARG',
    });
    expect(toWorldCupTeamParticipant(Sport.SOCCER, { id: 99, name: 'Wales', abbreviation: null }, '/fifa/worldcup/v1/teams').abbreviation).toBeUndefined();
  });

  it('refuses a team with no id or no name', () => {
    expect(() => toWorldCupTeamParticipant(Sport.SOCCER, { name: 'Argentina' }, '/fifa/worldcup/v1/teams')).toThrow('a team has no id');
    expect(() => toWorldCupTeamParticipant(Sport.SOCCER, { id: 9 }, '/fifa/worldcup/v1/teams')).toThrow('team 9 has no name');
  });
});

describe('World Cup match scores', () => {
  it('gives each knockout match with both teams, a shoot-out\'s scores beside a level score, leaving out an unknown state and an undecided side', () => {
    expect(toWorldCupGameScoreUpdates(knockout2026)).toEqual([
      { providerGameId: '2689', homeTeamExternalId: '33', awayTeamExternalId: '23', state: ProviderGameState.FINAL, homeScore: 0, awayScore: 0, homeShootoutScore: 0, awayShootoutScore: 3 },
      { providerGameId: '2690', homeTeamExternalId: '9', awayTeamExternalId: '25', state: ProviderGameState.IN_PROGRESS, homeScore: 1, awayScore: 1, homeShootoutScore: null, awayShootoutScore: null },
      { providerGameId: '2691', homeTeamExternalId: '14', awayTeamExternalId: '20', state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null, homeShootoutScore: null, awayShootoutScore: null },
    ]);
  });

  it('gives the 2022 final, level after extra time, with Argentina\'s shoot-out win, and a match won outright with no shoot-out', () => {
    expect(toWorldCupGameScoreUpdates([final2022, netherlandsUsa])).toEqual([
      expect.objectContaining({ providerGameId: '2264', homeScore: 3, awayScore: 3, homeShootoutScore: 4, awayShootoutScore: 2 }),
      expect.objectContaining({ providerGameId: '2249', homeScore: 3, awayScore: 1, homeShootoutScore: null, awayShootoutScore: null }),
    ]);
    expect(toWorldCupGameScoreUpdates([japanCroatia])[0]).toMatchObject({ homeShootoutScore: 1, awayShootoutScore: 3 });
  });

  it('reads no score before kick-off, whatever the vendor sends', () => {
    const early: FifaMatch = { ...final2022, status_state: CompetitionStatusState.SCHEDULED };
    expect(toWorldCupGameScoreUpdates([early])[0]).toMatchObject({ homeScore: null, awayScore: null, homeShootoutScore: null, awayShootoutScore: null });
  });

  it('refuses a match with both teams but no id, and leaves out one whose team has no id yet, as every score mapper does (#2620)', () => {
    expect(() => toWorldCupGameScoreUpdates([{ ...netherlandsUsa, id: undefined }])).toThrow('a match with both teams has no id');
    expect(toWorldCupGameScoreUpdates([{ ...netherlandsUsa, away_team: { name: 'United States' } }])).toEqual([]);
  });
});

describe('a World Cup match\'s code (10h.3a)', () => {
  it('codes a knockout match by its stage\'s place in the vendor\'s order, the third-place play-off by its stage like any other, and a group stage match not at all', () => {
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, byVendorNumber(73))).toEqual(post(2));
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, byVendorNumber(103))).toEqual(post(6));
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, byVendorNumber(104))).toEqual(post(7));
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, groupMatch2022 ?? byVendorNumber(73))).toBeNull();
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, { ...byVendorNumber(73), stage: undefined })).toBeNull();
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, { ...byVendorNumber(73), group: undefined })).toEqual(post(2));
  });
});

describe('a World Cup edition as one event (10h.3a)', () => {
  it('makes an edition one event under its season id, read by its slots\' codes, with each coded stage\'s first and last kick-off', () => {
    const [event] = toWorldCupSeasonEvents(Sport.SOCCER, 2026, fullKnockout2026, null);
    expect(event).toMatchObject({ externalId: '2026', idKind: ProviderEventIdKind.SEASON_SLATE, providerCode: ProviderCode.BALLDONTLIE, sport: Sport.SOCCER });
    expect(event).not.toHaveProperty('name');
    expect(event.providerSlots.map((slot) => slot.place)).toEqual([post(2), post(3), post(4), post(5), post(6), post(7)]);
    expect(event.startDate).toEqual(new Date(byVendorNumber(73).datetime ?? ''));
  });

  it('makes no event of an edition with no coded match and no group match in its matchday windows, and places a group stage match on no slot', () => {
    expect(toWorldCupSeasonEvents(Sport.SOCCER, 2022, edition2022.filter((match) => match.group), null)).toEqual([]);
    expect(toWorldCupSeasonEvents(Sport.SOCCER, 2022, edition2022.filter((match) => match.group), { startsAt: new Date('2022-11-21T10:00:00Z'), endsAt: new Date('2022-12-03T10:00:00Z') })).toEqual([]);
    expect(toWorldCupSeasonEvents(Sport.SOCCER, 2022, edition2022, null)[0].providerSlots.map((slot) => slot.place)).toEqual([post(2), post(5), post(6)]);
  });

  it('spans an edition\'s event from its first group match kicking off in the Season\'s matchday windows, sent as a play with no place, its two teams and its id, for the window holding it to place the event on its matchday slot (#2241)', () => {
    const windows = { startsAt: new Date('2022-11-20T10:00:00Z'), endsAt: new Date('2022-12-03T10:00:00Z') };
    const [event] = toWorldCupSeasonEvents(Sport.SOCCER, 2022, edition2022, windows);
    expect(event.startDate).toEqual(new Date('2022-11-20T16:00:00.000Z'));
    expect(event.providerSlots.map((slot) => slot.place)).toEqual([null, post(2), post(5), post(6)]);
    const kickoff = new Date('2022-11-20T16:00:00.000Z');
    expect(event.providerSlots[0]).toEqual({ place: null, startsAt: kickoff, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: kickoff, endsAtPrecision: StartPrecision.DATE_TIME, teams: ['29', '13'], gameIds: ['2201'] });
    expect(toWorldCupSeasonEvents(Sport.SOCCER, 2022, edition2022.filter((match) => match.group), windows).map((each) => each.externalId)).toEqual(['2022']);
  });

  it('refuses a match with no kick-off time', () => {
    expect(() => toWorldCupGamesEvent(Sport.SOCCER, '2026', [{ ...byVendorNumber(73), datetime: undefined }])).toThrow('match 2673 has no datetime');
  });
});

describe('a World Cup edition\'s games (10h.3a)', () => {
  it('gives each coded match with both teams decided as a game with its code, never a round worked out, a group match with no place for the slate to place by its window (#2241), and leaves out undecided sides', () => {
    const games = toWorldCupScheduledGames([...knockout(fullKnockout2026), ...(groupMatch2022 === undefined ? [] : [groupMatch2022])]).filter((game) => game.teams !== null);
    expect(games).toHaveLength(17);
    expect(games[16]).toEqual({ games: [{ providerGameId: '2201', gameNumber: 1 }], teams: { homeExternalId: '29', awayExternalId: '13' }, scheduledAt: timed(new Date('2022-11-20T16:00:00.000Z')) });
    expect(games[0]).toEqual({
      games: [{ providerGameId: '2673', gameNumber: 1 }],
      slotPlace: post(2),
      teams: { homeExternalId: String(byVendorNumber(73).home_team?.id), awayExternalId: String(byVendorNumber(73).away_team?.id) },
      scheduledAt: timed(new Date(byVendorNumber(73).datetime ?? '')),
    });
    const settled = fullKnockout2026.map((match) => (match.match_number === 89 ? { ...match, away_team: { id: 7, name: 'Germany' }, away_team_source: null, datetime: undefined } : match));
    expect(toWorldCupScheduledGames(settled).find((game) => game.games[0]?.providerGameId === '2689')).toMatchObject({ slotPlace: post(3), teams: { homeExternalId: '23', awayExternalId: '7' }, scheduledAt: null });
  });

  it('gives a knockout match with neither team decided yet with no teams, its code and its kickoff (#3252), and leaves out one with one team decided, the knockout\'s state while the other tie is still to play', () => {
    const final = byVendorNumber(104);
    const listed = { ...final, home_team: undefined, away_team: undefined, datetime: '2026-07-19T19:00:00.000Z' };
    expect(toWorldCupScheduledGames([listed])).toEqual([{ games: [{ providerGameId: String(final.id), gameNumber: 1 }], slotPlace: post(7), teams: null, scheduledAt: timed(new Date('2026-07-19T19:00:00.000Z')) }]);
    expect(toWorldCupScheduledGames([{ ...listed, home_team: { id: 7, name: 'Germany' } }])).toEqual([]);
  });

  it('refuses a decided match with no id', () => {
    expect(() => toWorldCupScheduledGames([{ ...byVendorNumber(73), id: undefined }])).toThrow('a match has no id');
  });
});

describe('a World Cup edition\'s group standings as seeds (10h.3a)', () => {
  it('gives each team\'s place in its group as its seed with the feed\'s group value, by its feed id', () => {
    expect(toWorldCupPlayoffSeeds([
      { team: { id: 15 }, group: { name: 'A' }, position: 1 },
      { team: { id: 16 }, group: { name: 'A' }, position: 3 },
    ], BALLDONTLIE_PATHS.worldcup.standings)).toEqual([{ externalId: '15', seed: 1, groupValue: 'A' }, { externalId: '16', seed: 3, groupValue: 'A' }]);
  });

  it('refuses a standing with no team, no position or no group name', () => {
    expect(() => toWorldCupPlayoffSeeds([{ group: { name: 'A' }, position: 1 }], BALLDONTLIE_PATHS.worldcup.standings)).toThrow('a standing has no team id');
    expect(() => toWorldCupPlayoffSeeds([{ team: { id: 15 }, group: { name: 'A' } }], BALLDONTLIE_PATHS.worldcup.standings)).toThrow('team 15\'s standing has no position');
    expect(() => toWorldCupPlayoffSeeds([{ team: { id: 15 }, group: {}, position: 1 }], BALLDONTLIE_PATHS.worldcup.standings)).toThrow('team 15\'s standing has no group name');
  });
});
