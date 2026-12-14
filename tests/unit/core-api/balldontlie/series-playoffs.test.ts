import { describe, expect, it } from '@jest/globals';
import { ProviderEventIdKind, ProviderGameState, Sport, StartPrecision } from '@poolmaster/shared/domain';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import {
  toPlayoffsEvent,
  toPlayoffsFieldParticipants,
  toPlayoffsGameScoreUpdates,
  toPlayInGames,
  toTeamlessGames,
  type PlayoffGame,
  type PlayoffTeam,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/series-playoffs';
import { playIn } from '../../../support/provider-places';
import { timed } from '../../../support/timed-starts';

// The league-neutral half of a series playoffs (#1496, #1545), on a made-up four-team league
// whose bracket fits in a few games.

const team = (id: number): PlayoffTeam => ({ id, name: `Team ${String(id)}`, abbreviation: `T${String(id)}` });

let nextId = 1;
function game(day: number, home: number, away: number, homeScore: number | null, awayScore: number | null, state: CompetitionStatusState = CompetitionStatusState.FINAL, season = 2025): PlayoffGame {
  return { id: nextId++, season, postseason: true, start: Date.UTC(2026, 3, day), startPrecision: StartPrecision.DATE_TIME, home: team(home), away: team(away), state, homeScore, awayScore };
}

/** Semifinals 1 v 4 and 2 v 3, each won 2-0 by the home side, then the final 1 v 2. */
function semifinals(): PlayoffGame[] {
  return [game(1, 1, 4, 100, 90), game(2, 2, 3, 99, 98), game(3, 4, 1, 80, 95), game(4, 3, 2, 70, 71)];
}

describe('toPlayoffsEvent', () => {
  it('is the Season\'s slate under the Season\'s provider id, spanning the games from the first to the last, and names no event', () => {
    const event = toPlayoffsEvent(Sport.BASKETBALL, '2025', { series: [...semifinals(), game(9, 1, 2, null, null, CompetitionStatusState.SCHEDULED)], playIn: [] });

    expect(event).toMatchObject({
      externalId: '2025',
      idKind: ProviderEventIdKind.SEASON_SLATE,
      sport: Sport.BASKETBALL,
      startDate: new Date(Date.UTC(2026, 3, 1)),
      endDate: new Date(Date.UTC(2026, 3, 9)),
    });
    // A slate names none of our events: its competition does (#2442).
    expect(event).not.toHaveProperty('name');
  });

});

describe('toPlayoffsFieldParticipants', () => {
  it('lists each team once, by the feed\'s raw id, keeping its facts', () => {
    const participants = toPlayoffsFieldParticipants(Sport.BASKETBALL, semifinals());

    expect(participants.map((participant) => participant.externalId)).toEqual(['1', '4', '2', '3']);
    expect(participants[0]).toMatchObject({ name: 'Team 1', sport: Sport.BASKETBALL, abbreviation: 'T1' });
    expect(participants[0]).not.toHaveProperty('status');
  });
});

describe('toPlayoffsGameScoreUpdates', () => {
  it('passes each game\'s teams, state, score and number in its series, holds back the score of a game not under way, and leaves out a game in an unknown state', () => {
    const [final] = semifinals();
    const updates = toPlayoffsGameScoreUpdates({
      series: [
        final,
        game(5, 1, 2, 40, 38, CompetitionStatusState.IN_PROGRESS),
        game(6, 2, 1, 0, 0, CompetitionStatusState.SCHEDULED),
        game(7, 2, 1, 0, 0, CompetitionStatusState.UNKNOWN),
      ],
      playIn: [],
    });

    expect(updates).toEqual([
      { providerGameId: String(final.id), gameNumber: 1, homeTeamExternalId: '1', awayTeamExternalId: '4', state: ProviderGameState.FINAL, homeScore: 100, awayScore: 90 },
      expect.objectContaining({ state: ProviderGameState.IN_PROGRESS, homeScore: 40, awayScore: 38 }),
      expect.objectContaining({ state: ProviderGameState.SCHEDULED, homeScore: null, awayScore: null }),
    ]);
  });
});

describe('a play-in the feed sends apart from the series', () => {
  // Team 1 and team 2 meet in the play-in and again in the final: two matches, never one series.
  const playInGames = () => [{ ...game(0, 1, 2, 101, 99), postseason: false }, { ...game(0, 3, 4, 88, 92), postseason: false }];

  it('places each play-in game as a single game by the play-in code, never in a series', () => {
    const games = playInGames();

    expect(toPlayInGames(games)).toEqual(games.map((each) => ({
      games: [{ providerGameId: String(each.id), gameNumber: 1 }],
      slotPlace: playIn(),
      teams: { homeExternalId: String(each.home.id), awayExternalId: String(each.away.id) },
      scheduledAt: timed(new Date(each.start)),
    })));
  });

  it('starts the event with the play-in and lists it as one coded place holding its games, the series still placed by their teams', () => {
    const games = playInGames();
    const event = toPlayoffsEvent(Sport.BASKETBALL, '2025', { series: semifinals(), playIn: games });

    expect(event.startDate).toEqual(new Date(Date.UTC(2026, 3, 0)));
    expect(event.providerSlots[0]).toEqual({ place: playIn(), startsAt: new Date(Date.UTC(2026, 3, 0)), endsAt: new Date(Date.UTC(2026, 3, 0)), gameIds: games.map((each) => String(each.id)) });
    expect(event.providerSlots.slice(1).every((play) => play.place === null)).toBe(true);
  });

  it('numbers a play-in game 1 and leaves it out of the series count of two teams who meet again', () => {
    const [final] = semifinals();
    const rematch = game(10, 1, 2, 90, 80);
    const games = playInGames();

    const updates = toPlayoffsGameScoreUpdates({ series: [final, rematch], playIn: games });

    expect(updates.map((update) => [update.providerGameId, update.gameNumber])).toEqual([
      [String(games[0].id), 1], [String(games[1].id), 1], [String(final.id), 1], [String(rematch.id), 1],
    ]);
  });

  it('makes a season\'s event from its play-in alone while no series game is listed yet', () => {
    const event = toPlayoffsEvent(Sport.BASKETBALL, '2025', { series: [], playIn: playInGames() });

    expect([event.externalId, event.providerSlots.map((play) => play.place)]).toEqual(['2025', [playIn()]]);
  });

  it('lists no play-in place for a league whose feed sends no play-in', () => {
    expect(toPlayoffsEvent(Sport.BASKETBALL, '2025', { series: semifinals(), playIn: [] }).providerSlots.some((play) => play.place !== null)).toBe(false);
  });
});

describe('games listed before their teams are known (#3252)', () => {
  const teamless = (day: number) => ({ ...game(day, 1, 2, null, null, CompetitionStatusState.SCHEDULED), home: null, away: null });

  it('passes on a play-in game with its play-in place and a series game with no place, each with its kickoff and no teams, and makes no series of them', () => {
    const [playInGame, finalGame] = [teamless(1), teamless(9)];
    expect(toTeamlessGames({ playIn: [playInGame], series: [finalGame] })).toEqual([
      { games: [{ providerGameId: String(playInGame.id), gameNumber: 1 }], slotPlace: playIn(), teams: null, scheduledAt: timed(new Date(playInGame.start)) },
      { games: [{ providerGameId: String(finalGame.id), gameNumber: 1 }], teams: null, scheduledAt: timed(new Date(finalGame.start)) },
    ]);
  });
});
