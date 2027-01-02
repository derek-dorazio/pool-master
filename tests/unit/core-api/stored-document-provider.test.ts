import type { ProviderDocumentScope, StoredProviderDocument } from '@poolmaster/shared/db';
import {
  EventGrouping,
  ProviderCode,
  ProviderSeasonType,
  ProviderWebhookEventSet,
  SlotProviderMatchType,
  Sport,
  type ProviderEventScope,
  type ProviderLeagueRow,
  type ProviderLeagueWithProvider,
  type ProviderPlace,
  StartPrecision,
} from '@poolmaster/shared/domain';
import type { ProviderDocumentWire } from '@poolmaster/shared/dto';
import {
  StoredDocumentProvider,
} from '../../../packages/core-api/src/modules/ingestion/adapters/stored-documents/stored-document-provider';
import { ProviderLeagueUnknownError } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import {
  boxScoresDocumentWire,
  DOCUMENT_LEAGUE_CODE,
  DOCUMENT_SEASON_ID,
  eventsDocumentWire,
  fieldDocumentWire,
  rosterDocumentWire,
  scoresDocumentWire,
  seasonSlateWire,
} from '../../support/provider-documents';
import { poolmasterTestProvider, POOLMASTER_TEST_PROVIDER_ID, providerRowOf } from '../../support/balldontlie-provider-rows';
import { allRead } from '../../support/feed-rows';

// The provider whose reads return loaded documents (#3282): each read answers from the newest
// document of its scope, and a read with nothing loaded fails instead of answering "none".

const LEAGUE: ProviderLeagueRow = {
  id: '00000000-0000-4000-8000-00000000aa01',
  providerId: POOLMASTER_TEST_PROVIDER_ID,
  code: DOCUMENT_LEAGUE_CODE,
  name: 'Harbor Tour',
  sport: Sport.GOLF,
  pollRankCount: null,
  webhookEventSet: ProviderWebhookEventSet.NONE,
  quietAfterMinutes: 90,
  typicalGameMinutes: 150,
  statCorrectionHours: 120,
  isEnabled: true,
  listsPlayers: true,
};
/** The league with its provider's row, as every read is handed them (#3383). */
const HARBOR_TOUR: ProviderLeagueWithProvider = { provider: providerRowOf(poolmasterTestProvider()), league: LEAGUE };
/** The same league switched off, as a read that found it so hands it. */
const SWITCHED_OFF: ProviderLeagueWithProvider = { ...HARBOR_TOUR, league: { ...LEAGUE, isEnabled: false } };

const ROUND_ONE: ProviderPlace = { matchType: SlotProviderMatchType.SEASON_PLACE, seasonType: ProviderSeasonType.POSTSEASON, place: 1 };
const ROUND_TWO: ProviderPlace = { matchType: SlotProviderMatchType.SEASON_PLACE, seasonType: ProviderSeasonType.POSTSEASON, place: 2 };

function scope(overrides: Partial<ProviderEventScope> = {}): ProviderEventScope {
  return {
    providerLeague: HARBOR_TOUR,
    providerSeasonId: DOCUMENT_SEASON_ID,
    slotPlaces: [],
    seasonTypes: [],
    weeks: [],
    windows: [],
    eventGrouping: EventGrouping.ONE_EVENT,
    dateWindow: null, gameExternalIds: [],
    ...overrides,
  };
}

const keyOf = (scope: ProviderDocumentScope) => `${scope.syncKind}:${'providerSeasonId' in scope ? scope.providerSeasonId : scope.eventReadId}`;

/** The adapter over the documents given, each the newest of its own scope. */
function providerOver(documents: readonly ProviderDocumentWire[], stored: Partial<StoredProviderDocument> = {}) {
  const byScope = new Map(documents.map((document) => [
    `${document.kind}:${'providerSeasonId' in document ? document.providerSeasonId : document.eventReadId}`,
    document,
  ]));
  const findNewest = jest.fn((_leagueIds: readonly string[], scope: ProviderDocumentScope): Promise<StoredProviderDocument | null> => {
    const document = byScope.get(keyOf(scope));
    return Promise.resolve(document === undefined ? null : { id: 'doc-1', shapeVersion: document.shapeVersion, document, loadedAt: new Date('2026-01-01T00:00:00.000Z'), ...stored });
  });
  const provider = new StoredDocumentProvider({ providerCode: ProviderCode.POOLMASTER, documents: { findNewest } });
  return { provider, findNewest };
}

