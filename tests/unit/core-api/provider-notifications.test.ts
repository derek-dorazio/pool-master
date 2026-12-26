import { BackgroundJobType, MatchStatus, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, Sport, type SportLeagueProviderMapping, HomeAway, ProviderSyncStart, type ProviderRowRef } from '@poolmaster/shared/domain';
import type { GameIdScope, ProviderMappedGame, GameNotifiedEventQuery, ProviderIdNotifiedEventQuery, ProviderNotifiedEvent } from '@poolmaster/shared/db';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import {
  PROVIDER_NOTIFICATION_COALESCE_MS,
  PROVIDER_NOTIFICATION_RECONCILE_DELAY_MS,
  ProviderNotificationService,
  type ProviderNotification,
} from '../../../packages/core-api/src/modules/ingestion/provider-notifications';
import { inMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaWebhook } from '../../support/in-memory-background-jobs';
import { fakeLogger } from '../../support/fake-logger';
import { buildEventSyncedLeague } from '../../factories';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';

const NOW = new Date('2026-11-15T18:00:00.000Z');

const nflPeriodEnded: ProviderNotification = {
  providerCode: ProviderCode.BALLDONTLIE,
  sport: Sport.FOOTBALL,
  notificationType: 'nfl.game.period_ended',
  phase: 'PROGRESS',
  subject: 'GAME',
  gameId: '424095',
  providerLeagueCode: 'nfl',
};

const golfRoundStarted: ProviderNotification = {
  providerCode: ProviderCode.BALLDONTLIE,
  sport: Sport.GOLF,
  notificationType: 'pga.tournament.round_started',
  phase: 'START',
  subject: 'EVENT',
  eventId: '1133',
};

const nflGameEnded: ProviderNotification = { ...nflPeriodEnded, notificationType: 'nfl.game.ended', phase: 'END' };

/** PoolMaster's id for every notified event here; the job carries it as its Activity scope. */
const LIVE_EVENT_ID = '7f3c2a10-1b4e-4c55-9a77-3e2f8d0c1a01';

function liveEvent(externalId: string, sport: Sport): ProviderNotifiedEvent {
  return { sportEventId: LIVE_EVENT_ID, sport, providerCode: ProviderCode.BALLDONTLIE, externalId };
}

/** The Game the provider's game id `424095` is mapped to, in the live event. */
const MAPPED_GAME: ProviderMappedGame = {
  externalId: '424095',
  game: {
    id: 'game-1', sportEventId: LIVE_EVENT_ID, sportEventRoundMatchId: 'match-1', sportEventSlotId: 'event-slot-1', gameNumber: 1,
    scheduledDate: null, scheduledDatePrecision: null, locksAt: null, isNeutralSite: false, status: MatchStatus.IN_PROGRESS, completedAt: null,
    movedToGameId: null, lastProviderNotificationAt: null, createdAt: NOW, updatedAt: NOW,
    sides: [{ sideNumber: 1, homeAway: HomeAway.AWAY }, { sideNumber: 2, homeAway: HomeAway.HOME }],
    sideResults: [
      { sportEventRoundMatchSideId: 'match-1-s1', sideNumber: 1, score: 3, position: null, startPosition: null, scoreToPar: null, periodsCompleted: null, status: null, periodScores: [] },
      { sportEventRoundMatchSideId: 'match-1-s2', sideNumber: 2, score: 7, position: null, startPosition: null, scoreToPar: null, periodsCompleted: null, status: null, periodScores: [] },
    ],
  },
};

/** Two synced leagues: the NFL, synced from the provider's `nfl`, and one from another of its leagues. */
const syncedFrom = (providerLeagueCode: string): SportLeagueProviderMapping => ({
  id: `mapping-${providerLeagueCode}`, providerLeagueId: `provider-league-${providerLeagueCode}`, providerLeagueCode, providerLeagueName: providerLeagueCode.toUpperCase(),
  providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', providerRowId: 'provider-bdl', providerIsEnabled: true, providerHasPlayerStats: false, providerLeagueListsPlayers: true, providerSyncStart: ProviderSyncStart.SCHEDULED, providerLeagueStatCorrectionHours: 72,
});
const SYNCED_LEAGUES = [
  buildEventSyncedLeague({ id: 'league-nfl', eventsMapping: syncedFrom('nfl') }),
  buildEventSyncedLeague({ id: 'league-nba', eventsMapping: syncedFrom('nba') }),
];

