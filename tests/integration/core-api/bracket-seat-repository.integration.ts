/**
 * The Prisma adapter for a postseason event's bracket seats (#2182) against real Postgres: the
 * event's rounds with their Season slots' seats and its competition's seed groups, read in a fixed
 * number of statements however many seats there are, and the write that sets seats' teams. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { SlotKind, SlotPairing, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaBracketSeatRepository } from '../../../packages/core-api/src/adapters/prisma-bracket-seat-repository';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { recordStatements } from '../statement-log';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { eventRoundSlots, fixtureSeasonId } from '../../support/event-edition';
import { deleteTestSportLeagues } from '../../support/test-slots';

const leagues: string[] = [];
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
  const event = await prisma.sportEvent.create({
    data: { sportLeagueId: league.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, league.id, 2026), name: 'Seat Playoffs', startDate, status: SportEventStatus.DRAFT },
  });
  const eventSlotIds = await eventRoundSlots(prisma, event.id, [{ slotKind: SlotKind.SEMIFINAL }, { slotKind: SlotKind.FINAL }]);
  for (const [index, sportEventSlotId] of eventSlotIds.entries()) {
    await prisma.sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId, roundNumber: index + 1, scheduledDate: startDate } });
  }
  const seasonSlots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
    where: { eventSlot: { sportEventId: event.id } },
    select: { id: true, sportLeagueCompetitionSlotId: true, definition: { select: { slotKind: true, sportLeagueCompetitionId: true } } },
  });
  const semifinal = seasonSlots.find((slot) => slot.definition.slotKind === SlotKind.SEMIFINAL);
  if (semifinal === undefined) throw new Error('fixture: no semifinal slot');
  const competitionId = semifinal.definition.sportLeagueCompetitionId;
  const group = await prisma.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId: league.id, sportLeagueCompetitionId: competitionId, code: 'LEAGUE', name: 'Seat League', description: 'The whole league, seeded as one.', orderIndex: 1 },
  });
  const teams = [];
  for (let seed = 1; seed <= semifinals * 2; seed += 1) {
    const definitionSeat = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
      data: { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: semifinal.sportLeagueCompetitionSlotId, seedGroupId: group.id, seed, matchNumber: Math.ceil(seed / 2), startingSideNumber: 2 - (seed % 2) },
    });
    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
      data: {
        sportLeagueId: league.id, sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: semifinal.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: semifinal.id,
        definitionSeatId: definitionSeat.id, seedGroupId: group.id, seed, matchNumber: definitionSeat.matchNumber, startingSideNumber: definitionSeat.startingSideNumber,
      },
    });
    const team = await prisma.participant.create({ data: { sportLeagueId: league.id, name: `Seat Team ${String(seed)}`, participantType: 'TEAM' } });
    await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: team.id, seedNumber: seed } });
    teams.push(team.id);
  }
  return { eventId: event.id, semifinalId: semifinal.id, finalId: seasonSlots.find((slot) => slot !== semifinal)?.id, groupId: group.id, teams };
}

describe('PrismaBracketSeatRepository', () => {
  it('reads the event\'s rounds by number with their Season slots\' kind and pairing, each seat on its Season slot, and the competition\'s seed group', async () => {
    const playoff = await seatedPlayoff(2);
    const read = await new PrismaBracketSeatRepository(getPrisma()).findForEvent(playoff.eventId);

    expect(read?.rounds).toEqual([
      { roundNumber: 1, seasonSlotId: playoff.semifinalId, slotKind: SlotKind.SEMIFINAL, pairing: SlotPairing.FIXED },
      { roundNumber: 2, seasonSlotId: playoff.finalId, slotKind: SlotKind.FINAL, pairing: SlotPairing.FIXED },
    ]);
    expect(read?.seats.map((seat) => [seat.slotId, seat.seed, seat.matchNumber, seat.startingSideNumber, seat.participantId]).sort()).toEqual([
      [playoff.semifinalId, 1, 1, 1, null], [playoff.semifinalId, 2, 1, 2, null], [playoff.semifinalId, 3, 2, 1, null], [playoff.semifinalId, 4, 2, 2, null],
    ]);
    expect(read?.seedGroups).toEqual([{ id: playoff.groupId, name: 'Seat League', conferenceId: null }]);
    expect(read?.teamConferences).toEqual([]);
  });

  it('reads in the same number of statements for a bracket of twice the seats', async () => {
    const repository = new PrismaBracketSeatRepository(getPrisma());
    const [small, large] = [await seatedPlayoff(2), await seatedPlayoff(4)];
    const { statements: smallStatements } = await recordStatements(() => repository.findForEvent(small.eventId));
    const { result, statements: largeStatements } = await recordStatements(() => repository.findForEvent(large.eventId));

    expect(result?.seats).toHaveLength(8);
    expect(largeStatements).toHaveLength(smallStatements.length);
    expect(largeStatements).toHaveLength(8);
  });

  it('reads nothing for an event none of whose slots has a seat', async () => {
    const prisma = getPrisma();
    const playoff = await seatedPlayoff(1);
    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueSeasonCompetitionSlotId: playoff.semifinalId } });
    await expect(new PrismaBracketSeatRepository(prisma).findForEvent(playoff.eventId)).resolves.toBeNull();
  });

  it('sets seats\' teams, swapping two seats\' teams in one write though a team holds one seat per slot', async () => {
    const prisma = getPrisma();
    const repository = new PrismaBracketSeatRepository(prisma);
    const playoff = await seatedPlayoff(1);
    const seats = (await repository.findForEvent(playoff.eventId))?.seats ?? [];
    const [first, second] = seats.sort((left, right) => left.seed - right.seed);
    const [teamA, teamB] = playoff.teams;

    await repository.setTeams([{ seatId: first.seatId, participantId: teamA }, { seatId: second.seatId, participantId: teamB }]);
    await repository.setTeams([{ seatId: first.seatId, participantId: teamB }, { seatId: second.seatId, participantId: teamA }]);

    const held = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonCompetitionSlotId: playoff.semifinalId }, select: { seed: true, participantId: true }, orderBy: { seed: 'asc' } });
    expect(held).toEqual([{ seed: 1, participantId: teamB }, { seed: 2, participantId: teamA }]);
  });

  it('reads nothing for an event that does not exist, writes nothing for no changes, and clears a seat whose team is set to none', async () => {
    const prisma = getPrisma();
    const repository = new PrismaBracketSeatRepository(prisma);
    await expect(repository.findForEvent(randomUUID())).resolves.toBeNull();
    const playoff = await seatedPlayoff(1);
    const [first] = ((await repository.findForEvent(playoff.eventId))?.seats ?? []).sort((left, right) => left.seed - right.seed);
    await repository.setTeams([{ seatId: first.seatId, participantId: playoff.teams[0] }]);

    const { statements } = await recordStatements(() => repository.setTeams([]));
    await repository.setTeams([{ seatId: first.seatId, participantId: null }]);

    expect(statements).toHaveLength(0);
    await expect(prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findUniqueOrThrow({ where: { id: first.seatId }, select: { participantId: true } })).resolves.toEqual({ participantId: null });
  });
});
