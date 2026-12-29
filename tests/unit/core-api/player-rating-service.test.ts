/**
 * The player rating job (#2028) over a fake rating store: which Games make each player's window,
 * how a short or missing history counts, which ratings are written, and the findings and scoring
 * follow-ups a run leaves. The reads themselves, and their count, are proved against Postgres in
 * player-ratings.integration.ts.
 */
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import type { RatingGameScores, RatingPlayerSide, RatingWrite } from '@poolmaster/shared/db';
import { BackgroundJobType, ProviderCode, ProviderSyncFindingKind, ProviderSyncStart, ProviderSyncFindingSeverity, type BackgroundJobRequest, type ProviderSyncFindingRaise } from '@poolmaster/shared/domain';
import { PlayerRatingService, type PlayerRatingServiceDeps } from '../../../packages/core-api/src/modules/player-ratings/player-rating-service';
import type { BoxScoreProvider, RatingFacts, RatingLeague, RatingRosterRow, RatingWeekSlot, RatingWindowGame } from '../../../packages/core-api/src/modules/player-ratings/rating-facts-reader';
import { testDomainEvents } from '../../support/domain-events';


const NOW = new Date('2027-01-10T12:00:00.000Z');
const LEAGUE: RatingLeague = {
  sportLeagueId: 'league-1',
  currentSeasonId: 'season-1',
  ratingProfile: { gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 },
  platformScoringProfileId: 'composite-1',
};

const rosterRow = (participantId: string, teamId: string, overrides: Partial<RatingRosterRow> = {}): RatingRosterRow => ({
  rosterRowId: `row-${participantId}`, participantId, teamId, baselineRating: 10, rating: null, ratingAsOfSeasonSlotId: null, ...overrides,
});
const sideOf = (teamId: string) => `side-${teamId}`;
const game = (id: string, teams: string[], sportEventId = 'event-1'): RatingWindowGame => ({
  sportEventRoundMatchGameId: id,
  sportEventId,
  sides: teams.map((teamId) => ({ sportEventRoundMatchSideId: sideOf(teamId), teamId })),
});

/** A rating store over the given league, roster, Games newest first, and each Game's state. */
function ratingStore(input: {
  league?: RatingLeague | null;
  /** Where the league's box scores come from; a provider the clock starts unless a test says otherwise. */
  boxScoreProvider?: BoxScoreProvider | null;
  roster?: RatingRosterRow[];
  games?: RatingWindowGame[];
  /** Each scored Game's players' scores. */
  scored?: Record<string, Record<string, number>>;
  /** Games with stat rows but no scores under the composite. */
  statsOnly?: string[];
  /**
   * The team each player's stat rows are on, by Game; by default every scored player of a Game
   * played for their roster team.
   */
  played?: Record<string, Record<string, string>>;
  /** The league's eventless calendar-week slots, as the store reads them. */
  weekSlots?: RatingWeekSlot[];
}) {
  const written: { writes: readonly RatingWrite[]; ratingAsOfSeasonSlotId: string | null; ratedAt: Date; jobs: readonly BackgroundJobRequest[] }[] = [];
  const scoresAsked: string[][] = [];
  const scored = input.scored ?? {};
  const teamByPlayer = new Map((input.roster ?? []).map((row) => [row.participantId, row.teamId]));
  const played = input.played ?? Object.fromEntries(Object.entries(scored).map(([gameId, players]) => [
    gameId,
    Object.fromEntries(Object.keys(players).flatMap((participantId) => {
      const teamId = teamByPlayer.get(participantId);
      return teamId === undefined ? [] : [[participantId, teamId]];
    })),
  ]));
  // Every Game with a box score has a line for an unrostered player on its first side, so it has stat rows whoever played.
  const gamesWithStats = (input.games ?? []).filter((each) => each.sportEventRoundMatchGameId in scored || (input.statsOnly ?? []).includes(each.sportEventRoundMatchGameId));
  const playerSides: RatingPlayerSide[] = [
    ...gamesWithStats.flatMap((each) => each.sides.slice(0, 1).map((side) => ({ sportEventRoundMatchGameId: each.sportEventRoundMatchGameId, participantId: 'unrostered', sportEventRoundMatchSideId: side.sportEventRoundMatchSideId }))),
    ...Object.entries(played).flatMap(([gameId, players]) => Object.entries(players).map(([participantId, teamId]) => ({
      sportEventRoundMatchGameId: gameId, participantId, sportEventRoundMatchSideId: sideOf(teamId),
    }))),
  ];
  const facts: RatingFacts = {
    findLeague: async () => (input.league === undefined ? LEAGUE : input.league),
    findBoxScoreProvider: async () => (input.boxScoreProvider === undefined ? { providerCode: ProviderCode.BALLDONTLIE, syncStart: ProviderSyncStart.SCHEDULED } : input.boxScoreProvider),
    findAsOfSeasonSlotId: async () => 'slot-5',
    findRosterRows: async () => input.roster ?? [],
    findWindowGames: async () => ({ games: input.games ?? [], playerSides }),
    findGameScores: async (gameIds): Promise<RatingGameScores> => {
      scoresAsked.push([...gameIds]);
      return {
        gameIdsScored: new Set(Object.keys(scored)),
        scoreByGameAndPlayer: new Map(Object.entries(scored).map(([gameId, players]) => [gameId, new Map(Object.entries(players))])),
      };
    },
    findUnfilledWeekSlots: async () => input.weekSlots ?? [],
  };
  const ratings: PlayerRatingServiceDeps['ratings'] = { writeRatings: async (write) => { written.push(write); } };
  const raised: ProviderSyncFindingRaise[] = [];
  const resolved: { kind: string; sportLeagueId: string; exceptParticipantIds: readonly string[] }[] = [];
  const findings = {
    raise: async (raises: readonly ProviderSyncFindingRaise[]) => { raised.push(...raises); },
    resolveOfLeague: async (input: { kind: ProviderSyncFindingKind; sportLeagueId: string; exceptParticipantIds: readonly string[] }) => { resolved.push(input); return 0; },
  };
  const service = calledVia(new PlayerRatingService({ facts, ratings, domainEvents: testDomainEvents(), findings, now: () => NOW }), viaJobHandler);
  return { service, written, raised, resolved, scoresAsked };
}

