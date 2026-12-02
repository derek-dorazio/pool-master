import { describe, expect, it } from '@jest/globals';
import { ProviderGameState, Sport } from '@poolmaster/shared/domain';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import {
  parsePlayoffsScope,
  playoffsScopeId,
  toPlayoffsEvent,
  toPlayoffsEvents,
  toPlayoffsFieldParticipants,
  toPlayoffsGameScoreUpdates,
  toPlayInGames,
  type PlayoffGame,
  type PlayoffsLeague,
  type PlayoffTeam,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/series-playoffs';

// The league-neutral half of a series playoffs (#1496, #1545), on a made-up four-team league
// whose final is a best of three, so a whole bracket fits in a few games.
const LEAGUE: PlayoffsLeague = {
  key: 'tst',
  sport: Sport.BASKETBALL,
  eventName: 'Test Playoffs',
  rounds: [
    { name: 'Test Semifinals', seriesLength: 3, seriesCount: 2 },
    { name: 'Test Final', seriesLength: 3, seriesCount: 1 },
  ],
  playoffYearOffset: 1,
};

const team = (id: number): PlayoffTeam => ({ id, name: `Team ${String(id)}`, abbreviation: `T${String(id)}` });

let nextId = 1;
function game(day: number, home: number, away: number, homeScore: number | null, awayScore: number | null, state: CompetitionStatusState = CompetitionStatusState.FINAL, season = 2025): PlayoffGame {
  return { id: nextId++, season, postseason: true, start: Date.UTC(2026, 3, day), home: team(home), away: team(away), state, homeScore, awayScore };
}

/** Semifinals 1 v 4 and 2 v 3, each won 2-0 by the home side, then the final 1 v 2. */
function semifinals(): PlayoffGame[] {
  return [game(1, 1, 4, 100, 90), game(2, 2, 3, 99, 98), game(3, 4, 1, 80, 95), game(4, 3, 2, 70, 71)];
}

describe('series playoffs scopes', () => {
  it('names a season\'s postseason by the league\'s key and reads the season back, refusing another league\'s or an unrelated id', () => {
    expect(playoffsScopeId(LEAGUE, 2025)).toBe('tst-2025-postseason');
    expect(parsePlayoffsScope(LEAGUE, 'tst-2025-postseason')).toBe(2025);
    expect(parsePlayoffsScope(LEAGUE, 'nba-2025-postseason')).toBeNull();
    expect(parsePlayoffsScope(LEAGUE, 'tst-2025-week-3')).toBeNull();
  });
});

describe('toPlayoffsEvent', () => {
  it('spans the games, from the first to the last', () => {
    const event = toPlayoffsEvent(LEAGUE, 2025, { series: [...semifinals(), game(9, 1, 2, null, null, CompetitionStatusState.SCHEDULED)], playIn: [] });

    expect(event).toMatchObject({
      externalId: 'tst-2025-postseason',
      sport: Sport.BASKETBALL,
      name: 'Test Playoffs',
      startDate: new Date(Date.UTC(2026, 3, 1)),
      endDate: new Date(Date.UTC(2026, 3, 9)),
    });
  });

});

describe('toPlayoffsEvents', () => {
  it('makes one event per season, earliest first', () => {
    const events = toPlayoffsEvents(LEAGUE, {
      series: [game(1, 1, 4, null, null, CompetitionStatusState.SCHEDULED, 2026), ...semifinals()]
        .map((each, index) => (index === 0 ? { ...each, start: Date.UTC(2027, 3, 1) } : each)),
      playIn: [],
    });

    expect(events.map((event) => event.externalId)).toEqual(['tst-2025-postseason', 'tst-2026-postseason']);
  });
});

describe('toPlayoffsFieldParticipants', () => {
  it('lists each team once, by the feed\'s raw id, keeping its facts', () => {
    const participants = toPlayoffsFieldParticipants(LEAGUE, semifinals());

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
  const playIn = () => [{ ...game(0, 1, 2, 101, 99), postseason: false }, { ...game(0, 3, 4, 88, 92), postseason: false }];

  it('places each play-in game as a single game by the play-in code, never in a series', () => {
    const games = playIn();

    expect(toPlayInGames(games)).toEqual(games.map((each) => ({
      games: [{ providerGameId: String(each.id), gameNumber: 1 }],
      slotCode: 'PLAYIN',
      homeTeamExternalId: String(each.home.id),
      awayTeamExternalId: String(each.away.id),
      scheduledAt: new Date(each.start),
    })));
  });

  it('starts the event with the play-in and lists it as one coded place holding its games, the series still placed by their teams', () => {
    const games = playIn();
    const event = toPlayoffsEvent(LEAGUE, 2025, { series: semifinals(), playIn: games });

    expect(event.startDate).toEqual(new Date(Date.UTC(2026, 3, 0)));
    expect(event.providerSlots[0]).toEqual({ code: 'PLAYIN', startsAt: new Date(Date.UTC(2026, 3, 0)), endsAt: new Date(Date.UTC(2026, 3, 0)), gameIds: games.map((each) => String(each.id)) });
    expect(event.providerSlots.slice(1).every((play) => play.code === null)).toBe(true);
  });

  it('numbers a play-in game 1 and leaves it out of the series count of two teams who meet again', () => {
    const [final] = semifinals();
    const rematch = game(10, 1, 2, 90, 80);
    const games = playIn();

    const updates = toPlayoffsGameScoreUpdates({ series: [final, rematch], playIn: games });

    expect(updates.map((update) => [update.providerGameId, update.gameNumber])).toEqual([
      [String(games[0].id), 1], [String(games[1].id), 1], [String(final.id), 1], [String(rematch.id), 1],
    ]);
  });

  it('makes a season\'s event from its play-in alone while no series game is listed yet', () => {
    const games = playIn();

    const events = toPlayoffsEvents(LEAGUE, { series: [], playIn: games });

    expect(events.map((event) => [event.externalId, event.providerSlots.map((play) => play.code)])).toEqual([[`${LEAGUE.key}-2025-postseason`, ['PLAYIN']]]);
  });

  it('lists no play-in place for a league whose feed sends no play-in', () => {
    expect(toPlayoffsEvent(LEAGUE, 2025, { series: semifinals(), playIn: [] }).providerSlots.some((play) => play.code !== null)).toBe(false);
  });
});
