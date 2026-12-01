import { randomUUID } from 'node:crypto';
import {
  addEventParticipants,
  createParticipant,
  getEvent,
  getEventSlotBracketSeats,
  listEventParticipants,
  setEventSlotBracketSeats,
} from '@poolmaster/shared/generated/hey-api';
import { ProviderSyncFindingKind, ProviderSyncFindingStatus, Sport } from '@poolmaster/shared/domain';
import { SlotBracketSeatsResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, createTestEvent, promoteToRootAdmin, roundSlotDefinitionIds } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { insertTestSportLeague } from '../support/test-sport-league';
import { deleteTestSportLeagues } from '../support/test-slots';

// A root admin sets a postseason slot's bracket seats over HTTP (#2182) where the feed sends no
// seed: the slot dialog's read names each seat with the field rows its group allows, a save writes
// the chosen teams, an empty seat keeps a warning open until every seat holds a team, and a team in
// two seats, a team outside the field and a released event are refused.

const RUN = `bracket-seats-${Date.now()}`;
const TEAMS = ['Owls', 'Hawks', 'Crows', 'Doves'];
const ROUND_SLOTS = [{ slotKind: 'SEMIFINAL', key: `SEAT_SF_${randomUUID().slice(0, 8).toUpperCase()}` }, { slotKind: 'FINAL', key: `SEAT_F_${randomUUID().slice(0, 8).toUpperCase()}` }] as const;
const created = { sportEventIds: new Set<string>(), participantIds: new Set<string>(), sportLeagueIds: new Set<string>() };

afterAll(async () => {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  await cleanupFunctionalData();
  if (eventIds.length) {
    await db.providerSyncFinding.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.sportLeagueIds.size) {
    await db.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { sportLeagueId: { in: [...created.sportLeagueIds] } }, data: { participantId: null } });
  }
  if (created.participantIds.size) await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  if (created.sportLeagueIds.size) await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  await disconnectFunctionalPrisma();
});

/** A league's four-team postseason with one league-wide seed group: 1 v 4 and 2 v 3 in the semifinal, as a migration seats it. */
async function seatedLeague(): Promise<string> {
  const db = getFunctionalPrisma();
  await db.sport.upsert({ where: { sport: Sport.BASKETBALL }, create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) }, update: {} });
  const { id: sportLeagueId } = await insertTestSportLeague(db, { sport: Sport.BASKETBALL, name: `Seat League ${RUN}` });
  created.sportLeagueIds.add(sportLeagueId);
  const [semifinalId] = await roundSlotDefinitionIds(sportLeagueId, ROUND_SLOTS);
  const { sportLeagueCompetitionId } = await db.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: semifinalId }, select: { sportLeagueCompetitionId: true } });
  const group = await db.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId, sportLeagueCompetitionId, code: 'LEAGUE', name: 'League', description: 'The whole league, seeded as one.', orderIndex: 1 },
  });
  await db.sportLeagueCompetitionSlotBracketSeat.createMany({
    data: [[1, 1, 1], [4, 1, 2], [2, 2, 1], [3, 2, 2]].map(([seed, matchNumber, startingSideNumber]) => ({
      sportLeagueCompetitionId, sportLeagueCompetitionSlotId: semifinalId, seedGroupId: group.id, seed, matchNumber, startingSideNumber,
    })),
  });
  return sportLeagueId;
}