describe('PlayerRatingService.rateLeague when there is nothing to rate', () => {
  it.each([
    ['no such league', null, 'NO_LEAGUE'],
    ['a league with no rating profile', { ...LEAGUE, ratingProfile: null }, 'NO_RATING_PROFILE'],
    ['a league with no current Season', { ...LEAGUE, currentSeasonId: null }, 'NO_CURRENT_SEASON'],
    ['a league with no scoring profile', { ...LEAGUE, platformScoringProfileId: null }, 'NO_SCORING_PROFILE'],
  ] as const)('skips %s, reading nothing more and writing nothing', async (_case, league, skipped) => {
    const store = ratingStore({ league, roster: [rosterRow('p1', 'team-a')] });

    await expect(store.service.rateLeague('league-1')).resolves.toMatchObject({ skipped, playersRated: 0 });
    expect(store.written).toEqual([]);
    expect(store.raised).toEqual([]);
  });
});

describe('PlayerRatingService.rateLeague over a player\'s window', () => {
  it('rates a player on their team\'s latest Games only, counting a Game they missed as 0 and dropping the lowest', async () => {
    const store = ratingStore({
      roster: [rosterRow('p1', 'team-a')],
      games: [game('g5', ['team-a', 'team-x']), game('g4', ['team-a', 'team-y']), game('g3', ['team-a', 'team-x']), game('g2', ['team-a', 'team-y']), game('g1', ['team-a', 'team-x'])],
      scored: { g5: { p1: 10 }, g4: { p1: 20 }, g3: {}, g2: { p1: 30 }, g1: { p1: 40 } },
    });

    await expect(store.service.rateLeague('league-1')).resolves.toEqual({ playersRated: 1, ratingsChanged: 1, teamsMissingHistory: 0, gamesQueuedForScoring: 0 });
    // Window g5..g2 is 10, 20, 0, 30; the 0 is dropped: (10 + 20 + 30) / 3.
    expect(store.written).toEqual([{ writes: [{ rosterRowId: 'row-p1', rating: 20 }], ratingAsOfSeasonSlotId: 'slot-5', ratedAt: NOW, jobs: [expect.objectContaining({ type: BackgroundJobType.BUILD_PLAYER_TIER_SETS, payload: { of: 'RATINGS' as const, sportLeagueId: 'league-1', ratedAsOfSeasonSlotId: 'slot-5', ratedAt: NOW.toISOString() } })] }]);
    expect(store.scoresAsked).toEqual([['g5', 'g4', 'g3', 'g2']]);
  });

  it('fills a short history with the position\'s baseline, and rates a player whose team has played nothing at the baseline', async () => {
    const store = ratingStore({
      roster: [rosterRow('p1', 'team-a'), rosterRow('p2', 'team-b', { baselineRating: 6 })],
      games: [game('g2', ['team-a', 'team-x']), game('g1', ['team-a', 'team-x'])],
      scored: { g2: { p1: 8 }, g1: { p1: 13 } },
    });

    await store.service.rateLeague('league-1');

    // Team A: 8, 13, 10, 10 with the 8 dropped. Team B: four baselines of 6, one dropped.
    expect(store.written[0]?.writes).toEqual([{ rosterRowId: 'row-p1', rating: 11 }, { rosterRowId: 'row-p2', rating: 6 }]);
  });

  it('rates a player traded after Week 10 and rated after Week 12 on their two old-team Games and two new-team Games, not the new team\'s four', async () => {
    const store = ratingStore({
      roster: [rosterRow('traded', 'jets'), rosterRow('jet', 'jets'), rosterRow('bill', 'bills')],
      games: [
        game('jets-12', ['jets', 'team-x']), game('bills-12', ['bills', 'team-y']),
        game('jets-11', ['jets', 'team-x']), game('bills-11', ['bills', 'team-y']),
        game('jets-10', ['jets', 'team-x']), game('bills-10', ['bills', 'team-y']),
        game('jets-9', ['jets', 'team-x']), game('bills-9', ['bills', 'team-y']),
      ],
      scored: {
        'jets-12': { traded: 40, jet: 5 }, 'jets-11': { traded: 30, jet: 5 }, 'jets-10': { jet: 5 }, 'jets-9': { jet: 5 },
        'bills-12': { bill: 5 }, 'bills-11': { bill: 5 }, 'bills-10': { traded: 20, bill: 5 }, 'bills-9': { traded: 10, bill: 5 },
      },
      played: {
        'jets-12': { traded: 'jets', jet: 'jets' }, 'jets-11': { traded: 'jets', jet: 'jets' }, 'jets-10': { jet: 'jets' }, 'jets-9': { jet: 'jets' },
        'bills-12': { bill: 'bills' }, 'bills-11': { bill: 'bills' }, 'bills-10': { traded: 'bills', bill: 'bills' }, 'bills-9': { traded: 'bills', bill: 'bills' },
      },
    });

    await store.service.rateLeague('league-1');

    // 40, 30, 20, 10 with the 10 dropped; the Jets' Weeks 9 and 10 would have counted 0 instead.
    expect(store.written[0]?.writes).toContainEqual({ rosterRowId: 'row-traded', rating: 30 });
  });

  it('counts a Game of the player\'s team inside their span that they missed as 0, and no Game of either team between their last old-team Game and first new-team Game', async () => {
    const store = ratingStore({
      league: { ...LEAGUE, ratingProfile: { gamesCounted: 4, lowestDropped: 0, baselineFillPercent: 100 } },
      roster: [rosterRow('traded', 'jets')],
      games: [
        game('jets-12', ['jets', 'team-x']), game('bills-12', ['bills', 'team-y']),
        game('jets-11', ['jets', 'team-x']), game('bills-11', ['bills', 'team-y']),
        game('bills-10', ['bills', 'team-y']), game('jets-9', ['jets', 'team-x']),
        game('bills-9', ['bills', 'team-y']), game('bills-8', ['bills', 'team-y']), game('bills-7', ['bills', 'team-y']),
      ],
      scored: {
        'jets-12': { traded: 40 }, 'bills-12': {}, 'jets-11': {}, 'bills-11': {}, 'bills-10': { traded: 20 }, 'jets-9': {}, 'bills-9': {}, 'bills-8': { traded: 12 }, 'bills-7': {},
      },
      played: { 'jets-12': { traded: 'jets' }, 'bills-10': { traded: 'bills' }, 'bills-8': { traded: 'bills' } },
    });

    await store.service.rateLeague('league-1');

    // Jets 12, then Bills 10, the missed Bills 9 at 0, and Bills 8: (40 + 20 + 0 + 12) / 4.
    expect(store.scoresAsked).toEqual([['jets-12', 'bills-10', 'bills-9', 'bills-8']]);
    expect(store.written[0]?.writes).toEqual([{ rosterRowId: 'row-traded', rating: 18 }]);
  });

  it('counts a Game with no box score before a player\'s first Game for its team, so the backfill reads it, and drops it once its box score shows they missed it', async () => {
    const games = [game('g3', ['team-a', 'team-x']), game('g2', ['team-a', 'team-y']), game('g1', ['team-a', 'team-x'])];
    const league = { ...LEAGUE, ratingProfile: { gamesCounted: 3, lowestDropped: 0, baselineFillPercent: 100 } };
    const unknown = ratingStore({ league, roster: [rosterRow('p1', 'team-a')], games, scored: { g3: { p1: 9 } } });
    const settled = ratingStore({ league, roster: [rosterRow('p1', 'team-a')], games, scored: { g3: { p1: 9 }, g2: {}, g1: {} } });

    await expect(unknown.service.findMissingWindowGames('league-1')).resolves.toEqual([games[1], games[2]]);
    await settled.service.rateLeague('league-1');

    // Settled: only g3 is theirs; the rest of the window is the baseline of 10: (9 + 10 + 10) / 3.
    expect(settled.scoresAsked).toEqual([['g3']]);
    expect(settled.written[0]?.writes).toEqual([{ rosterRowId: 'row-p1', rating: 9.67 }]);
  });

  it('rates a player with no stat rows on their current team\'s latest Games, each counted 0', async () => {
    const store = ratingStore({
      league: { ...LEAGUE, ratingProfile: { gamesCounted: 2, lowestDropped: 0, baselineFillPercent: 100 } },
      roster: [rosterRow('new', 'team-a'), rosterRow('regular', 'team-a')],
      games: [game('g3', ['team-a', 'team-x']), game('g2', ['team-b', 'team-x']), game('g1', ['team-a', 'team-y'])],
      scored: { g3: { regular: 8 }, g2: {}, g1: { regular: 6 } },
    });

    await store.service.rateLeague('league-1');

    expect(store.scoresAsked).toEqual([['g3', 'g1']]);
    expect(store.written[0]?.writes).toEqual([{ rosterRowId: 'row-new', rating: 0 }, { rosterRowId: 'row-regular', rating: 7 }]);
  });

  it('writes only the ratings that changed, and a rating whose slot moved on even when its value did not', async () => {
    const store = ratingStore({
      roster: [
        rosterRow('same', 'team-b', { rating: 10, ratingAsOfSeasonSlotId: 'slot-5' }),
        rosterRow('older', 'team-b', { rating: 10, ratingAsOfSeasonSlotId: 'slot-4' }),
        rosterRow('moved', 'team-b', { rating: 7, ratingAsOfSeasonSlotId: 'slot-5' }),
      ],
    });

    await expect(store.service.rateLeague('league-1')).resolves.toMatchObject({ playersRated: 3, ratingsChanged: 2 });
    expect(store.written[0]?.writes).toEqual([{ rosterRowId: 'row-older', rating: 10 }, { rosterRowId: 'row-moved', rating: 10 }]);
  });
});

