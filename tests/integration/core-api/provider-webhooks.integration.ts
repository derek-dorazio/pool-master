import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { SuccessResponseSchema } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { PrismaSportEventRepository, PrismaSportEventRoundRepository } from '../../../packages/core-api/src/adapters';
import { expectMatchesSchema } from '../../support/expect-matches-schema';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { BALLDONTLIE_WEBHOOK_PAYLOADS as PAYLOADS, signedBalldontlieDelivery } from '../../support/balldontlie-webhooks';
import { cleanupTestData, getApp, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { mapEventToProvider, fixtureSeasonId } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { mapGameAtProvider } from '../../support/game-provider-mappings';
import { timedPrecisionOf } from '../../support/timed-starts';
import { selectSyncProvider } from '../../support/league-sync';

// BALLDONTLIE's webhook notifications reach POST /api/v1/provider-webhooks/balldontlie (#1498),
// signed with the endpoint secret. A verified notification about a game queues one live-score sync,
// a minute out, of the in-progress event holding the one Game the game's id is mapped to, which a
// burst of notifications shares. An id no Game is mapped to queues nothing and is a finding.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const PROVIDER = 'balldontlie';
const URL = '/api/v1/provider-webhooks/balldontlie';

function post(delivery: { headers: Record<string, string>; payload: string }) {
  return getApp().inject({ method: 'POST', url: URL, headers: delivery.headers, payload: delivery.payload });
}

/**
 * A BALLDONTLIE-linked event under the provider league `providerLeagueCode`, the Game 1 of its one
 * match mapped to `gameId` when one is named. `synced` selects the league's mapping, so the league
 * is one the provider's league syncs: a game's notification reaches only a synced league's events
 * (#2614), which a game league's slate events are found through, having no event mapping.
 */
async function linkedEvent(input: {
  sport: Sport;
  providerLeagueCode: string;
  externalId: string;
  status?: SportEventStatus;
  gameId?: string;
  startDate?: Date;
  autoLifecycleEnabled?: boolean;
  synced?: boolean;
}) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: input.sport },
    create: { sport: input.sport, ...sportRowKeys(input.sport) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `League ${randomUUID()}` } });
  const event = await createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
    name: input.externalId,
    startDate: input.startDate ?? new Date('2026-11-12T18:00:00.000Z'),
    status: input.status ?? SportEventStatus.IN_PROGRESS,
    autoLifecycleEnabled: input.autoLifecycleEnabled ?? false,
  });
  await mapEventToProvider(prisma, event.id, { providerId: PROVIDER, externalId: input.externalId }, input.providerLeagueCode);
  if (input.synced === true) {
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: sportLeague.id }, select: { id: true } });
    await selectSyncProvider(prisma, sportLeague.id, mapping.id);
  }
  if (input.gameId !== undefined) {
    await createRoundRows(getPrisma(), new PrismaSportEventRoundRepository(getAppPrisma()), event, [{ roundNumber: 1, scheduledDate: event.startDate }]);
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id } });
    // poolmaster-allow-computed-write: the round's FIELD match, the game the webhook names; no field result is loaded to make it
    const match = await prisma.sportEventRoundMatch.create({ data: { sportEventId: event.id, sportEventRoundId: round.id, matchNumber: 1 } });
    const game = await prisma.sportEventRoundMatchGame.create({
      data: { sportEventId: event.id, sportEventRoundMatchId: match.id, sportEventSlotId: round.sportEventSlotId, gameNumber: 1 },
    });
    // Under the league's mapping of the provider league the event is linked through (#2678).
    await mapGameAtProvider(prisma, game, input.gameId);
  }
  return event;
}

function findingsOf(sportLeagueId?: string) {
  return getPrisma().providerSyncFinding.findMany({
    where: sportLeagueId === undefined ? {} : { sportLeagueId },
    select: { kind: true, severity: true, sportLeagueId: true, sportEventId: true, providerValue: true },
  });
}

/** The key a webhook's sync of the event waits under, and its reconciling sync's. */
const syncKey = (sportEventId: string) => `SYNC_EVENT_SCORES:SYNC:${sportEventId}`;
const reconcileKey = (sportEventId: string) => `SYNC_EVENT_SCORES:RECONCILE:${sportEventId}`;