/** A slate match of two teams in a place, with one game. */
function slateGame(providerGameId: string, home: string, away: string, slotPlace: ProviderPlace | undefined, at: string) {
  return {
    games: [{ providerGameId, gameNumber: 1 }],
    ...(slotPlace !== undefined && { slotPlace }),
    teams: { homeExternalId: home, awayExternalId: away },
    scheduledAt: { at, precision: 'DATE_TIME' as const },
  };
}

const SLATE_FIELD = fieldDocumentWire({
  eventReadId: DOCUMENT_SEASON_ID,
  event: {
    ...seasonSlateWire(DOCUMENT_SEASON_ID, '2026-01-10T00:00:00.000Z'),
    participants: ['t-1', 't-2', 't-3', 't-4', 't-5', 't-6'].map((externalId) => ({ externalId, name: `Team ${externalId}` })),
    games: [
      slateGame('game-1', 't-1', 't-2', ROUND_ONE, '2026-01-10T18:00:00.000Z'),
      slateGame('game-2', 't-3', 't-4', ROUND_TWO, '2026-01-17T18:00:00.000Z'),
      slateGame('game-3', 't-5', 't-6', undefined, '2026-01-24T18:00:00.000Z'),
    ],
  },
});

const gameScore = (providerGameId: string) => ({ providerGameId, homeTeamExternalId: 'h', awayTeamExternalId: 'a', state: 'FINAL' as const, homeScore: 2, awayScore: 1 });
const SLATE_SCORES = scoresDocumentWire({ scores: { category: 'GAME', games: [gameScore('game-1'), gameScore('game-2'), gameScore('game-3')] } });

