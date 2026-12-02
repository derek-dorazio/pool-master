import { z } from 'zod';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import { nflGameListSchema, nflStandingListSchema, type NflGame, type NflStanding } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nfl-contract';
import {
  toGameScoreUpdates,
  toNflFieldParticipants,
  toNflPlayoffField,
  toNflPlayoffSeeds,
  toNflPostseasonDetail,
  toNflSlotDetail,
  toNflSportEvents,
  toNflTeamParticipant,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nfl-mapping';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';

const gamesIn = (file: string): NflGame[] => nflGameListSchema.parse(readBalldontlieFixture('nfl', file)).data;
const week12 = gamesIn('games-2026-week-12.json');
const [weekFinal, weekLive, weekScheduled, weekUnknown] = week12;
const postseason2025 = gamesIn('games-2025-postseason.json');
const postseason2026 = gamesIn('games-2026-postseason-partial.json');
const standingRows = z.object({ data: z.array(z.looseObject({ season: z.number() })) }).parse(readBalldontlieFixture('nfl', 'standings.json')).data;
const standings2025: NflStanding[] = nflStandingListSchema.parse({ data: standingRows.filter((row) => row.season === 2025) }).data;
/** The NFL postseason's four slots' codes, the Super Bowl's the vendor's week 5 after the gap. */
const POSTSEASON_CODES = new Set(['POST:1', 'POST:2', 'POST:3', 'POST:5']);
/** A postseason's games as the event its slots' codes read them into, with the 2025 standings' seeds as its field. */
const postseasonEvent = (games: readonly NflGame[]) => toNflPostseasonDetail('postseason-event', games, POSTSEASON_CODES, toNflPlayoffField(standings2025));

/** A week's games as the event its slot's code reads them into, under the id it was asked by. */
const weekEvent = (games: readonly NflGame[]) => toNflSlotDetail('week-12-event', games);

function withState(game: NflGame, status_state: CompetitionStatusState): NflGame {
  return { ...game, status_state };
}

describe('NFL events', () => {
  it('makes a week one round from its first game to its last, under the id it was asked by', () => {
    expect(weekEvent(week12)).toMatchObject({
      externalId: 'week-12-event',
      providerId: 'balldontlie',
      sport: Sport.FOOTBALL,
      startDate: new Date('2026-11-26T17:30:00.000Z'),
      endDate: new Date('2026-12-01T01:15:00.000Z'),
      status: 'IN_PROGRESS',
      rounds: 1,
      fieldLocked: true,
      providerSlots: [
        { code: 'REG:12', startsAt: new Date('2026-11-26T17:30:00.000Z'), endsAt: new Date('2026-12-01T01:15:00.000Z') },
      ],
    });
  });

  it('gives a postseason read by its slots\' codes a round per slot, and completes it only once every slot has a game and every game is done', () => {
    expect(postseasonEvent(postseason2025)).toMatchObject({ externalId: 'postseason-event', status: 'COMPLETED', rounds: 4 });
    expect(postseasonEvent(postseason2025.filter((game) => game.week !== 5))).toMatchObject({ status: 'IN_PROGRESS' });
    expect(postseasonEvent(postseason2025).participants).toHaveLength(14);
  });

  it('reduces each playoff game to the vendor\'s own postseason week, the Super Bowl\'s week 5 after the gap, and a week\'s games to REG and its week (#2005)', () => {
    expect(postseasonEvent(postseason2025).providerSlots.map((play) => play.code)).toEqual(['POST:1', 'POST:2', 'POST:3', 'POST:5']);
    expect(weekEvent(week12).providerSlots.map((play) => play.code)).toEqual(['REG:12']);
  });

  it('calls a week scheduled until a game starts, and postponed only when every game is', () => {
    expect(weekEvent([weekScheduled, weekUnknown])).toMatchObject({ status: 'SCHEDULED', fieldLocked: false });
    expect(weekEvent([withState(weekScheduled, CompetitionStatusState.POSTPONED)])).toMatchObject({ status: 'POSTPONED', fieldLocked: false });
    expect(weekEvent([withState(weekScheduled, CompetitionStatusState.POSTPONED), weekScheduled])).toMatchObject({ status: 'SCHEDULED' });
  });

  it('calls a week live while a game is delayed or suspended, or once any game is done', () => {
    expect(weekEvent([withState(weekLive, CompetitionStatusState.DELAYED), weekScheduled]).status).toBe('IN_PROGRESS');
    expect(weekEvent([withState(weekLive, CompetitionStatusState.SUSPENDED)]).status).toBe('IN_PROGRESS');
    expect(weekEvent([weekFinal, weekScheduled]).status).toBe('IN_PROGRESS');
  });

  it('keeps a week scheduled, its field open, when a game is called off before any kicks off', () => {
    expect(weekEvent([withState(weekLive, CompetitionStatusState.CANCELED), weekScheduled])).toMatchObject({ status: 'SCHEDULED', fieldLocked: false });
  });

  it('completes a week whose games are final or called off, and cancels one whose every game was called off', () => {
    expect(weekEvent([weekFinal, withState(weekLive, CompetitionStatusState.CANCELED)]).status).toBe('COMPLETED');
    expect(weekEvent([withState(weekLive, CompetitionStatusState.CANCELED), withState(weekScheduled, CompetitionStatusState.ABANDONED)]).status).toBe('CANCELLED');
  });

  it('refuses a game with no date', () => {
    expect(() => weekEvent([{ ...weekFinal, date: undefined }])).toThrow('has no date');
  });

  it('makes a season one event under the provider\'s season id, its regular season and postseason alike, a play per week named for its week and the postseason\'s named for the playoffs', () => {
    const events = toNflSportEvents(2026, [...postseason2026, weekLive, weekFinal]);
    expect(events.map((event) => [event.externalId, event.status])).toEqual([['2026', 'IN_PROGRESS']]);
    expect(events[0].providerSlots.map((play) => [play.code, play.name])).toEqual([['REG:12', 'NFL Week 12'], ...[...new Set(postseason2026.map((game) => game.week))].map((week) => [`POST:${String(week)}`, 'NFL Playoffs'])]);
  });

  it('makes no event of a season with no game yet, and refuses a game that does not say whether it is a postseason game', () => {
    expect(toNflSportEvents(2026, [weekLive]).map((event) => event.externalId)).toEqual(['2026']);
    expect(toNflSportEvents(2026, [])).toEqual([]);
    expect(() => toNflSportEvents(2026, [{ ...weekLive, postseason: undefined }])).toThrow('has no postseason');
  });
});

describe('NFL teams', () => {
  it('makes a team a participant under the feed\'s raw id, as the provider gives it, with no status the feed does not state', () => {
    const [team] = toNflFieldParticipants([weekFinal]);
    expect(team).toEqual({
      externalId: '25',
      providerId: 'balldontlie',
      sport: Sport.FOOTBALL,
      name: 'Detroit Lions',
      abbreviation: 'DET',
      conference: { providerCode: 'NFC', divisionProviderCode: 'NORTH' },
      metadata: {},
    });
  });

  it('lists each team of a scope\'s games once', () => {
    const teams = toNflFieldParticipants(postseason2025);
    expect(teams).toHaveLength(14);
    expect(new Set(teams.map((team) => team.externalId)).size).toBe(14);
  });

  it('refuses a team with no id or no name, and a game with a side missing', () => {
    expect(() => toNflTeamParticipant({ full_name: 'Detroit Lions' }, '/nfl/v1/teams')).toThrow('a team has no id');
    expect(() => toNflTeamParticipant({ id: 25 }, '/nfl/v1/teams')).toThrow('a team has no full_name');
    expect(() => toNflFieldParticipants([{ ...weekFinal, visitor_team: undefined }])).toThrow('has no visitor_team');
  });
});

describe('NFL game scores', () => {
  it('passes on each game\'s teams, state and score, and leaves out a game whose state the vendor cannot classify', () => {
    expect(toGameScoreUpdates(week12)).toEqual([
      { providerGameId: '401201', homeTeamExternalId: '25', awayTeamExternalId: '27', state: ProviderGameState.FINAL, homeScore: 27, awayScore: 24 },
      { providerGameId: '401202', homeTeamExternalId: '9', awayTeamExternalId: '4', state: ProviderGameState.IN_PROGRESS, homeScore: 14, awayScore: 10 },
      { providerGameId: '401203', homeTeamExternalId: '17', awayTeamExternalId: '3', state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null },
    ]);
  });

  it.each([
    [CompetitionStatusState.DELAYED, ProviderGameState.IN_PROGRESS],
    [CompetitionStatusState.SUSPENDED, ProviderGameState.IN_PROGRESS],
    [CompetitionStatusState.POSTPONED, ProviderGameState.POSTPONED],
    [CompetitionStatusState.CANCELED, ProviderGameState.CANCELLED],
    [CompetitionStatusState.ABANDONED, ProviderGameState.CANCELLED],
  ])('reads a %s game as %s', (vendorState, state) => {
    expect(toGameScoreUpdates([withState(weekLive, vendorState)])[0].state).toBe(state);
  });

  it('drops a score sent before kickoff, and passes on a final with no score as having none', () => {
    expect(toGameScoreUpdates([withState(weekLive, CompetitionStatusState.POSTPONED)])[0]).toMatchObject({ homeScore: null, awayScore: null });
    expect(toGameScoreUpdates([{ ...weekFinal, home_team_score: undefined, visitor_team_score: undefined }])[0]).toMatchObject({ homeScore: null, awayScore: null });
  });

  it('refuses a game with no id, or a side with no team id', () => {
    expect(() => toGameScoreUpdates([{ ...weekFinal, id: undefined }])).toThrow('has no id');
    expect(() => toGameScoreUpdates([{ ...weekFinal, home_team: { full_name: 'Detroit Lions' } }])).toThrow('has no home_team.id');
    expect(() => toGameScoreUpdates([{ ...weekFinal, visitor_team: undefined }])).toThrow('has no visitor_team');
  });
});

describe('NFL postseason field and games', () => {
  const field = toNflPlayoffField(standings2025);
  const games = toNflPostseasonDetail('postseason-event', postseason2025, POSTSEASON_CODES, field).games ?? [];

  it('fields each conference\'s top seven from the standings, AFC first and best seed first, with no seed of their own, and leaves out the eighth', () => {
    expect(field.map((participant) => participant.abbreviation)).toEqual([
      'KC', 'BUF', 'BAL', 'HOU', 'LAC', 'PIT', 'DEN',
      'DET', 'PHI', 'TB', 'LAR', 'MIN', 'WAS', 'GB',
    ]);
    expect(field.every((participant) => participant.seed === undefined)).toBe(true);
  });

  it('gives each conference\'s seeds 1 to 7 from the standings by the team\'s feed id, for a root admin to load, and leaves out the eighth', () => {
    const seeds = toNflPlayoffSeeds(standings2025);
    expect(seeds.map((seed) => seed.seed)).toEqual([1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5, 6, 7]);
    expect(seeds.map((seed) => seed.externalId)).toEqual(field.map((participant) => participant.externalId));
  });

  it('codes each postseason game by its vendor week, the Super Bowl POST:5, and never counts a round from the week\'s place', () => {
    expect(games.map((game) => game.slotCode)).toEqual(['POST:1', 'POST:1', 'POST:1', 'POST:1', 'POST:1', 'POST:1', 'POST:2', 'POST:2', 'POST:2', 'POST:2', 'POST:3', 'POST:3', 'POST:5']);
    expect(games.every((game) => game.roundNumber === undefined)).toBe(true);
  });

  it('leaves out a game with a team outside the field, such as an all-star game, and a game whose teams are not decided', () => {
    const allStar: NflGame = { ...postseason2025[0], id: 999, week: 4, home_team: { id: 90, full_name: 'AFC' }, visitor_team: { id: 91, full_name: 'NFC' } };
    const undecided: NflGame = { ...postseason2025[12], id: 998, home_team: undefined };
    const scheduled = toNflPostseasonDetail('postseason-event', [...postseason2025, allStar, undecided], POSTSEASON_CODES, field).games ?? [];
    expect(scheduled.map((game) => game.games[0]?.providerGameId)).not.toContain('999');
    expect(scheduled.map((game) => game.games[0]?.providerGameId)).not.toContain('998');
    expect(scheduled.at(-1)).toMatchObject({ games: [{ providerGameId: '402513', gameNumber: 1 }], slotCode: 'POST:5' });
  });
});