describe('SDK Functional: a slot\'s bracket seats', () => {
  it('lets a root admin fill a draft\'s empty seats from the bracket, keeping a warning open until every seat holds a team and giving each seated team its seat\'s seed, and refuses a team twice, a row outside the field and a released event', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Seats Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const sportLeagueId = await seatedLeague();
    const teamIds: string[] = [];
    for (const team of TEAMS) {
      const id = expectDefined((await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${RUN}` } })).data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const event = await createTestEvent({
      client: a,
      body: { sportLeagueId, championshipYear: 2099, name: `Playoffs ${RUN}`, startDate: '2099-04-18T17:00:00.000Z', roundSlots: ROUND_SLOTS, autoLifecycleEnabled: false },
    });
    const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
    created.sportEventIds.add(eventId);
    const [semifinal, final] = expectDefined(event.data).event.slots;
    await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: teamIds.slice(0, 3) } });
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const rowOf = (team: string) => expectDefined(field.find((row) => row.participant.name === `${team} ${RUN}`), team).id;

    const read = await getEventSlotBracketSeats({ client: a, path: { eventId, seasonSlotId: semifinal.id } });
    const seats = expectMatchesSchema(SlotBracketSeatsResponseSchema, read.data).slot;
    expect(seats.editable).toBe(true);
    expect(seats.groups.map((group) => group.name)).toEqual(['League']);
    // A league-wide group's seats can take every active team of the field, in field order.
    expect([...expectDefined(seats.groups[0], 'the group').choices].sort()).toEqual([rowOf('Owls'), rowOf('Hawks'), rowOf('Crows')].sort());
    expect(seats.seats.map((seat) => [seat.seed, seat.matchNumber, seat.filled])).toEqual([[1, 1, false], [2, 2, false], [3, 2, false], [4, 1, false]]);
    // The final has no seats: its sides are the semifinal's winners.
    expect(expectDefined((await getEventSlotBracketSeats({ client: a, path: { eventId, seasonSlotId: final.id } })).data).slot.seats).toEqual([]);
    const seatOf = (seed: number) => expectDefined(seats.seats.find((seat) => seat.seed === seed), `seed ${String(seed)}`).id;

    const saved = await setEventSlotBracketSeats({
      client: a,
      path: { eventId, seasonSlotId: semifinal.id },
      body: { seats: [{ seatId: seatOf(1), sportEventParticipantId: rowOf('Owls') }, { seatId: seatOf(2), sportEventParticipantId: rowOf('Hawks') }] },
    });
    const afterSave = expectMatchesSchema(SlotBracketSeatsResponseSchema, saved.data).slot;
    expect(afterSave.seats.filter((seat) => seat.filled).map((seat) => [seat.seed, seat.sportEventParticipantId])).toEqual([[1, rowOf('Owls')], [2, rowOf('Hawks')]]);
    // A seated team's field row takes its seat's seed, which seed tiers and SEEDS_PRESENT read.
    const seedsOfField = async () => new Map(expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants.map((row) => [row.id, row.seedNumber]));
    expect(await seedsOfField()).toEqual(new Map([[rowOf('Owls'), 1], [rowOf('Hawks'), 2], [rowOf('Crows'), null]]));
    const openWarning = () => db.providerSyncFinding.findMany({ where: { sportEventId: eventId, kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, status: ProviderSyncFindingStatus.OPEN } });
    expect(await openWarning()).toHaveLength(1);
    const checks = expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.releaseChecks ?? [];
    expect(checks.find((check) => check.key === 'SEATS_FILLED')).toMatchObject({ passed: false, value: 2 });

    expectFunctionalError(
      await setEventSlotBracketSeats({ client: a, path: { eventId, seasonSlotId: semifinal.id }, body: { seats: [{ seatId: seatOf(3), sportEventParticipantId: rowOf('Owls') }] } }),
      { status: 422, code: 'BRACKET_SEAT_TEAM_TAKEN' },
    );
    expectFunctionalError(
      await setEventSlotBracketSeats({ client: a, path: { eventId, seasonSlotId: semifinal.id }, body: { seats: [{ seatId: seatOf(3), sportEventParticipantId: randomUUID() }] } }),
      { status: 422, code: 'BRACKET_SEAT_TEAM_NOT_IN_FIELD' },
    );

    await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: [teamIds[3]] } });
    const fullField = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const dovesRow = expectDefined(fullField.find((row) => row.participant.name === `Doves ${RUN}`), 'Doves').id;
    await setEventSlotBracketSeats({
      client: a,
      path: { eventId, seasonSlotId: semifinal.id },
      body: { seats: [{ seatId: seatOf(3), sportEventParticipantId: rowOf('Crows') }, { seatId: seatOf(4), sportEventParticipantId: dovesRow }] },
    });
    expect(await openWarning()).toEqual([]);
    expect(await seedsOfField()).toEqual(new Map([[rowOf('Owls'), 1], [rowOf('Hawks'), 2], [rowOf('Crows'), 3], [dovesRow, 4]]));
    const filled = expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.releaseChecks ?? [];
    expect(filled.find((check) => check.key === 'SEATS_FILLED')).toMatchObject({ passed: true, value: 0 });

    await db.sportEvent.update({ where: { id: eventId }, data: { status: 'SCHEDULED' } });
    expectFunctionalError(
      await setEventSlotBracketSeats({ client: a, path: { eventId, seasonSlotId: semifinal.id }, body: { seats: [{ seatId: seatOf(4), sportEventParticipantId: null }] } }),
      { status: 409, code: 'SPORT_EVENT_BRACKET_LOCKED' },
    );
  });
});
