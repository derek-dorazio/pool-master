import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, PredictionVoidReason, entrySlotIdsOf } from '@poolmaster/shared/domain';
import { PrismaContestEntryRepository, PrismaContestEntryRoundMatchPredictionRepository, PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, createTestUser, getAppPrisma, getPrisma, integrationSportEventServices, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { createContestRow } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { SYNCED_PROVIDER_ID } from '../../support/league-sync';
import { KICKOFF, playInPlayoff, toSeat } from '../play-in-playoff';

// A bracket pick of a play-in-fed side names the seat, never a play-in team (10h.2f.2), against
// real Postgres: the table holds a team or a seat, exactly one; a seat pick is saved and read back
// as its seat; and a link correction that re-points a seat voids the picks of it.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The play-in playoff loaded with its links (the 4 seat fed by play-in 1, the 3 by play-in 2), a bracket contest on it and one entry. */
async function seatPickBracket() {
  const fixture = await playInPlayoff();
  const { seats, providerGames } = integrationSportEventServices();
  await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin');
  await providerGames.afterFieldLoad({ sportEventId: fixture.event.id, providerId: SYNCED_PROVIDER_ID, externalId: fixture.externalId, games: [] });
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Seat Picker ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `SEAT${suffix.toUpperCase()}`, name: `Seat Pick League ${suffix}` } });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Seat Pickers ${suffix}` } });
  const contest = await createContestRow(prisma, new PrismaContestRepository(getAppPrisma()), {
    leagueId: league.id, sportEventIds: [fixture.event.id], name: `Bracket ${suffix}`, status: ContestStatus.OPEN, contestType: ContestType.BRACKET,
  });
  const created = await new PrismaContestEntryRepository(getAppPrisma()).create(
    { contestId: contest.id, squadId: squad.id, nameOf: () => 'Seat Pickers', contestSeasonSlotIds: entrySlotIdsOf(contest) },
    { entriesPerContest: () => null, entriesPerSquad: null },
  );
  if (created.status !== 'created') throw new Error(`seed: entry refused (${created.status})`);
  // Semifinal 1's side 2 is the 4 seat, fed by play-in 1.
  const semifinal = await prisma.sportEventRoundMatch.findFirstOrThrow({
    where: { sportEventId: fixture.event.id, matchNumber: 1, sportEventRound: { roundNumber: 2 } },
    select: { id: true, sides: { where: { sideNumber: 2 }, select: { id: true } } },
  });
  const fedSideId = expectDefined(semifinal.sides.at(0)).id;
  return { fixture, seats, entryId: created.entry.id, semifinalId: semifinal.id, fedSideId };
}

/** A pick row as the repository's save leaves one, written straight to the table. */
const pickRow = (place: { entryId: string; semifinalId: string; fedSideId: string }, holder: { sportEventParticipantId: string | null; fedSeasonSeatId: string | null }) => ({
  contestEntryId: place.entryId, sportEventRoundMatchId: place.semifinalId, sportEventRoundMatchSideId: place.fedSideId, ...holder, pickedAt: KICKOFF,
});

describe('a bracket pick of a play-in-fed seat (10h.2f.2)', () => {
  it('holds exactly one of a team and a seat per pick in the database: both, or neither, is refused', async () => {
    const place = await seatPickBracket();
    const { fixture } = place;
    const picks = getPrisma().contestEntryRoundMatchPrediction;

    await expect(picks.create({ data: pickRow(place, { sportEventParticipantId: fixture.playInTeams[0].rowId, fedSeasonSeatId: fixture.seedSeat[4] }) })).rejects.toThrow();
    await expect(picks.create({ data: pickRow(place, { sportEventParticipantId: null, fedSeasonSeatId: null }) })).rejects.toThrow();
    await expect(picks.create({ data: pickRow(place, { sportEventParticipantId: null, fedSeasonSeatId: fixture.seedSeat[4] }) })).resolves.toBeDefined();
  });

  it('reads a seat pick back as its seat, with no team and no participant', async () => {
    const place = await seatPickBracket();
    const { fixture, entryId, semifinalId } = place;
    await getPrisma().contestEntryRoundMatchPrediction.create({ data: pickRow(place, { sportEventParticipantId: null, fedSeasonSeatId: fixture.seedSeat[4] }) });
    const repository = new PrismaContestEntryRoundMatchPredictionRepository(getAppPrisma());

    expect(await repository.findByEntryAndEvent(entryId, fixture.event.id)).toEqual([
      expect.objectContaining({ sportEventRoundMatchId: semifinalId, sportEventParticipantId: null, fedSeasonSeatId: fixture.seedSeat[4], void: null }),
    ]);
    expect(await repository.findByEntriesAndEvents([entryId], [fixture.event.id])).toEqual([
      expect.objectContaining({ fedSeasonSeatId: fixture.seedSeat[4], participantId: null }),
    ]);
  });

  it('voids the picks of a seat a link correction re-points, as PLAY_IN_LINK_CHANGED, and none when the correction leaves every seat\'s play-in as it was', async () => {
    const place = await seatPickBracket();
    const { fixture, seats, entryId } = place;
    const picks = getPrisma().contestEntryRoundMatchPrediction;
    await picks.create({ data: pickRow(place, { sportEventParticipantId: null, fedSeasonSeatId: fixture.seedSeat[4] }) });
    const voidOf = async () => picks.findFirstOrThrow({ where: { contestEntryId: entryId }, select: { voidedAt: true, voidReason: true } });

    await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin');
    expect(await voidOf()).toEqual({ voidedAt: null, voidReason: null });

    // The two play-ins swap seats: the 4 seat is now fed by other teams, so its pick is void.
    await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[3]), toSeat(2, fixture.seedSeat[4])], 'root-admin');
    expect(await voidOf()).toEqual({ voidedAt: expect.any(Date), voidReason: PredictionVoidReason.PLAY_IN_LINK_CHANGED });
  });
});