describe('PlayerRatingService.rateLeague over Games it can\'t score', () => {
  it('counts a Game with no stats as 0 and raises one warning per team missing history, naming the team as its participant, resolving the rest', async () => {
    const store = ratingStore({
      roster: [rosterRow('p1', 'team-a'), rosterRow('p2', 'team-a'), rosterRow('p3', 'team-b')],
      games: [game('g2', ['team-a', 'team-b']), game('g1', ['team-a', 'team-b'])],
      scored: { g1: { p1: 20, p3: 4 } },
    });

    await expect(store.service.rateLeague('league-1')).resolves.toMatchObject({ teamsMissingHistory: 2 });
    // p1: 0, 20, 10, 10 with the 0 dropped.
    expect(store.written[0]?.writes).toContainEqual({ rosterRowId: 'row-p1', rating: 13.33 });
    expect(store.raised).toEqual(['team-a', 'team-b'].map((team) => ({
      kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: 'league-1',
      sportEventId: null,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      participantId: team,
    })));
    expect(store.resolved).toEqual([{ kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, sportLeagueId: 'league-1', exceptParticipantIds: ['team-a', 'team-b'] }]);
  });

  it('counts a Game with stats but no scores under the composite as 0 and writes its scoring with the ratings, by event, raising nothing', async () => {
    const store = ratingStore({
      roster: [rosterRow('p1', 'team-a')],
      games: [game('g3', ['team-a', 'team-x'], 'event-2'), game('g2', ['team-a', 'team-x'], 'event-2'), game('g1', ['team-a', 'team-x'], 'event-1')],
      scored: { g1: { p1: 12 } },
      statsOnly: ['g3', 'g2'],
    });

    await expect(store.service.rateLeague('league-1')).resolves.toMatchObject({ teamsMissingHistory: 0, gamesQueuedForScoring: 2 });
    expect(store.raised).toEqual([]);
    expect(store.resolved).toEqual([expect.objectContaining({ exceptParticipantIds: [] })]);
    expect(store.written[0]?.jobs).toEqual([expect.objectContaining({
      type: BackgroundJobType.SCORE_GAME_PLAYERS,
      payload: { sportLeagueId: 'league-1', sportEventId: 'event-2', sportEventRoundMatchGameIds: ['g2', 'g3'] },
    }), expect.objectContaining({ type: BackgroundJobType.BUILD_PLAYER_TIER_SETS, payload: expect.objectContaining({ sportLeagueId: 'league-1' }) })]);
  });

  it('writes a backfill of the missing box scores from the league\'s provider with the ratings when a window Game has no stats', async () => {
    const store = ratingStore({ roster: [rosterRow('p1', 'team-a')], games: [game('g2', ['team-a', 'team-x']), game('g1', ['team-a', 'team-x'])], scored: { g1: { p1: 8 } } });

    await store.service.rateLeague('league-1');

    expect(store.written[0]?.jobs).toEqual([expect.objectContaining({
      type: BackgroundJobType.BACKFILL_RATING_BOX_SCORES,
      payload: { sportLeagueId: 'league-1', askedGameIds: [] },
      dedupeKey: `${BackgroundJobType.BACKFILL_RATING_BOX_SCORES}:league-1`,
    }), expect.objectContaining({ type: BackgroundJobType.BUILD_PLAYER_TIER_SETS, payload: expect.objectContaining({ sportLeagueId: 'league-1' }) })]);
  });

  it('writes no backfill when nothing is missing, or when no provider syncs the league', async () => {
    const complete = ratingStore({ roster: [rosterRow('p1', 'team-a')], games: [game('g1', ['team-a', 'team-x'])], scored: { g1: { p1: 8 } } });
    const unsynced = ratingStore({ boxScoreProvider: null, roster: [rosterRow('p1', 'team-a')], games: [game('g1', ['team-a', 'team-x'])] });

    await complete.service.rateLeague('league-1');
    await unsynced.service.rateLeague('league-1');

    // The ratings' one other follow-up, the league's due player sets (#2030), and no backfill.
    expect([complete.written[0]?.jobs, unsynced.written[0]?.jobs].map((jobs) => jobs.map((job) => job.type))).toEqual([[BackgroundJobType.BUILD_PLAYER_TIER_SETS], [BackgroundJobType.BUILD_PLAYER_TIER_SETS]]);
    expect(unsynced.raised).toHaveLength(1);
  });

  it('writes no backfill for a league whose provider\'s syncs start on load, whose box scores come with its loaded documents, and still warns of the missing history', async () => {
    const onLoad = ratingStore({ boxScoreProvider: { providerCode: ProviderCode.POOLMASTER, syncStart: ProviderSyncStart.ON_LOAD }, roster: [rosterRow('p1', 'team-a')], games: [game('g1', ['team-a', 'team-x'])] });

    await onLoad.service.rateLeague('league-1');

    expect(onLoad.written[0]?.jobs.map((job) => job.type)).toEqual([BackgroundJobType.BUILD_PLAYER_TIER_SETS]);
    expect(onLoad.raised).toHaveLength(1);
  });

  it('reads no scores when no rostered team has a Game in the window', async () => {
    const store = ratingStore({ roster: [rosterRow('p1', 'team-a')], games: [game('g1', ['team-x', 'team-y'])] });

    await store.service.rateLeague('league-1');

    expect(store.scoresAsked).toEqual([]);
    expect(store.written[0]?.writes).toEqual([{ rosterRowId: 'row-p1', rating: 10 }]);
  });
});