function setup(
  live: ProviderNotifiedEvent[],
  delays: { coalesceMs?: number; reconcileDelayMs?: number } = {},
  mapped: readonly ProviderMappedGame[] = [MAPPED_GAME],
) {
  const jobs = inMemoryBackgroundJobs(() => NOW);
  const queue = new BackgroundJobQueue({ now: () => new Date(), jobs, currentStart: testCurrentJobStart });
  const findNotifiedEventsByProviderId = jest.fn((_query: ProviderIdNotifiedEventQuery) => Promise.resolve(live));
  const findNotifiedEventsOfGames = jest.fn((_query: GameNotifiedEventQuery) => Promise.resolve(live));
  const recordEventNotification = jest.fn((_sportEventIds: readonly string[], _at: Date) => Promise.resolve());
  const findByProviderExternalIds = jest.fn((_code: string, _scope: GameIdScope, ids: readonly string[]) => Promise.resolve(mapped.filter((each) => each.externalId !== null && ids.includes(each.externalId))));
  const recordGameNotification = jest.fn((_gameIds: readonly string[], _at: Date) => Promise.resolve());
  const raiseOfProvider = jest.fn((_provider: ProviderRowRef, _raises: readonly unknown[]) => Promise.resolve());
  const service = calledVia(new ProviderNotificationService({
    sportEvents: { findNotifiedEventsByProviderId, findNotifiedEventsOfGames },
    games: { findByProviderExternalIds, recordProviderNotification: recordGameNotification, recordEventNotification },
    sportLeagues: { findEventSynced: async () => SYNCED_LEAGUES },
    findings: { raiseOfProvider },
    jobs: queue,
    now: () => NOW,
    ...delays,
    logger: fakeLogger(),
  }), viaWebhook);
  // What the webhook route does with the service's answer (#3152): queue its jobs, answer what it did.
  const receive = async (notification: Parameters<ProviderNotificationService['receive']>[0]) => {
    const { events, jobs: requests } = await service.receive(notification);
    return { events, queued: await queue.enqueueAll(requests) };
  };
  return { jobs, service, receive, findNotifiedEventsByProviderId, findNotifiedEventsOfGames, recordEventNotification, findByProviderExternalIds, recordGameNotification, raiseOfProvider };
}

