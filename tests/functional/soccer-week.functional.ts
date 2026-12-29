import { gameOneScores } from '../support/game-results';
import { autoAssignEventSlotPrices, autoAssignEventSlotTiers, getEvent, getEventSchedule, listEventParticipants, releaseEvent, updateEvent } from '@poolmaster/contract/sdk';
import { MatchStatus } from '@poolmaster/shared/domain';
import { SportEventScheduleResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { withHomeAwayRead } from '../support/match-requests';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { committedEventLeague, deleteTestDataLeagues, loadedEventId, sendCommittedSet } from '../support/test-data-league';

// A soccer week with postponed games, end to end over HTTP: Matchweek 31 of the 2025-26 Premier
// League from its committed test data set, in a league of this run's own. Two of its matches were
// rescheduled weeks later, so the set states them CANCELLED with no score, as a feed sends a
// postponed game; the other eight are played. The week loads, is released, takes every result
// and completes.

const RUN = `soccer-week-${Date.now()}`;

afterAll(async () => {
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: a soccer week with postponed games', () => {
  it('loads Premier League Matchweek 31 of the test seed released, its two postponed games cancelled and its other eight played, and completes it', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Matchweek Loader' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    const { league, set } = await committedEventLeague(getFunctionalPrisma(), {
      setFolder: 'soccer-2026-premier-league-weeks/epl', eventExternalId: 'premier-league-2025-26-matchweek-31', slotKeys: ['WEEK_31'], name: `Premier League ${RUN}`,
    });
    // The week and its field load first, dated a few days out, since release refuses an event that
    // has started by the server's clock. It is released with its lifecycle held, and then every
    // game's result loads.
    await sendCommittedSet(a, set, 'BEFORE_PLAY');
    const eventId = await loadedEventId(a, league, 'premier-league-2025-26-matchweek-31');
    await updateEvent({ client: a, path: { eventId }, body: { autoLifecycleEnabled: false } });
    await autoAssignEventSlotTiers({ client: a, path: await tierSetSlotPath(a, eventId), body: {} });
    await autoAssignEventSlotPrices({ client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) });
    await releaseEvent({ client: a, path: { eventId } });
    await sendCommittedSet(a, set, 'AFTER_PLAY');

    const event = expectDefined((await getEvent({ client: a, path: { eventId } })).data).event;
    expect(event.status).toBe('SCHEDULED');
    const games = expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: a, path: { eventId: event.id } })).data).matches.map(withHomeAwayRead);
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId: event.id } })).data).participants;
    const nameOf = (id: string | null) => expectDefined(field.find((row) => row.id === id)).participant.name;
    expect(games.filter((game) => game.status === MatchStatus.CANCELLED).map((game) => [nameOf(game.homeSportEventParticipantId), nameOf(game.awaySportEventParticipantId)]))
      .toEqual([['Manchester City', 'Crystal Palace'], ['Wolverhampton Wanderers', 'Arsenal']]);
    for (const game of games.filter((each) => each.status === MatchStatus.CANCELLED)) expect((await gameOneScores(a, game)).homeScore).toBeNull();
    expect(games.filter((game) => game.status === MatchStatus.COMPLETED)).toHaveLength(8);

    expect((await setEventSlotsStatus(a, event.id, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    expect((await setEventSlotsStatus(a, event.id, 'COMPLETED')).data.event.status).toBe('COMPLETED');
  });
});