describe('PlayerRatingService.findMissingWindowGames', () => {
  it('answers each window Game with no stats once, newest first, leaving out Games with stats and Games outside every window', async () => {
    const store = ratingStore({
      league: { ...LEAGUE, ratingProfile: { gamesCounted: 2, lowestDropped: 0, baselineFillPercent: 100 } },
      roster: [rosterRow('p1', 'team-a'), rosterRow('p2', 'team-b')],
      games: [game('g4', ['team-a', 'team-b'], 'event-4'), game('g3', ['team-a', 'team-x'], 'event-3'), game('g2', ['team-b', 'team-x'], 'event-2'), game('g1', ['team-a', 'team-b'], 'event-1')],
      statsOnly: ['g3'],
    });

    await expect(store.service.findMissingWindowGames('league-1')).resolves.toEqual([game('g4', ['team-a', 'team-b'], 'event-4'), game('g2', ['team-b', 'team-x'], 'event-2')]);
  });

  it.each([
    ['no such league', null],
    ['a league with no rating profile', { ...LEAGUE, ratingProfile: null }],
    ['a league with no current Season', { ...LEAGUE, currentSeasonId: null }],
    ['a league with no scoring profile', { ...LEAGUE, platformScoringProfileId: null }],
  ] as const)('answers nothing for %s', async (_case, league) => {
    const store = ratingStore({ league, roster: [rosterRow('p1', 'team-a')], games: [game('g1', ['team-a', 'team-x'])] });

    await expect(store.service.findMissingWindowGames('league-1')).resolves.toEqual([]);
  });
});

