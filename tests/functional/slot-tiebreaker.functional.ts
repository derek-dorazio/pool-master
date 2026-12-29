import { randomUUID } from 'node:crypto';
import {
  chooseEventSlotTiebreakerGame,
  getEvent,
  getEventSchedule,
  listEventParticipants,
  listEventSlotTiebreakers,
} from '@poolmaster/contract/sdk';
import type { HeadToHeadEvent } from '@poolmaster/test-data-documents';
import { Sport } from '@poolmaster/shared/domain';
import { SportEventSlotTiebreakerResponseSchema, SportEventSlotTiebreakersResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { awaitEventJobsStopped, cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { unmappedSlotFor } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague } from '../support/test-data-league';

// A root admin chooses a slot's tiebreaker game over HTTP (#2048): the choice is kept with who
// made it and when, a change once the slot's lock has passed is refused (#3078), and the Slots
// tab's read names every Game of the slot with whether it can be chosen.

const RUN = `slot-tiebreaker-${Date.now()}`;
const TEAMS = ['Owls', 'Hawks', 'Crows', 'Doves'];
const created = { sportEventIds: new Set<string>() };
/** The feed states that the first test's early game has kicked off. */
let kickOffEarlyGame: (() => Promise<unknown>) | undefined;

afterAll(async () => {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  await cleanupFunctionalData();
  // The events' own jobs (a tiebreaker refresh the bracket load queued) finish first (#3555).
  await awaitEventJobsStopped(eventIds);
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: a slot\'s tiebreaker game', () => {
  it('lets a root admin choose a game before the slot locks, keeps who chose it and when, and refuses a game of no slot of the event and a slot the event does not cover', async () => {
    const db = getFunctionalPrisma();
    await db.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
    const admin = await buildRegisteredUser({ displayName: 'Tiebreaker Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // A week of two games far enough ahead that the slot has not locked, loaded as its feed states it.
    const league = await testDataLeague(db, { sport: Sport.FOOTBALL, name: `Tiebreaker League ${RUN}` });
    const { key: slotKey } = await unmappedSlotFor(db, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId] });
    const calendar = testDataCalendar();
    const week: HeadToHeadEvent = {
      externalId: `week-1-${RUN}`,
      name: `Week 1 ${RUN}`,
      slotKeys: [slotKey],
      startDay: calendar.day(0),
      endDay: calendar.day(1),
      field: TEAMS.map((team) => ({ externalId: team })),
      matches: [
        { slotKey, games: [{ externalId: 'early', gameNumber: 1, start: { at: calendar.at(0, 17) }, homeTeam: 'Owls', awayTeam: 'Hawks' }] },
        { slotKey, games: [{ externalId: 'future', gameNumber: 1, start: { at: calendar.at(1, 0, 20) }, homeTeam: 'Crows', awayTeam: 'Doves' }] },
      ],
    };
    const season = headToHeadSeason(league, calendar, { teams: TEAMS.map((team) => ({ externalId: team, name: `${team} ${RUN}` })), events: [week] });
    await season.load(a);
    kickOffEarlyGame = () => season.kickOff(a, [{ eventExternalId: week.externalId, gameExternalId: 'early' }]);
    const eventId = await loadedEventId(a, league, week.externalId);
    created.sportEventIds.add(eventId);
    const seasonSlotId = expectDefined(expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.slots[0], 'the event\'s slot').id;
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const rowOf = (team: string) => expectDefined(field.find((row) => row.participant.name === `${team} ${RUN}`), team).id;
    const { matches } = expectDefined((await getEventSchedule({ client: a, path: { eventId } })).data);
    const matchOf = (home: string) => expectDefined(matches.find((match) => match.sides.some((side) => side.sportEventParticipantId === rowOf(home))), home).id;
    const earlyMatchId = matchOf('Owls');
    const futureMatchId = matchOf('Crows');

    const listed = await listEventSlotTiebreakers({ client: a, path: { eventId } });
    expectMatchesSchema(SportEventSlotTiebreakersResponseSchema, listed.data);
    const slot = expectDefined(expectDefined(listed.data).slots.find((each) => each.seasonSlotId === seasonSlotId), 'listed slot');
    const earlyGame = expectDefined(slot.games.find((game) => game.sportEventRoundMatchId === earlyMatchId));
    const futureGame = expectDefined(slot.games.find((game) => game.sportEventRoundMatchId === futureMatchId));
    expect([earlyGame.choosable, futureGame.choosable]).toEqual([true, true]);

    const chosen = await chooseEventSlotTiebreakerGame({ client: a, path: { eventId, seasonSlotId }, body: { gameId: futureGame.id } });
    expectMatchesSchema(SportEventSlotTiebreakerResponseSchema, chosen.data);
    expect(expectDefined(chosen.data).slot).toMatchObject({ tiebreakerGameId: futureGame.id, chosenByUserId: admin.userId, editable: true });
    const stored = await db.sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { tiebreakerGameId: true, tiebreakerGameChosenAt: true, tiebreakerGameChosenByUserId: true } });
    expect(stored.tiebreakerGameId).toBe(futureGame.id);
    expect(stored.tiebreakerGameChosenByUserId).toBe(admin.userId);
    expect(stored.tiebreakerGameChosenAt).toBeInstanceOf(Date);

    expectFunctionalError(await chooseEventSlotTiebreakerGame({ throwOnError: false, client: a, path: { eventId, seasonSlotId }, body: { gameId: randomUUID() } }), { status: 422, code: 'TIEBREAKER_GAME_NOT_IN_SLOT' });
    expectFunctionalError(await chooseEventSlotTiebreakerGame({ throwOnError: false, client: a, path: { eventId, seasonSlotId: randomUUID() }, body: { gameId: futureGame.id } }), { status: 404, code: 'SEASON_SLOT_NOT_FOUND' });
  });

  it('refuses any change with 409 SEASON_SLOT_LOCK_PASSED once the clock passes the slot\'s first kickoff, and the Slots tab offers no game (#3078)', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Late Tiebreaker Admin' });
    await promoteToRootAdmin(admin);
    const eventId = expectDefined([...created.sportEventIds][0], 'the first test\'s event');
    const slotRow = await db.sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const games = await db.sportEventRoundMatchGame.findMany({ where: { sportEventId: eventId }, select: { id: true, sportEventRoundMatchId: true, match: { select: { matchNumber: true } } } });
    const laterGame = expectDefined(games.find((game) => game.match.matchNumber === 2), 'the game ahead');
    // The first game kicks off, so the slot's lock passes; the later game has not started.
    await expectDefined(kickOffEarlyGame, 'the first test\'s Season')();

    const refused = await chooseEventSlotTiebreakerGame({
      throwOnError: false,
      client: admin.client,
      path: { eventId, seasonSlotId: slotRow.sportLeagueSeasonCompetitionSlotId },
      body: { gameId: laterGame.id },
    });

    expectFunctionalError(refused, { status: 409, code: 'SEASON_SLOT_LOCK_PASSED' });
    const listed = expectDefined((await listEventSlotTiebreakers({ client: admin.client, path: { eventId } })).data);
    const slot = expectDefined(listed.slots.find((each) => each.seasonSlotId === slotRow.sportLeagueSeasonCompetitionSlotId), 'listed slot');
    expect(slot.editable).toBe(false);
    expect(slot.games.map((game) => game.choosable)).toEqual([false, false]);
  });

  it('refuses a member who is not a root admin', async () => {
    const member = await buildRegisteredUser({ displayName: 'Tiebreaker Member' });
    const eventId = expectDefined([...created.sportEventIds][0], 'the first test\'s event');

    expectFunctionalError(await listEventSlotTiebreakers({ throwOnError: false, client: member.client, path: { eventId } }), { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });
});