describe('provider notifications (#1498)', () => {
  it('queues one live-score sync of the event holding the Game the notified game id is mapped to, due a minute out under the event\'s key', async () => {
    const { jobs, receive, findNotifiedEventsOfGames, findByProviderExternalIds } = setup([liveEvent('nfl-2026-week-11', Sport.FOOTBALL)]);

    await expect(receive(nflPeriodEnded)).resolves.toEqual({ events: 1, queued: 1 });

    expect(findByProviderExternalIds).toHaveBeenCalledWith('BALLDONTLIE', { providerLeagueCode: 'nfl' }, ['424095']);
    expect(findNotifiedEventsOfGames).toHaveBeenCalledWith({ providerCode: ProviderCode.BALLDONTLIE, sport: Sport.FOOTBALL, sportEventIds: [LIVE_EVENT_ID] });
    expect(jobs.rows).toEqual([expect.objectContaining({
      type: BackgroundJobType.SYNC_EVENT_SCORES,
      payload: { of: EventSyncOf.OWN_RUN, sportEventId: LIVE_EVENT_ID },
      sportEventId: LIVE_EVENT_ID,
      runAt: new Date(NOW.getTime() + PROVIDER_NOTIFICATION_COALESCE_MS),
      dedupeKey: `SYNC_EVENT_SCORES:SYNC:${LIVE_EVENT_ID}`,
    })]);
  });

  it('syncs nothing for a game id no Game is mapped to, never every live event of its league, and raises a GAME_UNKNOWN finding on the league it was sent for, under its league mapping\'s Provider row', async () => {
    const { jobs, receive, findNotifiedEventsByProviderId, findNotifiedEventsOfGames, raiseOfProvider } = setup([
      liveEvent('nfl-2026-week-11', Sport.FOOTBALL),
      liveEvent('nfl-2026-postseason', Sport.FOOTBALL),
    ], {}, []);

    await expect(receive(nflPeriodEnded)).resolves.toEqual({ events: 0, queued: 0 });

    expect(jobs.rows).toHaveLength(0);
    expect(findNotifiedEventsOfGames).not.toHaveBeenCalled();
    expect(findNotifiedEventsByProviderId).not.toHaveBeenCalled();
    expect(raiseOfProvider).toHaveBeenCalledWith({ id: 'provider-bdl', code: ProviderCode.BALLDONTLIE }, [{
      kind: ProviderSyncFindingKind.GAME_UNKNOWN,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: 'league-nfl',
      sportEventId: null,
      providerValue: '424095',
      providerValueName: null,
    }]);
  });

  it('answers an unknown game\'s notification even when its finding cannot be raised', async () => {
    const { receive, raiseOfProvider } = setup([], {}, []);
    raiseOfProvider.mockRejectedValue(new Error('connection reset'));

    await expect(receive(nflPeriodEnded)).resolves.toEqual({ events: 0, queued: 0 });
  });

  it('looks a golf notification\'s event up by the tournament id it names', async () => {
    const { jobs, receive, findNotifiedEventsByProviderId } = setup([liveEvent('1133', Sport.GOLF)]);

    await expect(receive(golfRoundStarted)).resolves.toEqual({ events: 1, queued: 1 });

    expect(findNotifiedEventsByProviderId).toHaveBeenCalledWith({ providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, externalId: '1133', startedBy: NOW });
    expect(jobs.rows).toHaveLength(1);
  });

  it('acknowledges a notification about nothing linked and in play by queueing nothing', async () => {
    const { jobs, receive } = setup([]);

    await expect(receive(nflPeriodEnded)).resolves.toEqual({ events: 0, queued: 0 });

    expect(jobs.rows).toHaveLength(0);
  });

  it('coalesces a burst and a duplicate delivery into the one sync already waiting for the event', async () => {
    const { jobs, receive } = setup([liveEvent('nfl-2026-week-11', Sport.FOOTBALL)]);

    await receive(nflPeriodEnded);
    await expect(receive(nflPeriodEnded)).resolves.toEqual({ events: 1, queued: 0 });
    await expect(receive({ ...nflPeriodEnded, notificationType: 'nfl.game.halftime' })).resolves.toEqual({ events: 1, queued: 0 });

    expect(jobs.rows).toHaveLength(1);
  });

  it('waits the configured coalescing window before the sync is due', async () => {
    const { jobs, receive } = setup([liveEvent('1133', Sport.GOLF)], { coalesceMs: 5_000 });

    await receive(golfRoundStarted);

    expect(jobs.rows[0]?.runAt).toEqual(new Date(NOW.getTime() + 5_000));
  });

});