describe('PlayerRatingService.windowSlotsNeeded', () => {
  const DAY = 24 * 60 * 60 * 1000;
  /** A week slot whose rule week ends `daysBeforeNow` days before NOW (negative: after it). */
  const weekSlot = (seasonSlotId: string, daysBeforeNow: number, sportLeagueSeasonId = 'season-1'): RatingWeekSlot => ({
    seasonSlotId,
    sportLeagueSeasonId,
    week: { weekNumber: 1, startsAt: new Date(NOW.getTime() - (daysBeforeNow + 7) * DAY), endsAt: new Date(NOW.getTime() - daysBeforeNow * DAY) },
    event: null,
  });
  const fourGames = [game('g4', ['team-a', 'team-x']), game('g3', ['team-a', 'team-y']), game('g2', ['team-a', 'team-x']), game('g1', ['team-a', 'team-y'])];

  it('names every unfilled week slot whose week has ended, newest week first and the previous Season\'s after, while a window is short', async () => {
    const store = ratingStore({
      roster: [rosterRow('p1', 'team-a'), rosterRow('p2', 'team-b')],
      games: fourGames,
      scored: { g4: { p1: 1 }, g3: { p1: 1 }, g2: { p1: 1 }, g1: { p1: 1 } },
      weekSlots: [weekSlot('last-season-week', 200, 'season-0'), weekSlot('week-2', 14), weekSlot('this-week', -3), weekSlot('week-3', 0)],
    });

    // p2's team has played none of the four Games, so their window is empty.
    expect((await store.service.windowSlotsNeeded('league-1')).map((slot) => slot.seasonSlotId)).toEqual(['week-3', 'week-2', 'last-season-week']);
  });

  it('names every ended unfilled week of the two Seasons, and no more, for one row whose window never fills (a rookie on a team with no Games yet), newest first', async () => {
    const twoSeasons = [
      ...Array.from({ length: 20 }, (_, index) => weekSlot(`last-${String(index + 1)}`, 400 - index * 7, 'season-0')),
      ...Array.from({ length: 20 }, (_, index) => weekSlot(`this-${String(index + 1)}`, 140 - index * 7)),
    ];
    const store = ratingStore({ roster: [rosterRow('rookie', 'team-new')], games: fourGames, weekSlots: twoSeasons });

    const named = await store.service.windowSlotsNeeded('league-1');

    // The read gives the current and previous Season's weeks alone, so the list stops there; the events sync takes one a run.
    expect(named.map((slot) => slot.seasonSlotId)).toEqual([...twoSeasons].reverse().map((slot) => slot.seasonSlotId));
  });

  it('names none once every roster row\'s window holds the Games the profile counts', async () => {
    const store = ratingStore({
      roster: [rosterRow('p1', 'team-a')],
      games: fourGames,
      scored: { g4: { p1: 1 }, g3: { p1: 1 }, g2: { p1: 1 }, g1: { p1: 1 } },
      weekSlots: [weekSlot('week-2', 14)],
    });

    await expect(store.service.windowSlotsNeeded('league-1')).resolves.toEqual([]);
  });

  it.each([
    ['no such league', null],
    ['a league with no rating profile', { ...LEAGUE, ratingProfile: null }],
    ['a league with no current Season', { ...LEAGUE, currentSeasonId: null }],
    ['a league with no scoring profile', { ...LEAGUE, platformScoringProfileId: null }],
  ] as const)('names none for %s, which is never rated', async (_case, league) => {
    const store = ratingStore({ league, roster: [rosterRow('p1', 'team-a')], weekSlots: [weekSlot('week-2', 14)] });

    await expect(store.service.windowSlotsNeeded('league-1')).resolves.toEqual([]);
  });
});
