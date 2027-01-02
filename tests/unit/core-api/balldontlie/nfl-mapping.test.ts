import { ProviderCode, StartPrecision } from '@poolmaster/shared/domain';
import { z } from 'zod';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import { NFL_GAMES_ENDPOINT, nflStandingListSchema, nflTeamListSchema, type NflGame, type NflStanding } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nfl-contract';
import {
  toGameScoreUpdates,
  toNflFieldParticipants,
  toNflPlayoffSeeds,
  toNflPostseasonDetail,
  toNflSlotDetail,
  toNflSportEvents,
  toNflTeamParticipant,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nfl-mapping';
import { readBalldontlieFixture, readRecordedResponse, vendorListOf } from '../../../support/balldontlie-vendor-spec';
import { post, reg } from '../../../support/provider-places';
import { timed } from '../../../support/timed-starts';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';

const gamesIn = (file: string): NflGame[] => vendorListOf(NFL_GAMES_ENDPOINT.schema).parse(readBalldontlieFixture('nfl', file)).data;
const week12 = gamesIn('games-2026-week-12.json');
const [weekFinal, weekLive] = week12;
const postseason2025 = gamesIn('games-2025-postseason.json');
const postseason2026 = gamesIn('games-2026-postseason-partial.json');
const standingRows = z.object({ data: z.array(z.looseObject({ season: z.number() })) }).parse(readBalldontlieFixture('nfl', 'standings.json')).data;
const standings2025: NflStanding[] = nflStandingListSchema.parse({ data: standingRows.filter((row) => row.season === 2025) }).data;
/** The 2025 postseason's teams, the field its games give. */
const field2025 = toNflFieldParticipants(Sport.FOOTBALL, postseason2025);
/** A postseason's games as the event its slots' codes read them into, with the 2025 postseason's teams as its field. */
const postseasonEvent = (games: readonly NflGame[]) => toNflPostseasonDetail(Sport.FOOTBALL, 'postseason-event', games, field2025, []);

/** A week's games as the event its slot's code reads them into, under the id it was asked by. */
const weekEvent = (games: readonly NflGame[]) => toNflSlotDetail(Sport.FOOTBALL, 'week-12-event', games, []);

function withState(game: NflGame, status_state: CompetitionStatusState): NflGame {
  return { ...game, status_state };
}

describe('NFL events', () => {
  it('makes a week from its first game to its last, under the id it was asked by, stating no round count: its slot is its round', () => {
    expect(weekEvent(week12)).toMatchObject({
      externalId: 'week-12-event',
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.FOOTBALL,
      startDate: new Date('2026-11-26T17:30:00.000Z'),
      end: { at: new Date('2026-12-01T01:15:00.000Z'), precision: StartPrecision.DATE_TIME },
      providerSlots: [
        { place: reg(12), startsAt: new Date('2026-11-26T17:30:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-12-01T01:15:00.000Z') },
      ],
    });
  });

  it('gives a postseason read by its slots\' codes no round count of its own, since its slots are its rounds', () => {
    expect(postseasonEvent(postseason2025)).toMatchObject({ externalId: 'postseason-event' });
    expect(postseasonEvent(postseason2025)).not.toHaveProperty('rounds');
    expect(postseasonEvent(postseason2025).participants).toHaveLength(14);
  });

  it('reduces each playoff game to the vendor\'s own postseason week, the Super Bowl\'s week 5 after the gap, and a week\'s games to REG and its week (#2005)', () => {
    expect(postseasonEvent(postseason2025).providerSlots.map((play) => play.place)).toEqual([post(1), post(2), post(3), post(5)]);
    expect(weekEvent(week12).providerSlots.map((play) => play.place)).toEqual([reg(12)]);
  });

  it('refuses a game with no date', () => {
    expect(() => weekEvent([{ ...weekFinal, date: undefined }])).toThrow('has no date');
  });

  it('makes a season one event under the provider\'s season id, its regular season and postseason alike, a play per week and one per postseason round, none of them named, since a week event\'s name is read from its slot (#2314)', () => {
    const events = toNflSportEvents(Sport.FOOTBALL, 2026, [...postseason2026, weekLive, weekFinal]);
    expect(events.map((event) => event.externalId)).toEqual(['2026']);
    expect(events[0].providerSlots.map((play) => play.place)).toEqual([reg(12), ...[...new Set(postseason2026.map((game) => game.week))].map((week) => post(week ?? 0))]);
    expect(events[0].providerSlots.every((play) => !('name' in play))).toBe(true);
  });

  it('makes no event of a season with no game yet, and refuses a game that does not say whether it is a postseason game', () => {
    expect(toNflSportEvents(Sport.FOOTBALL, 2026, [weekLive]).map((event) => event.externalId)).toEqual(['2026']);
    expect(toNflSportEvents(Sport.FOOTBALL, 2026, [])).toEqual([]);
    expect(() => toNflSportEvents(Sport.FOOTBALL, 2026, [{ ...weekLive, postseason: undefined }])).toThrow('has no postseason');
  });
});

describe('NFL teams', () => {
  it('makes a team a participant under the feed\'s raw id, as the provider gives it, with no status the feed does not state', () => {
    const [team] = toNflFieldParticipants(Sport.FOOTBALL, [weekFinal]);
    expect(team).toEqual({
      externalId: '25',
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.FOOTBALL,
      name: 'Detroit Lions',
      abbreviation: 'DET',
      conference: { providerCode: 'NFC', divisionProviderCode: 'NORTH' },
    });
  });

  it('lists each team of a scope\'s games once', () => {
    const teams = toNflFieldParticipants(Sport.FOOTBALL, postseason2025);
    expect(teams).toHaveLength(14);
    expect(new Set(teams.map((team) => team.externalId)).size).toBe(14);
  });

  it('refuses a team with no id or no name, and a game with a side missing', () => {
    expect(() => toNflTeamParticipant(Sport.FOOTBALL, { full_name: 'Detroit Lions' }, '/nfl/v1/teams')).toThrow('a team has no id');
    expect(() => toNflTeamParticipant(Sport.FOOTBALL, { id: 25 }, '/nfl/v1/teams')).toThrow('a team has no full_name');
    expect(() => toNflFieldParticipants(Sport.FOOTBALL, [{ ...weekFinal, visitor_team: undefined }])).toThrow('has no visitor_team');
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

  it('refuses a game with no id', () => {
    expect(() => toGameScoreUpdates([{ ...weekFinal, id: undefined }])).toThrow('has no id');
  });

  it('leaves out a game whose two teams are not both stated yet, scoring the rest of the batch, as the schedule leaves it out (#2620)', () => {
    expect(toGameScoreUpdates([{ ...weekFinal, home_team: { full_name: 'Detroit Lions' } }, weekLive]).map((update) => update.providerGameId)).toEqual([String(weekLive.id)]);
    expect(toGameScoreUpdates([{ ...weekFinal, visitor_team: undefined }])).toEqual([]);
  });
});

describe('NFL postseason field and games', () => {
  const field = field2025;
  const games = toNflPostseasonDetail(Sport.FOOTBALL, 'postseason-event', postseason2025, field, []).games ?? [];

  it('gives every seed the standings send by the team\'s feed id, the eighth too, with no cutoff of its own: a seed with no seat in the Season slot seats nobody', () => {
    const seeds = toNflPlayoffSeeds(Sport.FOOTBALL, standings2025, BALLDONTLIE_PATHS.nfl.standings);
    expect(seeds.map((seed) => seed.seed)).toEqual([1, 2, 3, 4, 6, 5, 7, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(seeds.at(-1)).toEqual({ externalId: '1', seed: 8, groupValue: null });
  });

  it('codes each postseason game by its vendor week, the Super Bowl POST:5, and never counts a round from the week\'s place', () => {
    expect(games.map((game) => game.slotPlace)).toEqual([post(1), post(1), post(1), post(1), post(1), post(1), post(2), post(2), post(2), post(2), post(3), post(3), post(5)]);
  });

  it('leaves out a game with a team outside the field, such as an all-star game, and a game whose teams are not decided', () => {
    const allStar: NflGame = { ...postseason2025[0], id: 999, week: 4, home_team: { id: 90, full_name: 'AFC' }, visitor_team: { id: 91, full_name: 'NFC' } };
    const undecided: NflGame = { ...postseason2025[12], id: 998, home_team: undefined };
    const scheduled = toNflPostseasonDetail(Sport.FOOTBALL, 'postseason-event', [...postseason2025, allStar, undecided], field, []).games ?? [];
    expect(scheduled.map((game) => game.games[0]?.providerGameId)).not.toContain('999');
    expect(scheduled.map((game) => game.games[0]?.providerGameId)).not.toContain('998');
    expect(scheduled.at(-1)).toMatchObject({ games: [{ providerGameId: '402513', gameNumber: 1 }], slotPlace: post(5) });
  });
});

describe('NFL games listed before their teams are known (#3252)', () => {
  const superBowl = postseason2025[12];
  const listedEarly: NflGame = { ...superBowl, home_team: undefined, visitor_team: undefined, status_state: CompetitionStatusState.SCHEDULED };

  it('passes on a Super Bowl listed before its teams with its place and kickoff and no teams, adding no team to the field', () => {
    const detail = toNflPostseasonDetail(Sport.FOOTBALL, 'postseason-event', [...postseason2025.slice(0, 12), listedEarly], field2025, []);
    expect(detail.games?.at(-1)).toEqual({ games: [{ providerGameId: String(superBowl.id), gameNumber: 1 }], slotPlace: post(5), teams: null, scheduledAt: timed(new Date(superBowl.date ?? '')) });
    expect(toNflFieldParticipants(Sport.FOOTBALL, [weekFinal, listedEarly]).map((team) => team.externalId)).toEqual(['25', '27']);
  });

  it('passes on a week\'s game listed before its teams with no teams, and refuses one naming one team only or none once it has started', () => {
    const teamless: NflGame = { ...weekFinal, home_team: undefined, visitor_team: undefined, status_state: CompetitionStatusState.SCHEDULED };
    expect(weekEvent([weekLive, teamless]).games?.at(-1)).toMatchObject({ games: [{ providerGameId: String(weekFinal.id), gameNumber: 1 }], teams: null });
    expect(() => weekEvent([{ ...teamless, home_team: weekFinal.home_team }])).toThrow(`game ${String(weekFinal.id)} has no visitor_team`);
    expect(() => weekEvent([{ ...teamless, status_state: CompetitionStatusState.IN_PROGRESS }])).toThrow(`game ${String(weekFinal.id)} has no home_team; game ${String(weekFinal.id)} has no visitor_team`);
  });
});

describe('NFL game periods (#2476)', () => {
  const [overtime, live, superBowl] = gamesIn('games-periods.json');
  const periodsOf = (game: NflGame) => toGameScoreUpdates([game])[0].periodScores;

  it('gives a final game\'s four quarters, and no overtime where no team scored in one', () => {
    expect(periodsOf(superBowl)).toEqual([
      { kind: 'REGULAR', periodNumber: 1, home: 7, away: 0 },
      { kind: 'REGULAR', periodNumber: 2, home: 17, away: 6 },
      { kind: 'REGULAR', periodNumber: 3, home: 10, away: 7 },
      { kind: 'REGULAR', periodNumber: 4, home: 6, away: 9 },
    ]);
  });

  it('gives a final game\'s overtime total as overtime 1 after its quarters', () => {
    expect(periodsOf(overtime)?.at(-1)).toEqual({ kind: 'OVERTIME', periodNumber: 1, home: 3, away: 0 });
    expect(periodsOf(overtime)).toHaveLength(5);
  });

  it('gives no quarter of a game in play, since the document names no period in play to say which are over', () => {
    expect(toGameScoreUpdates([live])[0]).not.toHaveProperty('periodScores');
  });

  describe('as the live feed sends them: a side that scored nothing in a period is null, not 0', () => {
    const [superBowlLx, overtimeWithNull] = gamesIn('games-2025-recorded-null-periods.json');

    it('reads a final game\'s null quarter as 0, so Super Bowl LX keeps New England\'s three scoreless quarters', () => {
      expect(periodsOf(superBowlLx)).toEqual([
        { kind: 'REGULAR', periodNumber: 1, home: 0, away: 3 },
        { kind: 'REGULAR', periodNumber: 2, home: 0, away: 6 },
        { kind: 'REGULAR', periodNumber: 3, home: 0, away: 3 },
        { kind: 'REGULAR', periodNumber: 4, home: 13, away: 17 },
      ]);
    });

    it('reads a final game\'s null overtime side as 0 where the other side scored in it, so the periods add up to the final score', () => {
      const periods = periodsOf(overtimeWithNull) ?? [];
      expect(periods.at(-1)).toEqual({ kind: 'OVERTIME', periodNumber: 1, home: 3, away: 0 });
      const [update] = toGameScoreUpdates([overtimeWithNull]);
      expect(periods.reduce((sum, period) => sum + period.home, 0)).toBe(update.homeScore);
      expect(periods.reduce((sum, period) => sum + period.away, 0)).toBe(update.awayScore);
    });
  });
});

describe('NFL games and teams as the live feed sends them (recorded, #2797)', () => {
  const recorded = vendorListOf(NFL_GAMES_ENDPOINT.schema).parse(readRecordedResponse('nfl', 'recorded-games-2025-postseason.json')).data;

  it('places the recorded 2025 postseason\'s 13 games in its four rounds, the Super Bowl at the vendor\'s week 5', () => {
    expect(recorded).toHaveLength(13);
    expect(postseasonEvent(recorded).providerSlots.map((play) => play.place)).toEqual([post(1), post(2), post(3), post(5)]);
  });

  it('gives every recorded final periods that add up to its final score, null quarters read as 0, and its two overtime games an overtime period', () => {
    const updates = toGameScoreUpdates(recorded);
    for (const update of updates) {
      const periods = update.periodScores ?? [];
      expect(periods.reduce((sum, period) => sum + period.home, 0)).toBe(update.homeScore);
      expect(periods.reduce((sum, period) => sum + period.away, 0)).toBe(update.awayScore);
    }
    expect(updates.filter((update) => update.periodScores?.some((period) => period.kind === 'OVERTIME'))).toHaveLength(2);
  });

  it('reads all 32 recorded teams as participants, each under its feed id', () => {
    const teams = nflTeamListSchema.parse(readRecordedResponse('nfl', 'recorded-teams.json')).data;
    expect(teams.map((team) => toNflTeamParticipant(Sport.FOOTBALL, team, BALLDONTLIE_PATHS.nfl.teams).externalId)).toHaveLength(32);
  });
});