describe('StoredDocumentProvider', () => {
  describe('a read with no document loaded for its scope', () => {
    it.each([
      ['the Season\'s events', (provider: StoredDocumentProvider) => provider.getUpcomingEvents(Sport.GOLF, undefined, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID, seasonTypes: [] })],
      ['the league\'s participants', (provider: StoredDocumentProvider) => provider.getLeagueParticipants(Sport.GOLF, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID })],
      ['the Season\'s schedule state', (provider: StoredDocumentProvider) => provider.getSeasonScheduleState(Sport.GOLF, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID })],
      ['the regular-season games', (provider: StoredDocumentProvider) => provider.getRegularSeasonGames(Sport.GOLF, { startsAt: new Date(0), endsAt: new Date() }, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID })],
      ['the roster', (provider: StoredDocumentProvider) => provider.getRoster(Sport.GOLF, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID })],
      ['the box scores', (provider: StoredDocumentProvider) => provider.getBoxScores(Sport.GOLF, { providerLeague: HARBOR_TOUR, eventReadId: 'open-1', providerGameIds: ['game-1'] })],
      ['an event\'s field', (provider: StoredDocumentProvider) => provider.getEventDetails('open-1', scope({ providerSeasonId: null }))],
      ['an event\'s scores', (provider: StoredDocumentProvider) => provider.getLiveScores('open-1', scope({ providerSeasonId: null }))],
    ])('fails %s as not loaded, never answering that the provider states none', async (_read, read) => {
      const { provider } = providerOver([]);

      await expect(read(provider)).rejects.toMatchObject({ name: 'ProviderDocumentNotLoadedError' });
    });

    it('names the provider, the league and the scope nothing was loaded for', async () => {
      const { provider } = providerOver([]);

      await expect(provider.getRoster(Sport.GOLF, { providerLeague: HARBOR_TOUR, providerSeasonId: '2031' }))
        .rejects.toThrow('No ROSTER document is loaded for PoolMaster Harbor Tour Season 2031.');
    });
  });

  it('asks for the newest document of the league and scope the read names, and of no other', async () => {
    const { provider, findNewest } = providerOver([rosterDocumentWire()]);

    await provider.getRoster(Sport.GOLF, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID });

    expect(findNewest.mock.calls).toEqual([[[LEAGUE.id], { syncKind: 'ROSTER', providerSeasonId: DOCUMENT_SEASON_ID }]]);
  });

  it('answers the Season\'s events with the provider, the sport and the code of their provider league, dates decoded', async () => {
    const { provider } = providerOver([eventsDocumentWire()]);

    const events = (await provider.getUpcomingEvents(Sport.GOLF, undefined, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID, seasonTypes: [] })).rows;

    expect(events).toEqual([{ idKind: 'EVENT', externalId: 'open-1', name: 'The Open', providerCode: ProviderCode.POOLMASTER, sport: Sport.GOLF, providerLeagueCode: DOCUMENT_LEAGUE_CODE, startDate: new Date('2026-07-16T00:00:00.000Z'), end: { at: new Date('2026-07-19T00:00:00.000Z'), precision: StartPrecision.DATE_TIME }, providerSlots: [] }]);
  });

  it('answers no league participants and no regular-season games when the EVENTS document was loaded without them', async () => {
    const { provider } = providerOver([eventsDocumentWire()]);
    const options = { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID };

    await expect(provider.getLeagueParticipants(Sport.GOLF, options)).resolves.toEqual(allRead([]));
    await expect(provider.getRegularSeasonGames(Sport.GOLF, { startsAt: new Date(0), endsAt: new Date('2030-01-01T00:00:00.000Z') }, options)).resolves.toEqual(allRead([]));
  });

  it('answers whether the Season\'s events are its whole schedule as its EVENTS document states it, and null when the document does not say (#2644)', async () => {
    const options = { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID };
    const states = await Promise.all([eventsDocumentWire(), eventsDocumentWire({ scheduleState: 'COMPLETE' }), eventsDocumentWire({ scheduleState: 'INCOMPLETE' })]
      .map((document) => providerOver([document]).provider.getSeasonScheduleState(Sport.GOLF, options)));

    expect(states).toEqual([null, 'COMPLETE', 'INCOMPLETE']);
  });

  describe('a Season\'s week polls (#2165)', () => {
    const week = (place: number): ProviderPlace => ({ matchType: SlotProviderMatchType.SEASON_PLACE, seasonType: ProviderSeasonType.WHOLE_SEASON, place });
    const options = { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID };

    it('answers each week asked for with its poll as the EVENTS document states it, and a week the document leaves out as not yet published', async () => {
      const { provider } = providerOver([eventsDocumentWire({ weekPolls: [{ place: week(6), ranks: [{ teamExternalId: 't-1', rank: 1 }, { teamExternalId: 't-2', rank: 2 }] }] })]);

      const polls = await provider.getWeekPolls(Sport.GOLF, [week(6), week(7)], options);

      expect(polls).toEqual([
        { place: week(6), published: true, ranks: [{ externalId: 't-1', rank: 1 }, { externalId: 't-2', rank: 2 }] },
        { place: week(7), published: false },
      ]);
    });

    it('answers every week as not yet published when the EVENTS document was loaded without polls', async () => {
      const { provider } = providerOver([eventsDocumentWire()]);

      await expect(provider.getWeekPolls(Sport.GOLF, [week(1)], options)).resolves.toEqual([{ place: week(1), published: false }]);
    });

    it('fails the read as not loaded when no EVENTS document is loaded, never answering that no poll is published', async () => {
      const { provider } = providerOver([]);

      await expect(provider.getWeekPolls(Sport.GOLF, [week(1)], options)).rejects.toMatchObject({ name: 'ProviderDocumentNotLoadedError' });
    });
  });

  it('answers the regular-season games starting in the span asked for, its end excluded', async () => {
    const game = (providerGameId: string, startsAt: string) => ({ providerGameId, startsAt, startsAtPrecision: StartPrecision.DATE_TIME, completed: false, teams: ['t-1', 't-2'] as const });
    const { provider } = providerOver([eventsDocumentWire({ regularSeasonGames: [game('before', '2026-09-20T23:59:59.000Z'), game('first', '2026-09-21T00:00:00.000Z'), game('end', '2026-09-28T00:00:00.000Z')] })]);

    const games = (await provider.getRegularSeasonGames(Sport.GOLF, { startsAt: new Date('2026-09-21T00:00:00.000Z'), endsAt: new Date('2026-09-28T00:00:00.000Z') }, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID })).rows;

    expect(games.map((each) => each.providerGameId)).toEqual(['first']);
  });

  it('answers an own event whole from the FIELD document loaded for its id', async () => {
    const { provider, findNewest } = providerOver([fieldDocumentWire()]);

    const detail = await provider.getEventDetails('open-1', scope({ providerSeasonId: null }));

    expect(detail?.participants.map((participant) => [participant.externalId, participant.providerCode, participant.sport])).toEqual([['g-1', ProviderCode.POOLMASTER, Sport.GOLF], ['g-2', ProviderCode.POOLMASTER, Sport.GOLF]]);
    expect(findNewest.mock.calls).toEqual([[[LEAGUE.id], { syncKind: 'FIELD', eventReadId: 'open-1' }]]);
  });

  it('answers an event of a Season\'s document the games its slots place and the teams those games name, and no other event\'s', async () => {
    const { provider } = providerOver([SLATE_FIELD]);

    const detail = await provider.getEventDetails(DOCUMENT_SEASON_ID, scope({ slotPlaces: [{ seasonSlotId: 'slot-1', place: ROUND_ONE }] }));

    expect(detail?.games?.map((game) => game.games[0].providerGameId)).toEqual(['game-1']);
    expect(detail?.participants.map((participant) => participant.externalId)).toEqual(['t-1', 't-2']);
  });

  it('gives an event the game no place names when it starts in the span of its date windows', async () => {
    const { provider } = providerOver([SLATE_FIELD]);
    const span = { startsAt: new Date('2026-01-24T00:00:00.000Z'), endsAt: new Date('2026-01-25T00:00:00.000Z') };

    const detail = await provider.getEventDetails(DOCUMENT_SEASON_ID, scope({ slotPlaces: [{ seasonSlotId: 'slot-2', place: ROUND_TWO }], dateWindow: { span } }));

    expect(detail?.games?.map((game) => game.games[0].providerGameId)).toEqual(['game-2', 'game-3']);
  });

  it('gives a week event the games starting in its calendar weeks', async () => {
    const { provider } = providerOver([SLATE_FIELD]);
    const week = { weekNumber: 2, startsAt: new Date('2026-01-12T00:00:00.000Z'), endsAt: new Date('2026-01-19T00:00:00.000Z') };

    const detail = await provider.getEventDetails(DOCUMENT_SEASON_ID, scope({ weeks: [{ seasonSlotId: 'slot-1', week }] }));

    expect(detail?.games?.map((game) => game.games[0].providerGameId)).toEqual(['game-2']);
  });

  it('answers no event, and so writes none, when the Season\'s document has no game in the event\'s places', async () => {
    const { provider } = providerOver([SLATE_FIELD]);
    const elsewhere: ProviderPlace = { matchType: SlotProviderMatchType.SEASON_PLACE, seasonType: ProviderSeasonType.POSTSEASON, place: 9 };

    await expect(provider.getEventDetails(DOCUMENT_SEASON_ID, scope({ slotPlaces: [{ seasonSlotId: 'slot-9', place: elsewhere }] }))).resolves.toBeNull();
  });

  it('cuts a Season\'s game scores to the games the event\'s own Games hold an id for, its FIELD document naming the Season, not one event (#3288)', async () => {
    const { provider, findNewest } = providerOver([SLATE_FIELD, SLATE_SCORES]);

    const scores = await provider.getLiveScores(DOCUMENT_SEASON_ID, scope({ gameExternalIds: ['game-2'] }));

    expect(scores.category === 'GAME' ? scores.games.map((game) => game.providerGameId) : null).toEqual(['game-2']);
    expect(findNewest.mock.calls.map(([, scoped]) => scoped.syncKind)).toEqual(['SCORES', 'FIELD']);
  });

  it('cuts a Season\'s game scores the same way while no FIELD document is loaded for its id', async () => {
    const { provider } = providerOver([SLATE_SCORES]);

    const scores = await provider.getLiveScores(DOCUMENT_SEASON_ID, scope({ gameExternalIds: ['game-2'] }));

    expect(scores.category === 'GAME' ? scores.games.map((game) => game.providerGameId) : null).toEqual(['game-2']);
  });

  it('answers no game of a Season\'s scores to an event none of whose Games holds an id for one, rather than another event\'s', async () => {
    const { provider } = providerOver([SLATE_SCORES]);

    const scores = await provider.getLiveScores(DOCUMENT_SEASON_ID, scope({ gameExternalIds: [] }));

    expect(scores).toEqual({ category: 'GAME', games: [], unreadGames: [] });
  });

  it('answers a field event\'s scores as loaded, reading no FIELD document for them', async () => {
    const golf = scoresDocumentWire({ eventReadId: 'open-1', scores: { category: 'GOLF', externalEventId: 'open-1', rounds: [] } });
    const { provider, findNewest } = providerOver([golf]);

    await expect(provider.getLiveScores('open-1', scope({ providerSeasonId: null }))).resolves.toEqual({ category: 'GOLF', notStartedExternalIds: [], failedRows: [], externalEventId: 'open-1', rounds: [] });
    expect(findNewest).toHaveBeenCalledTimes(1);
  });

  it('answers every game of the scores of an event its FIELD document names whole, one no Game holds yet included, so the score writer places a series\' or a round\'s next game by its teams (#3290)', async () => {
    const own = scoresDocumentWire({ eventReadId: 'open-1', scores: { category: 'GAME', games: [gameScore('game-1'), gameScore('game-2')] } });
    const { provider } = providerOver([fieldDocumentWire(), own]);

    const scores = await provider.getLiveScores('open-1', scope({ providerSeasonId: null, gameExternalIds: ['game-1'] }));

    expect(scores.category === 'GAME' ? scores.games.map((game) => game.providerGameId) : null).toEqual(['game-1', 'game-2']);
  });

  it('gives an event that is its whole Season every game of the Season\'s document, and every game\'s score its Games hold', async () => {
    const { provider } = providerOver([SLATE_FIELD, SLATE_SCORES]);

    const detail = await provider.getEventDetails(DOCUMENT_SEASON_ID, scope());
    const scores = await provider.getLiveScores(DOCUMENT_SEASON_ID, scope({ gameExternalIds: ['game-1', 'game-2', 'game-3'] }));

    expect(detail?.games?.map((game) => game.games[0].providerGameId)).toEqual(['game-1', 'game-2', 'game-3']);
    expect(scores.category === 'GAME' ? scores.games.map((game) => game.providerGameId) : null).toEqual(['game-1', 'game-2', 'game-3']);
  });

  it('answers only the Season\'s events starting in the date range asked for, both ends included', async () => {
    const { provider } = providerOver([eventsDocumentWire()]);
    const options = { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID, seasonTypes: [] };
    const start = new Date('2026-07-16T00:00:00.000Z');

    const within = (await provider.getUpcomingEvents(Sport.GOLF, { from: start, to: start }, options)).rows;
    const after = (await provider.getUpcomingEvents(Sport.GOLF, { from: new Date('2026-07-17T00:00:00.000Z'), to: new Date('2026-12-31T00:00:00.000Z') }, options)).rows;

    expect(within.map((event) => event.externalId)).toEqual(['open-1']);
    expect(after).toEqual([]);
  });

  it('answers no detail, fails the scores read and reads no document for an event with no scope or one whose league is switched off', async () => {
    const { provider, findNewest } = providerOver([fieldDocumentWire(), SLATE_SCORES]);
    const elsewhere = scope({ providerLeague: SWITCHED_OFF });

    await expect(provider.getEventDetails('open-1', null)).resolves.toBeNull();
    await expect(provider.getEventDetails('open-1', elsewhere)).resolves.toBeNull();
    await expect(provider.getLiveScores('open-1', null)).rejects.toThrow('Loaded documents read no enabled league with an event open-1.');
    await expect(provider.getLiveScores('open-1', elsewhere)).rejects.toThrow('Loaded documents read no enabled league with an event open-1.');
    expect(findNewest).not.toHaveBeenCalled();
  });

  it('fails a Season read that names no Season, reading no document', async () => {
    const { provider, findNewest } = providerOver([rosterDocumentWire()]);

    await expect(provider.getRoster(Sport.GOLF, { providerLeague: HARBOR_TOUR })).rejects.toThrow('PoolMaster reads Harbor Tour by Season, and none was named.');
    expect(findNewest).not.toHaveBeenCalled();
  });

  it('answers the box score lines of the games asked for, and reads nothing when none is asked for', async () => {
    const line = (providerGameId: string) => ({ providerGameId, playerExternalId: 'p-1', playerName: null, teamExternalId: null, stats: [] });
    const { provider, findNewest } = providerOver([boxScoresDocumentWire({ lines: [line('game-1'), line('game-2')] })]);

    await expect(provider.getBoxScores(Sport.GOLF, { providerLeague: HARBOR_TOUR, eventReadId: DOCUMENT_SEASON_ID, providerGameIds: [] })).resolves.toEqual(allRead([]));
    expect(findNewest).not.toHaveBeenCalled();
    const { rows: lines } = await provider.getBoxScores(Sport.GOLF, { providerLeague: HARBOR_TOUR, eventReadId: DOCUMENT_SEASON_ID, providerGameIds: ['game-2'] });
    expect(lines.map((each) => each.providerGameId)).toEqual(['game-2']);
  });

  it('fails a read of a document stored in another shape version, naming the document and both versions', async () => {
    const { provider } = providerOver([rosterDocumentWire()], { id: 'doc-7', shapeVersion: 0 });

    const read = provider.getRoster(Sport.GOLF, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID });

    await expect(read).rejects.toMatchObject({ name: 'ProviderDocumentUnreadableError' });
    await expect(read).rejects.toThrow('Provider document doc-7 cannot be read: it was loaded in shape version 0 and ROSTER documents are now version 1. Load it again in the current shape.');
  });

  it('fails a read of a stored document that no longer fits its kind\'s shape, naming what does not fit', async () => {
    const { provider } = providerOver([rosterDocumentWire()], { document: { ...rosterDocumentWire(), players: [{ externalId: 'p-1' }] } });

    await expect(provider.getRoster(Sport.GOLF, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID })).rejects.toThrow(/Provider document doc-1 cannot be read: players\.0\.name/);
  });

  it('fails a read that finds a document of another kind stored under its scope', async () => {
    const { provider } = providerOver([rosterDocumentWire()], { document: eventsDocumentWire() });

    await expect(provider.getRoster(Sport.GOLF, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID })).rejects.toThrow('it is a EVENTS document stored as ROSTER');
  });

  it('refuses a league that is switched off, and a read for another sport than the league\'s, reading nothing', async () => {
    const { provider, findNewest } = providerOver([rosterDocumentWire()]);

    await expect(provider.getRoster(Sport.GOLF, { providerLeague: SWITCHED_OFF, providerSeasonId: DOCUMENT_SEASON_ID })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    await expect(provider.getRoster(Sport.FOOTBALL, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    expect(findNewest).not.toHaveBeenCalled();
  });

  it('holds no league row: each read works for the league it is handed, so one made after the adapter was built reads at once', async () => {
    const { provider, findNewest } = providerOver([rosterDocumentWire()]);
    const madeLater: ProviderLeagueWithProvider = { ...HARBOR_TOUR, league: { ...LEAGUE, id: '00000000-0000-4000-8000-00000000aa02', code: 'made-later', name: 'Made Later' } };

    await expect(provider.getRoster(Sport.GOLF, { providerLeague: HARBOR_TOUR, providerSeasonId: DOCUMENT_SEASON_ID })).resolves.toMatchObject({ rows: [expect.anything()], failedRows: [] });
    await expect(provider.getRoster(Sport.GOLF, { providerLeague: madeLater, providerSeasonId: DOCUMENT_SEASON_ID })).resolves.toMatchObject({ rows: [expect.anything()], failedRows: [] });

    expect(findNewest.mock.calls.map(([leagueIds]) => leagueIds)).toEqual([[LEAGUE.id], [madeLater.league.id]]);
    expect(provider.hasReaderFor()).toBe(true);
  });
});
