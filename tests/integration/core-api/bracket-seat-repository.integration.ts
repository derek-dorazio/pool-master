import { kindDefinitionOf } from '../../support/slot-kind-definitions';
import { StartPrecision } from '@poolmaster/shared/domain';
/**
 * The Prisma adapter for a postseason event's bracket seats (#2182) against real Postgres: the
 * event's rounds with their Season slots' seats and its competition's seed groups, read in a fixed
 * number of statements however many seats there are; a Season slot's seats with whether the
 * league's provider sends seeds; and the write that sets seats' teams. No mocks.
 */
import { expect } from '@jest/globals';
import { appClientOver } from '../../support/adapters-over';
import { randomUUID } from 'node:crypto';
import { eventDatesFromSlots, ProviderPlayoffSeeds, SlotKind, SlotPairing, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { readSeatSeeds } from '../../../packages/core-api/src/adapters/seat-seeds';
import { expectDefined } from '../../support/expect-defined';
import { asWriteRouteCalls, asWriteRoute, cleanupTestData, getAppPrisma, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { asOwnerClient } from '../../support/prisma-double';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { recordStatements } from '../statement-log';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { createEventOnRoundSlots, fixtureSeasonId } from '../../support/event-edition';
import { createMatchRow } from '../../support/match-rows';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { syncLeagueTo } from '../../support/league-sync';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { countingQueries, RequestQueryUsage, runWithQueryUsage } from '../../../packages/core-api/src/core/request-query-usage';

/** When the seats' teams were set, as a root admin's write states it. */
const SET_AT = new Date('2025-12-07T17:00:00Z');
const leagues: string[] = [];

/** The seats' reads and writes as a module calls them over this client: the two readers that join the owners, and the sport catalog's writer. */
function seatsOver(prisma = getAppPrisma()) {
  const { bracketSeats, eventBracketSeats, seasonSlotSeats } = integrationAdapters(prisma);
  return {
    findForEvent: (sportEventId: string) => eventBracketSeats.findForEvent(sportEventId),
    findForEvents: (sportEventIds: readonly string[]) => eventBracketSeats.findForEvents(sportEventIds),
    findSlotSeats: (seasonSlotIds: readonly string[]) => bracketSeats.findSlotSeats(seasonSlotIds),
    findForSeasonSlot: (seasonSlotId: string) => seasonSlotSeats.findForSeasonSlot(seasonSlotId),
    findMatchHolders: (...input: Parameters<typeof seasonSlotSeats.findMatchHolders>) => seasonSlotSeats.findMatchHolders(...input),
    setTeams: (...input: Parameters<typeof bracketSeats.setTeams>) => bracketSeats.setTeams(...input),
    setSeasonSeedGroupNames: (...input: Parameters<typeof bracketSeats.setSeasonSeedGroupNames>) => bracketSeats.setSeasonSeedGroupNames(...input),
  };
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  // The events go first: their slots restrict the Season slots the league's delete takes.
  await cleanupTestData();
  await deleteTestSportLeagues(getPrisma(), leagues);
  await teardownIntegrationTests();
});

/**
 * A made-up league's postseason event of `semifinals` semifinal matches and a final, each seated
 * semifinal side a seed of one league-wide group, and its field's teams.
 */
async function seatedPlayoff(semifinals: number) {
  const prisma = getPrisma();
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.BASKETBALL }, select: { id: true } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.BASKETBALL), sportId: sport.id, name: `Seat League ${randomUUID().slice(0, 8)}` },
  });
  leagues.push(league.id);
  const startDate = new Date('2026-05-01T00:00:00.000Z');
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, league.id, 2026);
  // Real (synced) slots, whose seats hold a team once per Season competition (10h.2c.5), a round in each.
  const { event } = await createEventOnRoundSlots(prisma, { sportLeagueId: league.id, sportLeagueSeasonId, name: 'Seat Playoffs', status: SportEventStatus.DRAFT }, [
    { slotKind: SlotKind.SEMIFINAL, startsAt: startDate },
    { slotKind: SlotKind.FINAL, startsAt: new Date(startDate.getTime() + 7 * 24 * 60 * 60 * 1000) },
  ], { isTestData: false });
  // The Season's teams, each in its conference: a seat holds only one of them (#2053).
  const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: league.id, code: 'ALL', name: 'All teams', description: 'Every team of the test league.', displayOrder: 1 } });
  const seasonSlots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
    where: { eventSlot: { sportEventId: event.id } },
    select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, definition: { select: { slotKind: true, sportLeagueCompetitionId: true } } },
  });
  const semifinal = seasonSlots.find((slot) => slot.definition.slotKind === SlotKind.SEMIFINAL);
  if (semifinal === undefined) throw new Error('fixture: no semifinal slot');
  const competitionId = semifinal.definition.sportLeagueCompetitionId;
  const group = await prisma.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId: league.id, sportLeagueCompetitionId: competitionId, code: 'LEAGUE', name: 'Seat League', description: 'The whole league, seeded as one.', orderIndex: 1, namedPerSeason: false },
  });
  const teams = [];
  for (let seed = 1; seed <= semifinals * 2; seed += 1) {
    const definitionSeat = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
      data: { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: semifinal.sportLeagueCompetitionSlotId, seedGroupId: group.id, seed, matchNumber: Math.ceil(seed / 2), startingSideNumber: 2 - (seed % 2) },
    });
    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
      data: {
        sportLeagueId: league.id, sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: semifinal.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: semifinal.id, sportLeagueSeasonId,
        sportLeagueSeasonCompetitionId: semifinal.sportLeagueSeasonCompetitionId, isTestData: semifinal.isTestData,
        definitionSeatId: definitionSeat.id, seedGroupId: group.id, seed, matchNumber: definitionSeat.matchNumber, startingSideNumber: definitionSeat.startingSideNumber,
      },
    });
    const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: `Seat Team ${String(seed)}`, participantType: 'TEAM' } });
    await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId, participantId: team.id, conferenceId: conference.id } });
    await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: team.id, seedNumber: seed } });
    teams.push(team.id);
  }
  return { eventId: event.id, sportLeagueId: league.id, sportLeagueSeasonId, conferenceId: conference.id, semifinalId: semifinal.id, finalId: seasonSlots.find((slot) => slot !== semifinal)?.id, groupId: group.id, teams };
}