async function queuedSyncs() {
  const jobs = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SYNC_EVENT_SCORES }, orderBy: [{ runAt: 'asc' }, { createdAt: 'asc' }] });
  return jobs.map((job) => ({ payload: job.payload, dedupeKey: job.dedupeKey, runAt: job.runAt, createdAt: job.createdAt, trigger: job.trigger, startedByUserId: job.startedByUserId }));
}

describe('BALLDONTLIE webhook receiver', () => {
  it('queues one live-score sync, a minute out, of the in-progress event whose match is linked to the ended game, and a reconciling one ten minutes out, both recorded as started by the webhook', async () => {
    const week = await linkedEvent({ sport: Sport.FOOTBALL, providerLeagueCode: 'nfl', externalId: 'nfl-2026-week-11', gameId: '424095', synced: true });
    await linkedEvent({ sport: Sport.FOOTBALL, providerLeagueCode: 'nfl', externalId: 'nfl-2026-postseason' });

    const response = await post(signedBalldontlieDelivery(PAYLOADS.nflGameEnded));

    expect(response.statusCode).toBe(200);
    expectMatchesSchema(SuccessResponseSchema, response.json());
    const syncs = await queuedSyncs();
    const payload = { of: 'OWN_RUN', sportEventId: week.id };
    expect(syncs).toEqual([
      expect.objectContaining({ payload, dedupeKey: syncKey(week.id), trigger: 'WEBHOOK', startedByUserId: null }),
      expect.objectContaining({ payload, dedupeKey: reconcileKey(week.id), trigger: 'WEBHOOK', startedByUserId: null }),
    ]);
    const delaysMs = syncs.map((sync) => sync.runAt.getTime() - sync.createdAt.getTime());
    expect(delaysMs[0]).toBeGreaterThanOrEqual(55_000);
    expect(delaysMs[0]).toBeLessThanOrEqual(65_000);
    expect(delaysMs[1]).toBeGreaterThanOrEqual(595_000);
    expect(delaysMs[1]).toBeLessThanOrEqual(605_000);
  });

  it('queues nothing for a game id no Game is mapped to, not even the league\'s other in-progress events, and raises an unknown-game finding on the league the provider\'s league syncs', async () => {
    const week = await linkedEvent({ sport: Sport.FOOTBALL, providerLeagueCode: 'nfl', externalId: 'nfl-2026-week-11', synced: true });
    await linkedEvent({ sport: Sport.FOOTBALL, providerLeagueCode: 'nfl', externalId: 'nfl-2026-postseason' });
    // Another league's live event, synced from another provider league, is not told about it.
    await linkedEvent({ sport: Sport.SOCCER, providerLeagueCode: 'epl', externalId: 'epl-2026-matchweek-11', synced: true });

    expect((await post(signedBalldontlieDelivery(PAYLOADS.nflGameStarted))).statusCode).toBe(200);

    expect(await queuedSyncs()).toEqual([]);
    expect(await findingsOf()).toEqual([
      { kind: 'GAME_UNKNOWN', severity: 'WARNING', sportLeagueId: week.sportLeagueId, sportEventId: null, providerValue: '424095' },
    ]);
  });

  it('queues a golf tournament\'s sync when its round starts', async () => {
    const tournament = await linkedEvent({ sport: Sport.GOLF, providerLeagueCode: 'pga', externalId: '1133' });

    expect((await post(signedBalldontlieDelivery(PAYLOADS.pgaRoundStarted))).statusCode).toBe(200);

    expect(await queuedSyncs()).toEqual([expect.objectContaining({
      payload: { of: 'OWN_RUN', sportEventId: tournament.id },
    })]);
  });

  it('records a golf tournament\'s notification on its current round\'s Game, the one in play, found through the event\'s provider mapping, and not on a round already played', async () => {
    const prisma = getPrisma();
    const tournament = await linkedEvent({ sport: Sport.GOLF, providerLeagueCode: 'pga', externalId: '1133' });
    await createRoundRows(prisma, new PrismaSportEventRoundRepository(getAppPrisma()), tournament, [
      { roundNumber: 1, scheduledDate: new Date(tournament.startDate.getTime() - 86_400_000) },
      { roundNumber: 2, scheduledDate: tournament.startDate },
    ]);
    const rounds = await prisma.sportEventRound.findMany({ where: { sportEventId: tournament.id }, orderBy: { roundNumber: 'asc' } });
    const [played, current] = await Promise.all(rounds.map(async (round) => {
      // poolmaster-allow-computed-write: each round's FIELD match, the games the read names; no field result is loaded to make them
      const match = await prisma.sportEventRoundMatch.create({ data: { sportEventId: tournament.id, sportEventRoundId: round.id, matchNumber: 1 } });
      return prisma.sportEventRoundMatchGame.create({
        data: {
          sportEventId: tournament.id, sportEventRoundMatchId: match.id, sportEventSlotId: round.sportEventSlotId, gameNumber: 1,
          scheduledDate: round.scheduledDate, scheduledDatePrecision: timedPrecisionOf(round.scheduledDate), status: round.roundNumber === 1 ? 'COMPLETED' : 'IN_PROGRESS',
        },
      });
    }));

    const before = Date.now();
    expect((await post(signedBalldontlieDelivery(PAYLOADS.pgaRoundStarted))).statusCode).toBe(200);

    const notified = new Map((await prisma.sportEventRoundMatchGame.findMany({ where: { sportEventId: tournament.id }, select: { id: true, lastProviderNotificationAt: true } }))
      .map((game) => [game.id, game.lastProviderNotificationAt]));
    expect(notified.get(current.id)?.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(notified.get(played.id)).toBeNull();
    expect(await queuedSyncs()).toEqual([expect.objectContaining({ payload: { of: 'OWN_RUN', sportEventId: tournament.id } })]);
  });

  it('accepts a delivery with non-ASCII text, signed over its bytes, whose header also carries a retiring secret\'s signature', async () => {
    const matchweek = await linkedEvent({ sport: Sport.SOCCER, providerLeagueCode: 'epl', externalId: 'epl-2026-matchweek-11', gameId: String(PAYLOADS.eplGameHalftime.game.id), synced: true });
    const body = { ...PAYLOADS.eplGameHalftime, game: { ...PAYLOADS.eplGameHalftime.game, home_team: { id: 13, name: 'Atlético São Paulo ⚽' } } };
    const at = new Date();
    const current = signedBalldontlieDelivery(body, { at });
    const retiring = signedBalldontlieDelivery(body, { at, secret: 'whsec_retiring' });

    const response = await post({
      ...current,
      headers: { ...current.headers, 'x-bdl-webhook-signature': `${retiring.headers['x-bdl-webhook-signature']},${current.headers['x-bdl-webhook-signature']}` },
    });

    expect(response.statusCode).toBe(200);
    expect((await queuedSyncs()).map((sync) => sync.dedupeKey)).toEqual([syncKey(matchweek.id)]);
  });

  it('shares one waiting sync among a burst of notifications and a duplicate delivery of the same one, the game\'s end adding its one reconciling sync', async () => {
    const week = await linkedEvent({ sport: Sport.FOOTBALL, providerLeagueCode: 'nfl', externalId: 'nfl-2026-week-11', gameId: '424095', synced: true });
    const delivery = signedBalldontlieDelivery(PAYLOADS.nflGamePeriodEnded);

    const answers = [
      await post(delivery),
      await post(delivery),
      await post(signedBalldontlieDelivery(PAYLOADS.nflGameEnded)),
    ];

    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200, 200]);
    expect((await queuedSyncs()).map((sync) => sync.dedupeKey)).toEqual([
      syncKey(week.id),
      reconcileKey(week.id),
    ]);
  });

  it('syncs an event still SCHEDULED past its start when its game starts, a minute out like one in progress since its first score starts it, and records the notification on its Game', async () => {
    const started = new Date(Date.now() - 2 * 60_000);
    const week = await linkedEvent({
      sport: Sport.FOOTBALL,
      providerLeagueCode: 'nfl',
      externalId: 'nfl-2026-week-11',
      status: SportEventStatus.SCHEDULED,
      startDate: started,
      autoLifecycleEnabled: true,
      gameId: '424095',
      synced: true,
    });
    // Its admin holds this one's status by hand, so the lifecycle never moves it.
    await linkedEvent({ sport: Sport.FOOTBALL, providerLeagueCode: 'nfl', externalId: 'nfl-2026-week-11-held', status: SportEventStatus.SCHEDULED, startDate: started });

    const before = Date.now();
    expect((await post(signedBalldontlieDelivery(PAYLOADS.nflGameStarted))).statusCode).toBe(200);

    const syncs = await queuedSyncs();
    expect(syncs.map((sync) => sync.dedupeKey)).toEqual([syncKey(week.id)]);
    const delayMs = (syncs[0]?.runAt.getTime() ?? 0) - (syncs[0]?.createdAt.getTime() ?? 0);
    expect(delayMs).toBeGreaterThanOrEqual(55_000);
    expect(delayMs).toBeLessThanOrEqual(65_000);
    const games = await getPrisma().sportEventRoundMatchGame.findMany({ select: { lastProviderNotificationAt: true } });
    expect(games).toHaveLength(1);
    expect(games[0]?.lastProviderNotificationAt?.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('syncs the NBA playoffs\' event holding the ended game\'s Game, as for every league with a reader', async () => {
    const round = await linkedEvent({ sport: Sport.BASKETBALL, providerLeagueCode: 'nba', externalId: 'nba-2025-postseason-round-1', gameId: String(PAYLOADS.nbaGameEnded.game.id), synced: true });
    await linkedEvent({ sport: Sport.BASKETBALL, providerLeagueCode: 'ncaab', externalId: 'ncaab-2025-tournament' });

    expect((await post(signedBalldontlieDelivery(PAYLOADS.nbaGameEnded))).statusCode).toBe(200);

    expect((await queuedSyncs()).map((sync) => sync.dedupeKey)).toEqual([
      syncKey(round.id),
      reconcileKey(round.id),
    ]);
  });

  it('syncs only the event of the delivery\'s provider league when another league of the same provider holds a Game under the same game id', async () => {
    const gameId = String(PAYLOADS.nbaGameEnded.game.id);
    const round = await linkedEvent({ sport: Sport.BASKETBALL, providerLeagueCode: 'nba', externalId: 'nba-2025-postseason-round-1', gameId, synced: true });
    await linkedEvent({ sport: Sport.BASKETBALL, providerLeagueCode: 'ncaab', externalId: 'ncaab-2025-tournament', gameId, synced: true });

    expect((await post(signedBalldontlieDelivery(PAYLOADS.nbaGameEnded))).statusCode).toBe(200);

    expect((await queuedSyncs()).map((sync) => sync.dedupeKey)).toEqual([
      syncKey(round.id),
      reconcileKey(round.id),
    ]);
  });

  it('acknowledges a notification about nothing linked, or of a kind it does not act on, and queues nothing', async () => {
    await linkedEvent({ sport: Sport.FOOTBALL, providerLeagueCode: 'nfl', externalId: 'nfl-2026-week-11', gameId: '424095', synced: true });

    const answers = [
      await post(signedBalldontlieDelivery(PAYLOADS.pgaTournamentStarted)),
      await post(signedBalldontlieDelivery(PAYLOADS.nbaGameEnded)),
      await post(signedBalldontlieDelivery({ event_type: 'mls.game.ended', game: { id: 7 } })),
      await post(signedBalldontlieDelivery(PAYLOADS.nflTouchdown)),
      // The vendor dashboard's test event.
      await post(signedBalldontlieDelivery({ type: 'test', sport: 'test' })),
    ];

    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(await queuedSyncs()).toHaveLength(0);
  });

  it('refuses with 403, queueing nothing, a delivery signed with another secret, one signed too long ago, and one with no signature', async () => {
    await linkedEvent({ sport: Sport.FOOTBALL, providerLeagueCode: 'nfl', externalId: 'nfl-2026-week-11', gameId: '424095', synced: true });
    const unsigned = signedBalldontlieDelivery(PAYLOADS.nflGameEnded);
    const headersWithoutSignature = Object.fromEntries(Object.entries(unsigned.headers)
      .filter(([name]) => name !== 'x-bdl-webhook-signature'));

    const answers = [
      await post(signedBalldontlieDelivery(PAYLOADS.nflGameEnded, { secret: 'whsec_someone_else' })),
      await post(signedBalldontlieDelivery(PAYLOADS.nflGameEnded, { at: new Date(Date.now() - 10 * 60_000) })),
      await post({ headers: headersWithoutSignature, payload: unsigned.payload }),
    ];

    for (const answer of answers) {
      expect(answer.statusCode).toBe(403);
      expect(expectMatchesSchema(zErrorEnvelope, answer.json()).error.code).toBe('PROVIDER_WEBHOOK_UNVERIFIED');
    }
    expect(await queuedSyncs()).toHaveLength(0);
  });

  it('refuses with 403 the very next delivery once BALLDONTLIE\'s webhooks are switched off on its row, and accepts again once they are back on, with no restart (#3383)', async () => {
    await linkedEvent({ sport: Sport.FOOTBALL, providerLeagueCode: 'nfl', externalId: 'nfl-2026-week-11', gameId: '424095', synced: true });
    const prisma = getPrisma();
    const before = await prisma.provider.findUniqueOrThrow({ where: { code: 'BALLDONTLIE' }, select: { webhooksEnabled: true } });
    try {
      await prisma.provider.update({ where: { code: 'BALLDONTLIE' }, data: { webhooksEnabled: false } });
      const off = await post(signedBalldontlieDelivery(PAYLOADS.nflGameEnded));
      expect(off.statusCode).toBe(403);
      expect(await queuedSyncs()).toHaveLength(0);

      await prisma.provider.update({ where: { code: 'BALLDONTLIE' }, data: { webhooksEnabled: true } });
      const on = await post(signedBalldontlieDelivery(PAYLOADS.nflGameEnded));
      expect(on.statusCode).toBe(200);
      expect(await queuedSyncs()).not.toHaveLength(0);
    } finally {
      await prisma.provider.update({ where: { code: 'BALLDONTLIE' }, data: { webhooksEnabled: before.webhooksEnabled } });
    }
  });

  it('verifies a delivery that carries no delivery id like any other: acknowledges it signed, refuses it unsigned with 403', async () => {
    const delivery = signedBalldontlieDelivery(PAYLOADS.nflTouchdown);
    const withoutId = (names: readonly string[]) => Object.fromEntries(Object.entries(delivery.headers)
      .filter(([name]) => !names.includes(name)));

    const signed = await post({ headers: withoutId(['x-bdl-webhook-id']), payload: delivery.payload });
    const unsigned = await post({ headers: withoutId(['x-bdl-webhook-id', 'x-bdl-webhook-signature']), payload: delivery.payload });

    expect(signed.statusCode).toBe(200);
    expect(unsigned.statusCode).toBe(403);
    expect(expectMatchesSchema(zErrorEnvelope, unsigned.json()).error.code).toBe('PROVIDER_WEBHOOK_UNVERIFIED');
  });

  it('refuses with 403, not 400, an unsigned body that is not a notification, so its shape stays hidden', async () => {
    const unsigned = signedBalldontlieDelivery({ event_type: 'nfl.game.ended', game: { id: 'not-a-game-id' } });
    const headers = Object.fromEntries(Object.entries(unsigned.headers).filter(([name]) => name !== 'x-bdl-webhook-signature'));

    const response = await post({ headers, payload: unsigned.payload });

    expect(response.statusCode).toBe(403);
    expect(expectMatchesSchema(zErrorEnvelope, response.json()).error.code).toBe('PROVIDER_WEBHOOK_UNVERIFIED');
  });

  it('refuses with 400 a correctly signed body that is not a notification', async () => {
    const response = await post(signedBalldontlieDelivery({ event_type: 'nfl.game.ended', game: { id: 'not-a-game-id' } }));

    expect(response.statusCode).toBe(400);
    expectMatchesSchema(zErrorEnvelope, response.json());
  });
});