describe('provider notifications as play starts and ends (#1499)', () => {
  it('also finds the events still SCHEDULED past their start when play starts, and syncs one after the same short wait, since its first score is what starts it (#2618)', async () => {
    const { jobs, receive, findNotifiedEventsOfGames } = setup([
      liveEvent('nfl-2026-week-11', Sport.FOOTBALL),
    ]);

    await expect(receive({ ...nflPeriodEnded, notificationType: 'nfl.game.started', phase: 'START' })).resolves.toEqual({ events: 1, queued: 1 });

    expect(findNotifiedEventsOfGames).toHaveBeenCalledWith(expect.objectContaining({ startedBy: NOW, sportEventIds: [LIVE_EVENT_ID] }));
    expect(jobs.rows).toEqual([expect.objectContaining({
      runAt: new Date(NOW.getTime() + PROVIDER_NOTIFICATION_COALESCE_MS),
      dedupeKey: `SYNC_EVENT_SCORES:SYNC:${LIVE_EVENT_ID}`,
    })]);
  });

  it('syncs an event already in progress a minute after play starts, like any other notification', async () => {
    const { jobs, receive } = setup([liveEvent('1133', Sport.GOLF)]);

    await receive(golfRoundStarted);

    expect(jobs.rows[0]?.runAt).toEqual(new Date(NOW.getTime() + PROVIDER_NOTIFICATION_COALESCE_MS));
  });

  it('looks for in-progress events only while play is under way or has ended', async () => {
    const { receive, findNotifiedEventsByProviderId, findNotifiedEventsOfGames } = setup([]);

    await receive(nflPeriodEnded);
    await receive(nflGameEnded);

    for (const [query] of [...findNotifiedEventsOfGames.mock.calls, ...findNotifiedEventsByProviderId.mock.calls]) {
      expect(query).not.toHaveProperty('startedBy');
    }
  });

  it('queues a reconciling sync ten minutes after play ends, beside the coalesced one, once per event however often the end is sent', async () => {
    const { jobs, receive } = setup([liveEvent('nfl-2026-week-11', Sport.FOOTBALL)]);

    await expect(receive(nflGameEnded)).resolves.toEqual({ events: 1, queued: 2 });
    await expect(receive(nflGameEnded)).resolves.toEqual({ events: 1, queued: 0 });

    expect(jobs.rows).toEqual([
      expect.objectContaining({
        runAt: new Date(NOW.getTime() + PROVIDER_NOTIFICATION_COALESCE_MS),
        dedupeKey: `SYNC_EVENT_SCORES:SYNC:${LIVE_EVENT_ID}`,
      }),
      expect.objectContaining({
        type: BackgroundJobType.SYNC_EVENT_SCORES,
        payload: { of: EventSyncOf.OWN_RUN, sportEventId: LIVE_EVENT_ID },
        sportEventId: LIVE_EVENT_ID,
        runAt: new Date(NOW.getTime() + PROVIDER_NOTIFICATION_RECONCILE_DELAY_MS),
        dedupeKey: `SYNC_EVENT_SCORES:RECONCILE:${LIVE_EVENT_ID}`,
      }),
    ]);
  });

  it('waits the configured delays for a starting event\'s sync and a reconciling sync', async () => {
    const starting = setup([liveEvent('1133', Sport.GOLF)], { coalesceMs: 7_000 });
    await starting.receive(golfRoundStarted);
    expect(starting.jobs.rows[0]?.runAt).toEqual(new Date(NOW.getTime() + 7_000));

    const ending = setup([liveEvent('1133', Sport.GOLF)], { reconcileDelayMs: 9_000 });
    await ending.receive({ ...golfRoundStarted, notificationType: 'pga.tournament.ended', phase: 'END' });
    expect(ending.jobs.rows.map((row) => row.runAt)).toEqual([
      new Date(NOW.getTime() + PROVIDER_NOTIFICATION_COALESCE_MS),
      new Date(NOW.getTime() + 9_000),
    ]);
  });

  it('records when a game\'s notification arrived on the Game it is about, and an event\'s own notification on the Games in play of the event its provider mapping names, so a quiet one can be told apart', async () => {
    const game = setup([liveEvent('nfl-2026-week-11', Sport.FOOTBALL)]);
    await game.receive(nflPeriodEnded);
    expect(game.recordGameNotification).toHaveBeenCalledWith(['game-1'], NOW);
    expect(game.recordEventNotification).not.toHaveBeenCalled();

    const golf = setup([liveEvent('1133', Sport.GOLF)]);
    await golf.receive(golfRoundStarted);
    expect(golf.findNotifiedEventsByProviderId).toHaveBeenCalledWith(expect.objectContaining({ providerCode: ProviderCode.BALLDONTLIE, externalId: '1133' }));
    expect(golf.recordEventNotification).toHaveBeenCalledWith([LIVE_EVENT_ID], NOW);
    expect(golf.recordGameNotification).not.toHaveBeenCalled();
  });

});