describe('PrismaBracketSeatRepository, and the readers that join its seats to the other owners\' facts', () => {
  it('reads the event\'s rounds by number with their Season slots\' kind and pairing, each seat on its Season slot, and the competition\'s seed group', async () => {
    const playoff = await seatedPlayoff(2);
    const read = await asWriteRouteCalls(seatsOver(getAppPrisma())).findForEvent(playoff.eventId);

    expect(read?.rounds).toEqual([
      { roundNumber: 1, seasonSlotId: playoff.semifinalId, kindDefinition: kindDefinitionOf(SlotKind.SEMIFINAL), pairing: SlotPairing.FIXED },
      { roundNumber: 2, seasonSlotId: playoff.finalId, kindDefinition: kindDefinitionOf(SlotKind.FINAL), pairing: SlotPairing.FIXED },
    ]);
    expect(read?.seats.map((seat) => [seat.slotId, seat.seed, seat.matchNumber, seat.startingSideNumber, seat.participantId]).sort()).toEqual([
      [playoff.semifinalId, 1, 1, 1, null], [playoff.semifinalId, 2, 1, 2, null], [playoff.semifinalId, 3, 2, 1, null], [playoff.semifinalId, 4, 2, 2, null],
    ]);
    expect(read?.seedGroups).toEqual([{ id: playoff.groupId, name: 'Seat League', conferenceId: null }]);
  });

  it('reads in the same number of statements for a bracket of twice the seats', async () => {
    const repository = seatsOver(getAppPrisma());
    const [small, large] = [await seatedPlayoff(2), await seatedPlayoff(4)];
    const { statements: smallStatements } = await recordStatements(() => repository.findForEvent(small.eventId));
    const { result, statements: largeStatements } = await recordStatements(() => repository.findForEvent(large.eventId));

    expect(result?.seats).toHaveLength(8);
    expect(largeStatements).toHaveLength(smallStatements.length);
    // The rounds with their slots, the slots with their seats and field source (10h.2d), and the seed
    // groups; no play-in links, as it has no PLAY_IN slot (10h.2f.2).
    expect(largeStatements).toHaveLength(3);
  });

  it('reads several events\' seats at once, each as its own read gives it, in the same statements for 2 events as for 4, and leaves out an event with no seat or that does not exist (#3836)', async () => {
    const prisma = getPrisma();
    const repository = seatsOver(getAppPrisma());
    const playoffs = [await seatedPlayoff(1), await seatedPlayoff(2), await seatedPlayoff(1), await seatedPlayoff(2)];
    const unseated = await seatedPlayoff(1);
    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueSeasonCompetitionSlotId: unseated.semifinalId } });
    const ids = playoffs.map((playoff) => playoff.eventId);
    const singles = await Promise.all(ids.map((id) => repository.findForEvent(id)));

    const { statements: twoStatements } = await recordStatements(() => repository.findForEvents(ids.slice(0, 2)));
    const { result, statements: fourStatements } = await recordStatements(() => repository.findForEvents([...ids, unseated.eventId, randomUUID()]));

    expect(new Set(result.keys())).toEqual(new Set(ids));
    expect(ids.map((id) => result.get(id))).toEqual(singles);
    expect(fourStatements).toHaveLength(twoStatements.length);
  });

  it('reads no statement for no events', async () => {
    const { result, statements } = await recordStatements(() => seatsOver(getAppPrisma()).findForEvents([]));
    expect(result.size).toBe(0);
    expect(statements).toHaveLength(0);
  });

  it('PrismaBracketSeatRepository.findSlotSeats reads only the seats of the slots asked for, the same as the whole read gives, in one Prisma read for twice the seats, and nothing for no slots (#2749)', async () => {
    const repository = seatsOver(getAppPrisma());
    const [small, large] = [await seatedPlayoff(2), await seatedPlayoff(4)];
    const whole = await repository.findForEvent(large.eventId);
    const slotIds = (rounds: readonly { seasonSlotId: string }[] | undefined) => (rounds ?? []).map((round) => round.seasonSlotId);
    const smallSlotIds = slotIds((await repository.findForEvent(small.eventId))?.rounds);
    const { statements: smallStatements } = await recordStatements(() => repository.findSlotSeats(smallSlotIds));
    const { result, statements: largeStatements } = await recordStatements(() => repository.findSlotSeats(slotIds(whole?.rounds)));

    const byId = (left: { seatId: string }, right: { seatId: string }) => (left.seatId < right.seatId ? -1 : 1);
    expect([...result].sort(byId)).toEqual([...(whole?.seats ?? [])].sort(byId));
    expect(largeStatements).toHaveLength(smallStatements.length);
    expect(largeStatements).toHaveLength(1);
    await expect(repository.findSlotSeats([])).resolves.toEqual([]);
  });

  it('reads nothing for an event none of whose slots has a seat', async () => {
    const prisma = getPrisma();
    const playoff = await seatedPlayoff(1);
    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueSeasonCompetitionSlotId: playoff.semifinalId } });
    await expect(asWriteRouteCalls(seatsOver(getAppPrisma())).findForEvent(playoff.eventId)).resolves.toBeNull();
  });

  it('sets seats\' teams, swapping two seats\' teams in one write though a team holds one seat per slot', async () => {
    const prisma = getPrisma();
    const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
    const playoff = await seatedPlayoff(1);
    const seats = (await repository.findForEvent(playoff.eventId))?.seats ?? [];
    const [first, second] = seats.sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));
    const [teamA, teamB] = playoff.teams;

    await asWriteRoute(() => repository.setTeams([{ seatId: first.seatId, participantId: teamA, teamSetAt: SET_AT }, { seatId: second.seatId, participantId: teamB, teamSetAt: SET_AT }], [], []));
    await repository.setTeams([{ seatId: first.seatId, participantId: teamB, teamSetAt: SET_AT }, { seatId: second.seatId, participantId: teamA, teamSetAt: SET_AT }], [], []);

    const held = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonCompetitionSlotId: playoff.semifinalId }, select: { seed: true, seasonTeam: { select: { participantId: true } } }, orderBy: { seed: 'asc' } });
    expect(held).toEqual([{ seed: 1, seasonTeam: { participantId: teamB } }, { seed: 2, seasonTeam: { participantId: teamA } }]);
  });

  it('[leaves-others] PrismaBracketSeatRepository.setTeams sets and clears only the seats named, leaving another playoff\'s seats as they were', async () => {
    const prisma = getPrisma();
    const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
    const mine = await seatedPlayoff(1);
    const other = await seatedPlayoff(1);
    const seatsOf = (seasonSlotId: string) => prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId }, orderBy: { id: 'asc' } });
    const [otherFirst] = ((await repository.findForEvent(other.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));
    await asWriteRoute(() => repository.setTeams([{ seatId: otherFirst.seatId, participantId: other.teams[0], teamSetAt: SET_AT }], [], []));
    const before = await seatsOf(other.semifinalId);
    const [first, second] = ((await repository.findForEvent(mine.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));

    await repository.setTeams([{ seatId: first.seatId, participantId: mine.teams[0], teamSetAt: SET_AT }, { seatId: second.seatId, participantId: null, teamSetAt: null }], [{ seatId: second.seatId, seedGroupId: mine.groupId }], []);

    expect((await repository.findForEvent(mine.eventId))?.seats.find((seat) => seat.seatId === first.seatId)?.participantId).toBe(mine.teams[0]);
    expect(await seatsOf(other.semifinalId)).toEqual(before);
  });

  it('writes each seat\'s team with the time it was set, reads it back on the event\'s seats, and clears it with the team', async () => {
    const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
    const playoff = await seatedPlayoff(1);
    const [first] = ((await repository.findForEvent(playoff.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));

    await asWriteRoute(() => repository.setTeams([{ seatId: first.seatId, participantId: playoff.teams[0], teamSetAt: SET_AT }], [], []));
    expect((await repository.findForEvent(playoff.eventId))?.seats.find((seat) => seat.seatId === first.seatId)).toMatchObject({ participantId: playoff.teams[0], teamSetAt: SET_AT });

    await repository.setTeams([{ seatId: first.seatId, participantId: null, teamSetAt: null }], [], []);
    expect((await repository.findForEvent(playoff.eventId))?.seats.find((seat) => seat.seatId === first.seatId)).toMatchObject({ participantId: null, teamSetAt: null });
  });

  it('reads nothing for an event that does not exist, writes nothing for no changes, and clears a seat whose team is set to none', async () => {
    const prisma = getPrisma();
    const repository = seatsOver(getAppPrisma());
    await expect(repository.findForEvent(randomUUID())).resolves.toBeNull();
    const playoff = await seatedPlayoff(1);
    const [first] = ((await repository.findForEvent(playoff.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));
    await asWriteRoute(() => repository.setTeams([{ seatId: first.seatId, participantId: playoff.teams[0], teamSetAt: SET_AT }], [], []));

    const { statements } = await recordStatements(() => repository.setTeams([], [], []));
    await asWriteRoute(() => repository.setTeams([{ seatId: first.seatId, participantId: null, teamSetAt: null }], [], []));

    expect(statements).toHaveLength(0);
    await expect(prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findUniqueOrThrow({ where: { id: first.seatId }, select: { seasonTeamId: true } })).resolves.toEqual({ seasonTeamId: null });
  });

  describe('a seated field\'s seeds (10h.2c.5)', () => {
    it('gives each field row its seat\'s seed, in seat seed order, whatever the row itself holds, and follows a seat change with no field write', async () => {
      const prisma = getPrisma();
      const seats = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const field = asWriteRouteCalls(integrationOwners().events.sportEventParticipants);
      const playoff = await seatedPlayoff(2);
      const bySeed = ((await seats.findForEvent(playoff.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));
      const [teamA, teamB, teamC] = playoff.teams;
      // The rows hold seeds 1-4 of their own (an old copy); the seats say A is 2, B is 1, and C and D hold none.
      await asWriteRoute(() => seats.setTeams([{ seatId: bySeed[0].seatId, participantId: teamB, teamSetAt: SET_AT }, { seatId: bySeed[1].seatId, participantId: teamA, teamSetAt: SET_AT }], [], []));
      const read = async () => (await field.findBySportEvent(playoff.eventId)).map((row) => [row.participantId, row.seedNumber ?? null]);

      expect(await read()).toEqual([[teamB, 1], [teamA, 2], [playoff.teams[2], null], [playoff.teams[3], null]]);
      const view = await field.findFieldForEvent({ sportEventId: playoff.eventId, sportLeagueId: playoff.sportLeagueId, playsField: false }, undefined);
      expect(view.map((row) => [row.entry.participantId, row.entry.seedNumber ?? null])).toEqual(await read());
      const scored = await field.findScoringFields([{ sportEventId: playoff.eventId, playsField: false }]);
      expect(scored.map((row) => [row.entry.participantId, row.entry.seedNumber ?? null, row.holdsSeat])).toEqual(view.map((row) => [row.entry.participantId, row.entry.seedNumber ?? null, row.holdsSeat]));
      expect(scored.map((row) => row.holdsSeat)).toEqual([true, true, false, false]);
      expect((await field.findBracketTeams([playoff.eventId])).map((team) => [team.participantId, team.seedNumber ?? null])).toEqual(await read());

      const fieldBefore = await prisma.sportEventParticipant.findMany({ where: { sportEventId: playoff.eventId }, select: { id: true, seedNumber: true, updatedAt: true }, orderBy: { id: 'asc' } });
      await seats.setTeams([{ seatId: bySeed[1].seatId, participantId: teamC, teamSetAt: SET_AT }], [], []);

      expect(await read()).toEqual([[teamB, 1], [teamC, 2], [teamA, null], [playoff.teams[3], null]]);
      expect(await prisma.sportEventParticipant.findMany({ where: { sportEventId: playoff.eventId }, select: { id: true, seedNumber: true, updatedAt: true }, orderBy: { id: 'asc' } })).toEqual(fieldBefore);
    });

    it('reads a seated field\'s seats once in a request, however often the field is read or checked for seats, and afresh after a seat write in it', async () => {
      const usage = new RequestQueryUsage();
      const prisma = appClientOver(countingQueries(getPrisma()));
      const seats = seatsOver(prisma);
      const field = integrationOwners(prisma).events.sportEventParticipants;
      const playoff = await seatedPlayoff(2);
      const bySeed = ((await seats.findForEvent(playoff.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));
      const [teamA, teamB] = playoff.teams;
      await asWriteRoute(() => seats.setTeams([{ seatId: bySeed[0].seatId, participantId: teamA, teamSetAt: SET_AT }], [], []), prisma);
      const seedOf = async (participantId: string) => (await field.findBySportEvent(playoff.eventId)).find((row) => row.participantId === participantId)?.seedNumber ?? null;

      const seen = await runWithReadMemo(() => runWithQueryUsage(usage, async () => {
        const first = await seedOf(teamA);
        const afterFirst = usage.queryCount;
        const again = await seedOf(teamA);
        const secondReadQueries = usage.queryCount - afterFirst;
        const beforeSeatedCheck = usage.queryCount;
        const seated = await field.isSeated(playoff.eventId) && usage.queryCount === beforeSeatedCheck;
        await asWriteRoute(() => seats.setTeams([{ seatId: bySeed[0].seatId, participantId: teamB, teamSetAt: SET_AT }], [], []), prisma);
        return { first, again, secondReadQueries, seated, afterWrite: await seedOf(teamB) };
      }));

      // The field rows and their seeds are both remembered for the request (#2371), so the second read costs nothing.
      expect(seen).toMatchObject({ first: 1, again: 1, secondReadQueries: 0, seated: true, afterWrite: 1 });
    });

    it('PrismaSportEventParticipantRepository.hasField is yes for an event with a field row and no for one with none', async () => {
      const field = integrationOwners().events.sportEventParticipants;
      const [fielded, bare] = [await seatedPlayoff(1), await seatedPlayoff(1)];
      await getPrisma().sportEventParticipant.deleteMany({ where: { sportEventId: bare.eventId } });

      await expect(field.hasField(fielded.eventId)).resolves.toBe(true);
      await expect(field.hasField(bare.eventId)).resolves.toBe(false);
    });

    it('answers a seated event\'s seated teams, the teams its filled seats hold and no other field row, null for an event with no seats, and with no read beyond the field\'s own in a request (#2971)', async () => {
      const usage = new RequestQueryUsage();
      const prisma = appClientOver(countingQueries(getPrisma()));
      const seats = seatsOver(prisma);
      const field = integrationOwners(prisma).events.sportEventParticipants;
      const playoff = await seatedPlayoff(2);
      const bySeed = ((await seats.findForEvent(playoff.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));
      const [teamA, teamB] = playoff.teams;
      // Two of the four seats hold a team; the field holds all four teams.
      await asWriteRoute(() => seats.setTeams([{ seatId: bySeed[0].seatId, participantId: teamA, teamSetAt: SET_AT }, { seatId: bySeed[1].seatId, participantId: teamB, teamSetAt: SET_AT }], [], []), prisma);

      const seen = await runWithReadMemo(() => runWithQueryUsage(usage, async () => {
        const fieldTeams = (await field.findBySportEvent(playoff.eventId)).map((row) => row.participantId);
        const afterField = usage.queryCount;
        const seated = await field.findSeatedTeams(playoff.eventId);
        return { fieldTeams, seated: [...(seated ?? [])].sort(), seatedQueries: usage.queryCount - afterField };
      }));

      expect(seen).toEqual({ fieldTeams: playoff.teams, seated: [teamA, teamB].sort(), seatedQueries: 0 });
      expect(await field.findSeatedTeams(randomUUID())).toBeNull();
    });

    it('refuses one Season team in two seats of one competition, on two of its slots', async () => {
      const prisma = getPrisma();
      const seats = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const playoff = await seatedPlayoff(1);
      const semifinalSeat = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: playoff.semifinalId }, orderBy: { seed: 'asc' } });
      const finalSlot = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: playoff.finalId }, select: { sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true } });
      const definitionSeat = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
        data: { sportLeagueCompetitionId: semifinalSeat.sportLeagueCompetitionId, sportLeagueCompetitionSlotId: finalSlot.sportLeagueCompetitionSlotId, seedGroupId: playoff.groupId, seed: 1, matchNumber: 1, startingSideNumber: 1 },
      });
      const finalSeat = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
        data: {
          sportLeagueId: playoff.sportLeagueId, sportLeagueCompetitionId: semifinalSeat.sportLeagueCompetitionId, sportLeagueCompetitionSlotId: finalSlot.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: playoff.finalId ?? '', sportLeagueSeasonId: playoff.sportLeagueSeasonId,
          sportLeagueSeasonCompetitionId: finalSlot.sportLeagueSeasonCompetitionId, isTestData: finalSlot.isTestData,
          definitionSeatId: definitionSeat.id, seedGroupId: playoff.groupId, seed: 1, matchNumber: 1, startingSideNumber: 1,
        },
      });
      await asWriteRoute(() => seats.setTeams([{ seatId: semifinalSeat.id, participantId: playoff.teams[0], teamSetAt: SET_AT }], [], []));

      await expect(seats.setTeams([{ seatId: finalSeat.id, participantId: playoff.teams[0], teamSetAt: SET_AT }], [], [])).rejects.toMatchObject({ code: 'P2002' });
      expect((await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findUniqueOrThrow({ where: { id: finalSeat.id } })).seasonTeamId).toBeNull();
    });

    it('seats a team on a real slot and on a test slot of the same Season competition, and reads a test slot\'s seats alone', async () => {
      const prisma = getPrisma();
      const seats = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const playoff = await seatedPlayoff(1);
      const semifinal = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: playoff.semifinalId }, select: { sportLeagueCompetitionSlotId: true } });
      const testSlot = await asWriteRouteCalls(integrationAdapters(getAppPrisma()).sportLeagueSeasons).createTestSlot({
        sportLeagueId: playoff.sportLeagueId, sportLeagueSeasonId: playoff.sportLeagueSeasonId, slotDefinitionId: semifinal.sportLeagueCompetitionSlotId,
        label: 'Seat test', start: { at: new Date('2027-01-10T00:00:00Z'), precision: StartPrecision.DATE_TIME }, end: null,
      });
      if (testSlot.outcome !== 'CREATED') throw new Error(`fixture: test slot ${testSlot.outcome}`);
      const realSeat = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: playoff.semifinalId, seed: 1 } });
      const testSeat = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: testSlot.slot.id, seed: 1 } });

      await asWriteRoute(() => seats.setTeams([{ seatId: realSeat.id, participantId: playoff.teams[0], teamSetAt: SET_AT }], [], []));
      await seats.setTeams([{ seatId: testSeat.id, participantId: playoff.teams[0], teamSetAt: SET_AT }], [], []);

      expect(testSeat).toMatchObject({ isTestData: true, sportLeagueSeasonCompetitionId: realSeat.sportLeagueSeasonCompetitionId });
      const testView = await seats.findForSeasonSlot(testSlot.slot.id);
      expect(testView?.seats.map((seat) => [seat.seatId, seat.participantId])).toEqual(
        (await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonCompetitionSlotId: testSlot.slot.id }, orderBy: [{ seed: 'asc' }, { id: 'asc' }] }))
          .map((seat) => [seat.id, seat.id === testSeat.id ? playoff.teams[0] : null]),
      );
    });
  });

  describe('findMatchHolders', () => {
    /**
     * The seated playoff synced from BALLDONTLIE's NBA, each team mapped by the feed id `team-<seed>`
     * except the seeds in `unmapped`, with every seat filled by its seed's team.
     */
    async function mappedPlayoff(semifinals: number, unmapped: ReadonlySet<number> = new Set()) {
      const prisma = getPrisma();
      const playoff = await seatedPlayoff(semifinals);
      const league = await prisma.sportLeagueParticipant.findUniqueOrThrow({ where: { id: playoff.teams[0] }, select: { sportLeagueId: true } });
      const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.sportLeagueId, 'nba');
      for (const [index, participantId] of playoff.teams.entries()) {
        const seed = index + 1;
        if (!unmapped.has(seed)) {
          await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId, sportLeagueId: league.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: `team-${String(seed)}` } });
        }
        const seasonTeam = await prisma.sportLeagueSeasonTeam.findUniqueOrThrow({ where: { sportLeagueSeasonId_participantId: { sportLeagueSeasonId: playoff.sportLeagueSeasonId, participantId } }, select: { id: true } });
        await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { sportLeagueSeasonCompetitionSlotId: playoff.semifinalId, seed }, data: { seasonTeamId: seasonTeam.id } });
      }
      return { ...playoff, sportLeagueProviderMappingId };
    }

    it('gives each first-round match its two seats\' teams by feed id, and a stored later match its two sides\' teams, leaving out a match with an empty side', async () => {
      const prisma = getPrisma();
      const playoff = await mappedPlayoff(2);
      const finalRound = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: playoff.eventId, roundNumber: 2 }, select: { id: true, sportEventSlotId: true } });
      const rows = await prisma.sportEventParticipant.findMany({ where: { sportEventId: playoff.eventId }, select: { id: true, participantId: true } });
      const rowOf = (seed: number) => rows.find((row) => row.participantId === playoff.teams[seed - 1])?.id ?? null;
      // Written as the feed's games are: a final with both teams, and one with a side still empty.
      const finalMatch = (matchNumber: number, teams: readonly [string | null, string | null]) => createMatchRow(prisma, {
        sportEventId: playoff.eventId, sportEventRoundId: finalRound.id, sportEventSlotId: finalRound.sportEventSlotId, matchNumber, teams, isNeutralSite: true,
      });
      await finalMatch(1, [rowOf(1), rowOf(3)]);
      await finalMatch(2, [rowOf(2), null]);

      const holders = await asWriteRouteCalls(seatsOver(getAppPrisma())).findMatchHolders(playoff.sportLeagueSeasonId, [playoff.semifinalId, playoff.finalId ?? ''], playoff.sportLeagueProviderMappingId);

      expect(holders).toEqual([
        { seasonSlotId: playoff.semifinalId, teamFeedIds: ['team-1', 'team-2'] },
        { seasonSlotId: playoff.semifinalId, teamFeedIds: ['team-3', 'team-4'] },
        { seasonSlotId: playoff.finalId, teamFeedIds: ['team-1', 'team-3'] },
      ]);
    });

    it('leaves out a match whose team the league\'s provider has no feed id for, and reads nothing for no slots', async () => {
      const repository = seatsOver(getAppPrisma());
      const playoff = await mappedPlayoff(2, new Set([4]));

      await expect(repository.findMatchHolders(playoff.sportLeagueSeasonId, [playoff.semifinalId], playoff.sportLeagueProviderMappingId))
        .resolves.toEqual([{ seasonSlotId: playoff.semifinalId, teamFeedIds: ['team-1', 'team-2'] }]);
      const { statements } = await recordStatements(() => repository.findMatchHolders(playoff.sportLeagueSeasonId, [], playoff.sportLeagueProviderMappingId));
      expect(statements).toHaveLength(0);
    });

    it('reads in the same number of statements for a bracket of twice the seats', async () => {
      const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const [small, large] = [await mappedPlayoff(2), await mappedPlayoff(4)];
      const { statements: smallStatements } = await recordStatements(() => repository.findMatchHolders(small.sportLeagueSeasonId, [small.semifinalId], small.sportLeagueProviderMappingId));
      const { result, statements: largeStatements } = await recordStatements(() => repository.findMatchHolders(large.sportLeagueSeasonId, [large.semifinalId], large.sportLeagueProviderMappingId));

      expect(result).toHaveLength(4);
      expect(largeStatements).toHaveLength(smallStatements.length);
    });
  });

  describe('readSeatSeeds', () => {
    it('reads two seated events\' seeds by team in one call, each event\'s own, and leaves an unseated event out', async () => {
      const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const [first, second] = [await seatedPlayoff(1), await seatedPlayoff(1)];
      for (const playoff of [first, second]) {
        const [seed1] = ((await repository.findForEvent(playoff.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));
        await asWriteRoute(() => repository.setTeams([{ seatId: seed1.seatId, participantId: playoff.teams[0], teamSetAt: SET_AT }], [], []));
      }
      const unseated = randomUUID();

      const seeds = await readSeatSeeds(asOwnerClient<'events'>(getAppPrisma()), integrationAdapters().eventSeasons, [first.eventId, second.eventId, unseated]);

      expect([...(seeds.get(first.eventId) ?? new Map())]).toEqual([[first.teams[0], 1]]);
      expect([...(seeds.get(second.eventId) ?? new Map())]).toEqual([[second.teams[0], 1]]);
      expect(seeds.has(unseated)).toBe(false);
    });
  });

  describe('EventSeasonReader.findSeatTeams', () => {
    it('answers one row a seat of the events asked, with its team and seed, an empty seat too, and none for an unseated event', async () => {
      const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const [mine, other] = [await seatedPlayoff(1), await seatedPlayoff(1)];
      const [seed1] = ((await repository.findForEvent(mine.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));
      await asWriteRoute(() => repository.setTeams([{ seatId: expectDefined(seed1).seatId, participantId: mine.teams[0], teamSetAt: SET_AT }], [], []));
      const { eventSeasons } = integrationAdapters();

      const seats = await eventSeasons.findSeatTeams([mine.eventId, randomUUID()]);

      expect(seats.map(({ seasonSlotId, participantId, seed }) => [seasonSlotId, participantId, seed]).sort((left, right) => Number(right[2]) - Number(left[2])))
        .toEqual([[mine.semifinalId, mine.teams[0], 1], [mine.semifinalId, null, null]]);
      expect(await eventSeasons.findSeatTeams([mine.eventId, other.eventId])).toHaveLength(4);
      expect(await eventSeasons.findSeatTeams([])).toEqual([]);
    });
  });

  describe('EventSeasonReader.findSeedGroups', () => {
    it('answers each seed group asked by its code, its own name and its name in the Season asked, in one statement, and none for no groups', async () => {
      const { eventId, groupId: id } = await seatedPlayoff(1);
      const { seasonSlot: { sportLeagueSeasonCompetitionId } } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { seasonSlot: { select: { sportLeagueSeasonCompetitionId: true } } } });
      const { code, name, seasonNames } = await getPrisma().sportLeagueCompetitionSeedGroup.findUniqueOrThrow({ where: { id }, select: { code: true, name: true, seasonNames: { select: { sportLeagueSeasonCompetitionId: true, name: true } } } });
      const seasonName = seasonNames.find((each) => each.sportLeagueSeasonCompetitionId === sportLeagueSeasonCompetitionId)?.name;
      const { eventSeasons } = integrationAdapters();

      const found = await recordStatements(() => eventSeasons.findSeedGroups([id, id, randomUUID()].map((seedGroupId) => ({ seedGroupId, sportLeagueSeasonCompetitionId }))));
      const none = await recordStatements(() => eventSeasons.findSeedGroups([]));

      expect([...found.result.keys()]).toEqual([id]);
      expect(found.result.get(id)).toMatchObject({ code, name });
      expect(found.result.get(id)?.seasonNames.get(sportLeagueSeasonCompetitionId)).toBe(seasonName);
      expect(found.statements).toHaveLength(1);
      expect(none).toMatchObject({ result: new Map(), statements: [] });
    });
  });

  it('EventSeasonReader.findSeedGroups reads a group\'s name in a Season once a request, and again after setSeasonSeedGroupNames names it, and answers no name for a Season that has not named it', async () => {
    const { eventId, groupId } = await seatedPlayoff(1);
    const { seasonSlot } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { seasonSlot: { select: { sportLeagueSeasonCompetitionId: true, definition: { select: { sportLeagueCompetitionId: true } } } } } });
    const { eventSeasons, bracketSeats } = integrationAdapters();
    const nameNow = async () => (await eventSeasons.findSeedGroups([{ seedGroupId: groupId, sportLeagueSeasonCompetitionId: seasonSlot.sportLeagueSeasonCompetitionId }])).get(groupId)?.seasonNames.get(seasonSlot.sportLeagueSeasonCompetitionId);

    await runWithReadMemo(async () => {
      const before = await nameNow();
      expect((await recordStatements(nameNow)).statements).toHaveLength(0);
      await asWriteRoute(() => bracketSeats.setSeasonSeedGroupNames({ sportLeagueSeasonCompetitionId: seasonSlot.sportLeagueSeasonCompetitionId, sportLeagueCompetitionId: seasonSlot.definition.sportLeagueCompetitionId }, [{ seedGroupId: groupId, name: 'Renamed' }]));

      expect(before).not.toBe('Renamed');
      await expect(nameNow()).resolves.toBe('Renamed');
      const elsewhere = await eventSeasons.findSeedGroups([{ seedGroupId: groupId, sportLeagueSeasonCompetitionId: randomUUID() }]);
      expect(elsewhere.get(groupId)?.seasonNames).toEqual(new Map());
    });
  });

  describe('findForSeasonSlot', () => {
    /** A seated playoff with a test slot on its semifinal's definition, which copies the definition's seats. */
    async function withTestSlot() {
      const prisma = getPrisma();
      const playoff = await seatedPlayoff(1);
      const semifinal = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: playoff.semifinalId }, select: { sportLeagueCompetitionSlotId: true } });
      const createAnother = async () => {
        const created = await asWriteRouteCalls(integrationAdapters(getAppPrisma()).sportLeagueSeasons).createTestSlot({
          sportLeagueId: playoff.sportLeagueId, sportLeagueSeasonId: playoff.sportLeagueSeasonId, slotDefinitionId: semifinal.sportLeagueCompetitionSlotId,
          label: `Case ${randomUUID().slice(0, 8)}`, start: { at: new Date('2027-01-10T00:00:00Z'), precision: StartPrecision.DATE_TIME }, end: null,
        });
        if (created.outcome !== 'CREATED') throw new Error(`fixture: test slot ${created.outcome}`);
        return created.slot.id;
      };
      return { playoff, testSlotId: await createAnother(), createAnother };
    }
    const slotsOf = (read: { seats: ReadonlyArray<{ slotId: string }> } | null) => [...new Set(read?.seats.map((seat) => seat.slotId))];

    it('[real-slot] reads the real slots\' seats of the Season competition and leaves a test slot\'s seats out', async () => {
      const { playoff, testSlotId } = await withTestSlot();

      const read = await asWriteRouteCalls(seatsOver(getAppPrisma())).findForSeasonSlot(playoff.semifinalId);

      expect(slotsOf(read)).toEqual([playoff.semifinalId]);
      expect(slotsOf(read)).not.toContain(testSlotId);
    });

    it('[lone-test-slot] reads a test slot no event plays by its own seats alone, leaving the real slot\'s out', async () => {
      const { testSlotId } = await withTestSlot();

      const read = await asWriteRouteCalls(seatsOver(getAppPrisma())).findForSeasonSlot(testSlotId);

      expect(slotsOf(read)).toEqual([testSlotId]);
      expect(read?.seats).toHaveLength(2);
    });

    it('[test-event-slot] reads a test slot its test event plays by every slot of that event, leaving the real slot\'s seats out', async () => {
      const prisma = getPrisma();
      const { playoff, testSlotId, createAnother } = await withTestSlot();
      const otherTestSlotId = await createAnother();
      const event = await prisma.sportEvent.create({
        data: { sportLeagueId: playoff.sportLeagueId, sportLeagueSeasonId: playoff.sportLeagueSeasonId, name: 'Case test event', startDate: expectDefined(eventDatesFromSlots([{ startsAt: new Date('2027-01-10T00:00:00Z'), endsAt: null, endsAtPrecision: null }])).startDate },
      });
      const playedBy = (seasonSlotId: string) => ({ sportEventId: event.id, sportLeagueSeasonId: playoff.sportLeagueSeasonId, seasonSlotId });
      await asWriteRouteCalls(integrationAdapters(getAppPrisma()).slotPlayWriter).takeSlots([playedBy(testSlotId), playedBy(otherTestSlotId)]);

      const read = await asWriteRouteCalls(seatsOver(getAppPrisma())).findForSeasonSlot(testSlotId);

      expect(read?.event).toMatchObject({ id: event.id });
      expect(slotsOf(read).sort()).toEqual([testSlotId, otherTestSlotId].sort());
      expect(slotsOf(read)).not.toContain(playoff.semifinalId);
    });

    it('reads a Season slot\'s seats, its competition\'s seed groups, the Season\'s teams by name with their conference, and the draft event playing it', async () => {
      const playoff = await seatedPlayoff(2);

      const read = await asWriteRouteCalls(seatsOver(getAppPrisma())).findForSeasonSlot(playoff.semifinalId);

      expect(read).toMatchObject({ seasonSlotId: playoff.semifinalId, sportLeagueId: playoff.sportLeagueId, event: { id: playoff.eventId, isDraft: true } });
      expect(read?.seats.map((seat) => [seat.slotId, seat.seed, seat.matchNumber, seat.participantId])).toEqual([1, 2, 3, 4].map((seed) => [playoff.semifinalId, seed, Math.ceil(seed / 2), null]));
      expect(read?.seedGroups).toEqual([{ id: playoff.groupId, code: 'LEAGUE', name: 'Seat League', conferenceId: null, namedPerSeason: false, seasonName: null }]);
      expect(read?.teams).toEqual(playoff.teams.map((participantId, index) => ({ participantId, name: `Seat Team ${String(index + 1)}`, conferenceId: playoff.conferenceId, feedId: null })));
      // Every slot of the competition in play order, the final too, though no seat is on it: what the bracket is drawn on (#3407).
      expect(read?.competitionSlots.map(({ kindDefinition }) => kindDefinition.code)).toEqual([SlotKind.SEMIFINAL, SlotKind.FINAL]);
      // A league with no selected provider has no provider seeds to load.
      expect(read).toMatchObject({ providerSeeds: ProviderPlayoffSeeds.NOT_SENT, providerSeasonId: null });
    });

    it('reads whether the league\'s selected provider sends seeds, the provider\'s id for the Season, and each Season team\'s feed id at that provider', async () => {
      const prisma = getPrisma();
      const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const sent = await seatedPlayoff(1);
      const mappingId = await syncLeagueTo(prisma, sent.sportLeagueId, 'wnba');
      await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: sent.sportLeagueId, sportLeagueSeasonId: sent.sportLeagueSeasonId, sportLeagueProviderMappingId: mappingId, providerSeasonId: '2026' } });
      await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: sent.teams[0], sportLeagueId: sent.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: 'team-1' } });

      const read = await repository.findForSeasonSlot(sent.semifinalId);

      expect(read).toMatchObject({ providerSeeds: ProviderPlayoffSeeds.SENT, providerSeasonId: '2026' });
      expect(read?.teams.map((team) => team.feedId)).toEqual(['team-1', null]);

      // The NBA's provider league sends no seeds, and this Season has no id there.
      const notSent = await seatedPlayoff(1);
      await syncLeagueTo(prisma, notSent.sportLeagueId, 'nba');
      await expect(repository.findForSeasonSlot(notSent.semifinalId)).resolves.toMatchObject({ providerSeeds: ProviderPlayoffSeeds.NOT_SENT, providerSeasonId: null });
    });

    it('reads the selected provider\'s group value as the slot\'s own competition\'s group, though another competition of the league has a group with the same value there', async () => {
      const prisma = getPrisma();
      const playoff = await seatedPlayoff(1);
      const sportLeagueProviderMappingId = await syncLeagueTo(prisma, playoff.sportLeagueId, 'wnba');
      const own = await prisma.sportLeagueCompetitionSeedGroup.findUniqueOrThrow({ where: { id: playoff.groupId }, select: { sportLeagueCompetitionId: true, code: true, competition: { select: { sportLeaguePhaseId: true, leaguePhase: true } } } });
      const other = await prisma.sportLeagueCompetition.create({
        data: { sportLeagueId: playoff.sportLeagueId, sportLeaguePhaseId: own.competition.sportLeaguePhaseId, leaguePhase: own.competition.leaguePhase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'OTHER_CUP', orderIndex: 99 },
        select: { id: true },
      });
      const otherGroup = await prisma.sportLeagueCompetitionSeedGroup.create({
        data: { sportLeagueId: playoff.sportLeagueId, sportLeagueCompetitionId: other.id, code: own.code, name: 'Other cup', description: 'The other cup, seeded as one.', orderIndex: 1, namedPerSeason: false },
        select: { id: true },
      });
      await prisma.sportLeagueCompetitionSeedGroupProviderMapping.createMany({ data: [
        { sportLeagueId: playoff.sportLeagueId, sportLeagueProviderMappingId, sportLeagueCompetitionId: other.id, seedGroupId: otherGroup.id, providerValue: 'GROUP_1' },
        { sportLeagueId: playoff.sportLeagueId, sportLeagueProviderMappingId, sportLeagueCompetitionId: own.sportLeagueCompetitionId, seedGroupId: playoff.groupId, providerValue: 'GROUP_1' },
      ] });

      const read = await asWriteRouteCalls(seatsOver(getAppPrisma())).findForSeasonSlot(playoff.semifinalId);

      expect(read?.providerGroupValues).toEqual(new Map([['GROUP_1', playoff.groupId]]));
    });

    it('reads a slot no event plays with no event, a released event as not a draft, and nothing for a slot that does not exist', async () => {
      const prisma = getPrisma();
      const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const playoff = await seatedPlayoff(1);

      await prisma.sportEvent.update({ where: { id: playoff.eventId }, data: { status: SportEventStatus.SCHEDULED } });
      expect((await repository.findForSeasonSlot(playoff.semifinalId))?.event).toEqual({ id: playoff.eventId, isDraft: false });
      await prisma.sportEventRound.deleteMany({ where: { sportEventId: playoff.eventId } });
      await prisma.sportEventSlot.deleteMany({ where: { sportEventId: playoff.eventId } });
      expect((await repository.findForSeasonSlot(playoff.semifinalId))?.event).toBeNull();
      await expect(repository.findForSeasonSlot(randomUUID())).resolves.toBeNull();
    });

    it('reads in the same number of statements for twice the seats and Season teams', async () => {
      const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const [small, large] = [await seatedPlayoff(2), await seatedPlayoff(4)];
      const { statements: smallStatements } = await recordStatements(() => repository.findForSeasonSlot(small.semifinalId));
      const { result, statements: largeStatements } = await recordStatements(() => repository.findForSeasonSlot(large.semifinalId));

      expect(result?.seats).toHaveLength(8);
      expect(result?.teams).toHaveLength(8);
      expect(largeStatements).toHaveLength(smallStatements.length);
    });
  });

  describe('a seed group\'s name each Season (10h.2f)', () => {
    /** A playoff whose one group takes a name each Season, with the ids the names write is scoped by. */
    async function namedPlayoff() {
      const prisma = getPrisma();
      const playoff = await seatedPlayoff(1);
      await prisma.sportLeagueCompetitionSeedGroup.update({ where: { id: playoff.groupId }, data: { namedPerSeason: true } });
      const read = await asWriteRouteCalls(seatsOver(getAppPrisma())).findForSeasonSlot(playoff.semifinalId);
      if (read === null) throw new Error('fixture: no Season slot');
      return { ...playoff, target: { sportLeagueSeasonCompetitionId: read.sportLeagueSeasonCompetitionId, sportLeagueCompetitionId: read.sportLeagueCompetitionId } };
    }

    it('names a group for the slot\'s Season, renames it in place, then clears it, the slot\'s read giving each name as it stands', async () => {
      const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const playoff = await namedPlayoff();
      const seasonNameOf = async () => (await repository.findForSeasonSlot(playoff.semifinalId))?.seedGroups.map((group) => [group.namedPerSeason, group.seasonName]);

      expect(await seasonNameOf()).toEqual([[true, null]]);
      await asWriteRoute(() => repository.setSeasonSeedGroupNames(playoff.target, [{ seedGroupId: playoff.groupId, name: 'South' }]));
      expect(await seasonNameOf()).toEqual([[true, 'South']]);
      await repository.setSeasonSeedGroupNames(playoff.target, [{ seedGroupId: playoff.groupId, name: 'East' }]);
      expect(await seasonNameOf()).toEqual([[true, 'East']]);
      expect(await getPrisma().sportLeagueSeasonCompetitionSeedGroup.count({ where: { seedGroupId: playoff.groupId } })).toBe(1);
      await repository.setSeasonSeedGroupNames(playoff.target, [{ seedGroupId: playoff.groupId, name: null }]);
      expect(await seasonNameOf()).toEqual([[true, null]]);
    });

    it('[leaves-others] PrismaBracketSeatRepository.setSeasonSeedGroupNames clears its own Season\'s group name, leaving another playoff\'s Season name', async () => {
      const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const mine = await namedPlayoff();
      const other = await namedPlayoff();
      await asWriteRoute(() => repository.setSeasonSeedGroupNames(mine.target, [{ seedGroupId: mine.groupId, name: 'South' }]));
      await repository.setSeasonSeedGroupNames(other.target, [{ seedGroupId: other.groupId, name: 'West' }]);

      await repository.setSeasonSeedGroupNames(mine.target, [{ seedGroupId: mine.groupId, name: null }]);

      expect((await repository.findForSeasonSlot(mine.semifinalId))?.seedGroups.map((group) => group.seasonName)).toEqual([null]);
      expect((await repository.findForSeasonSlot(other.semifinalId))?.seedGroups.map((group) => group.seasonName)).toEqual(['West']);
    });

    it('refuses, at the database, a Season name for a group of another competition than its Season competition\'s', async () => {
      const repository = asWriteRouteCalls(seatsOver(getAppPrisma()));
      const [named, other] = [await namedPlayoff(), await namedPlayoff()];

      await asWriteRoute(() => expect(repository.setSeasonSeedGroupNames(named.target, [{ seedGroupId: other.groupId, name: 'South' }])).rejects.toThrow());
      expect(await getPrisma().sportLeagueSeasonCompetitionSeedGroup.count({ where: { seedGroupId: other.groupId } })).toBe(0);
    });

    it('writes nothing for no names', async () => {
      const repository = seatsOver(getAppPrisma());
      const playoff = await namedPlayoff();
      const { statements } = await recordStatements(() => repository.setSeasonSeedGroupNames(playoff.target, []));

      expect(statements).toEqual([]);
    });
  });

  describe('the sport catalog\'s own reads of the seats', () => {
    const MADE_UP = randomUUID();

    it('PrismaBracketSeatRepository.findSlotSeats answers the seats of each slot asked for, each naming its slot, and none for a slot without any, in one statement however many slots', async () => {
      const [mine, other] = [await seatedPlayoff(1), await seatedPlayoff(2)];
      const { bracketSeats } = integrationAdapters();
      const slotIds = [mine.semifinalId, expectDefined(mine.finalId)];

      const { result, statements } = await recordStatements(() => bracketSeats.findSlotSeats(slotIds));
      const { result: more, statements: moreStatements } = await recordStatements(() => bracketSeats.findSlotSeats([...slotIds, other.semifinalId, MADE_UP]));

      expect(new Set(result.map((seat) => `${seat.slotId} ${String(seat.seed)}`))).toEqual(new Set([`${mine.semifinalId} 1`, `${mine.semifinalId} 2`]));
      expect(result).toHaveLength(2);
      expect(more.filter((seat) => seat.slotId === other.semifinalId)).toHaveLength(4);
      expect([statements.length, moreStatements.length]).toEqual([1, 1]);
      await expect(bracketSeats.findSlotSeats([])).resolves.toEqual([]);
    });

    it('PrismaBracketSeatRepository.findPublishedSeatsOfCompetitions answers every published seat of the competition a slot definition is in, whichever slot was named, no other competition\'s, and none for a competition without seats, in one statement', async () => {
      const definitions = await getPrisma().sportLeagueCompetitionSlot.findMany({
        where: { sportLeague: { urlSegment: { in: ['nfl', 'ncaamf', 'pga'] } } },
        select: { id: true, slotKind: true, sportLeagueCompetitionId: true, competition: { select: { code: true } }, sportLeague: { select: { urlSegment: true } } },
      });
      const slotOf = (urlSegment: string, slotKind: string, code?: string) => expectDefined(definitions.find((each) => each.sportLeague.urlSegment === urlSegment && each.slotKind === slotKind && (code === undefined || each.competition.code === code)));
      // The Super Bowl's slot has no seat of its own: its competition's seats are on the first two rounds.
      const [superBowl, cfpFinal, golf] = [slotOf('nfl', 'FINAL'), slotOf('ncaamf', 'FINAL', 'CFP'), slotOf('pga', 'TOURNAMENT')];
      const { bracketSeats } = integrationAdapters();

      const { result: nfl, statements } = await recordStatements(() => bracketSeats.findPublishedSeatsOfCompetitions([superBowl.id, golf.id]));
      const both = await bracketSeats.findPublishedSeatsOfCompetitions([superBowl.id, cfpFinal.id]);

      expect([...nfl.keys()]).toEqual([superBowl.sportLeagueCompetitionId]);
      const seats = expectDefined(nfl.get(superBowl.sportLeagueCompetitionId));
      expect(seats.map((seat) => seat.seed ?? 0).sort((left, right) => left - right)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7]);
      expect(seats.filter((seat) => seat.seed === 1).map((seat) => seat.slotKind)).toEqual(['QUARTERFINAL', 'QUARTERFINAL']);
      expect(new Set(seats.map((seat) => seat.seedGroupId)).size).toBe(2);
      expect([both.size, both.get(cfpFinal.sportLeagueCompetitionId)?.length]).toEqual([2, 12]);
      expect(statements).toHaveLength(1);
      await expect(bracketSeats.findPublishedSeatsOfCompetitions([])).resolves.toEqual(new Map());
    });

    it('PrismaBracketSeatRepository.findSlotBrackets answers the slots\' seats with where their competition\'s field comes from and its seed groups named by competition, and no group for slots with no seat', async () => {
      const [mine, other] = [await seatedPlayoff(1), await seatedPlayoff(1)];
      const { bracketSeats } = integrationAdapters();

      const brackets = await bracketSeats.findSlotBrackets([mine.semifinalId, other.semifinalId]);

      expect(new Map(brackets.slots.map((slot) => [slot.seasonSlotId, [slot.fieldSource, slot.seats.length]]))).toEqual(new Map([[mine.semifinalId, ['FEED', 2]], [other.semifinalId, ['FEED', 2]]]));
      const competitionOf = (slotId: string) => brackets.slots.find((slot) => slot.seasonSlotId === slotId)?.sportLeagueCompetitionId;
      expect(new Map(brackets.seedGroups.map((group) => [group.id, group.sportLeagueCompetitionId]))).toEqual(new Map([[mine.groupId, competitionOf(mine.semifinalId)], [other.groupId, competitionOf(other.semifinalId)]]));
      expect(brackets.playInLinks).toEqual([]);
      await expect(bracketSeats.findSlotBrackets([expectDefined(mine.finalId)])).resolves.toMatchObject({ seedGroups: [], playInLinks: [] });
      await expect(bracketSeats.findSlotBrackets([])).resolves.toEqual({ slots: [], seedGroups: [], playInLinks: [] });
    });

    it('PrismaBracketSeatRepository.isEventSeatsFed is true only for an event with a seat in a competition whose field its seats give', async () => {
      const prisma = getPrisma();
      const [seatsFed, feedFed] = [await seatedPlayoff(1), await seatedPlayoff(1)];
      const slot = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seatsFed.semifinalId }, select: { definition: { select: { sportLeagueCompetitionId: true } } } });
      await prisma.sportLeagueCompetition.update({ where: { id: slot.definition.sportLeagueCompetitionId }, data: { fieldSource: 'SEATS' } });
      const { bracketSeats } = integrationAdapters();

      await expect(bracketSeats.isEventSeatsFed(seatsFed.eventId)).resolves.toBe(true);
      await expect(bracketSeats.isEventSeatsFed(feedFed.eventId)).resolves.toBe(false);
      await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueSeasonCompetitionSlotId: seatsFed.semifinalId } });
      await expect(bracketSeats.isEventSeatsFed(seatsFed.eventId)).resolves.toBe(false);
    });

    it('PrismaBracketSeatRepository.findSeatedPairs answers a match only once both its seats hold a team, in side order, and nothing for no slots', async () => {
      const playoff = await seatedPlayoff(2);
      const seats = ((await seatsOver().findForEvent(playoff.eventId))?.seats ?? []).sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0));
      const { bracketSeats } = integrationAdapters();
      const seatTeam = (index: number) => ({ seatId: expectDefined(seats[index]).seatId, participantId: expectDefined(playoff.teams[index]), teamSetAt: SET_AT });
      // Match 1 has both its teams, match 2 one.
      await asWriteRoute(() => bracketSeats.setTeams([seatTeam(0), seatTeam(1), seatTeam(2)], [], []));

      await expect(bracketSeats.findSeatedPairs([playoff.semifinalId, expectDefined(playoff.finalId)])).resolves.toEqual([{ seasonSlotId: playoff.semifinalId, participantIds: [playoff.teams[0], playoff.teams[1]] }]);
      await expect(bracketSeats.findSeatedPairs([])).resolves.toEqual([]);
    });
  });

  it('PrismaSlotPlayReader.findRounds answers each event\'s rounds with the slot each is played in, in one statement for several events as for one, and none for no events', async () => {
    const [mine, other] = [await seatedPlayoff(1), await seatedPlayoff(1)];
    const { slotPlays } = integrationAdapters();

    const { result: one, statements: oneStatement } = await recordStatements(() => slotPlays.findRounds([mine.eventId]));
    const { result: two, statements: twoStatements } = await recordStatements(() => slotPlays.findRounds([mine.eventId, other.eventId]));

    expect(one).toEqual([
      { sportEventId: mine.eventId, roundNumber: 1, seasonSlotId: mine.semifinalId },
      { sportEventId: mine.eventId, roundNumber: 2, seasonSlotId: mine.finalId },
    ]);
    expect(two).toHaveLength(4);
    expect([oneStatement.length, twoStatements.length]).toEqual([1, 1]);
    await expect(slotPlays.findRounds([])).resolves.toEqual([]);
  });

  it('PrismaSlotPlayReader.findPairedMatches answers a slot\'s stored match with both sides set, leaving out one with an open side and another slot\'s', async () => {
    const prisma = getPrisma();
    const [mine, other] = [await seatedPlayoff(1), await seatedPlayoff(1)];
    const storeFinal = async (playoff: typeof mine, matchNumber: number, open = false) => {
      const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: playoff.eventId, roundNumber: 2 }, select: { id: true, sportEventSlotId: true } });
      const rows = await prisma.sportEventParticipant.findMany({ where: { sportEventId: playoff.eventId }, select: { id: true, participantId: true } });
      const rowOf = (index: number) => expectDefined(rows.find((row) => row.participantId === playoff.teams[index])).id;
      await createMatchRow(prisma, { sportEventId: playoff.eventId, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber, teams: [rowOf(0), open ? null : rowOf(1)], isNeutralSite: true });
    };
    await storeFinal(mine, 1);
    await storeFinal(mine, 2, true);
    await storeFinal(other, 1);
    const { slotPlays } = integrationAdapters();

    await expect(slotPlays.findPairedMatches(mine.sportLeagueSeasonId, [mine.semifinalId, expectDefined(mine.finalId)])).resolves.toEqual([{ seasonSlotId: mine.finalId, participantIds: [mine.teams[0], mine.teams[1]] }]);
    await expect(slotPlays.findPairedMatches(mine.sportLeagueSeasonId, [])).resolves.toEqual([]);
  });
});
