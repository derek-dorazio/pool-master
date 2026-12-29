import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, PredictionVoidReason, entrySlotIdsOf, StartPrecision, ProviderCode } from '@poolmaster/shared/domain';
import { PrismaContestEntryRepository, PrismaContestEntryRoundMatchPredictionRepository, PrismaContestRepository, PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters';
import { asWriteRoute, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationSportEventServices, setupIntegrationTests, teardownIntegrationTests, providerRowIdOf, asRootAdminRequest } from '../helpers';
import { createContestRow, fixtureTemplateId } from '../../support/contest-rows';
import { templateRulesConfigurationId } from '../../support/rules-configuration';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { expectDefined } from '../../support/expect-defined';
import { SYNCED_PROVIDER_CODE } from '../../support/league-sync';
import { KICKOFF, playInPlayoff, toSeat } from '../play-in-playoff';
import { moveEventStart } from '../../support/clock-passes';
import { dateSyncedSlot } from '../../support/test-slots';
import { rescheduleEventRounds } from '../../support/slotted-events';
import { rowLocksOver } from '../../support/lock-code';
import { resultsVersionsSince } from '../results-version';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

// A bracket pick of a play-in-fed side names the seat, never a play-in team (10h.2f.2), against
// real Postgres: the table holds a team or a seat, exactly one; a seat pick is saved and read back
// as its seat; and a link correction that re-points a seat voids the picks of it.

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The play-in playoff loaded with its links (the 4 seat fed by play-in 1, the 3 by play-in 2), a bracket contest on it and one entry. */
async function seatPickBracket() {
  const fixture = await playInPlayoff();
  const { seats, providerGames } = integrationSportEventServices();
  await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin'));
  await providerGames.syncGames({ sportEventId: fixture.event.id, providerCode: SYNCED_PROVIDER_CODE, providerRowId: PROVIDER_ROW_ID, externalId: fixture.externalId, games: [] });
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Seat Picker ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `SEAT${suffix.toUpperCase()}`, name: `Seat Pick League ${suffix}` } });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Seat Pickers ${suffix}` } });
  const contest = await createContestRow(prisma, new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), {
    leagueId: league.id, sportEventIds: [fixture.event.id], name: `Bracket ${suffix}`, status: ContestStatus.OPEN, contestType: ContestType.BRACKET,
  });
  const created = await new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).create(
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
  return { fixture, seats, owner, leagueId: league.id, squadId: squad.id, contestId: contest.id, entryId: created.entry.id, semifinalId: semifinal.id, fedSideId };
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
    const repository = new PrismaContestEntryRoundMatchPredictionRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    expect(await repository.findByEntryAndEvent(entryId, fixture.event.id)).toEqual([
      expect.objectContaining({ sportEventRoundMatchId: semifinalId, sportEventParticipantId: null, fedSeasonSeatId: fixture.seedSeat[4], void: null }),
    ]);
    expect(await repository.findByEntriesAndEvents([entryId], [fixture.event.id])).toEqual([
      expect.objectContaining({ fedSeasonSeatId: fixture.seedSeat[4], participantId: null }),
    ]);
  });

  it('voids the picks of a seat a link correction re-points, as PLAY_IN_LINK_CHANGED, with a new results version of the event, and none and no version when the correction leaves every seat\'s play-in as it was', async () => {
    const place = await seatPickBracket();
    const { fixture, seats, entryId } = place;
    const picks = getPrisma().contestEntryRoundMatchPrediction;
    await picks.create({ data: pickRow(place, { sportEventParticipantId: null, fedSeasonSeatId: fixture.seedSeat[4] }) });
    const voidOf = async () => picks.findFirstOrThrow({ where: { contestEntryId: entryId }, select: { voidedAt: true, voidReason: true } });

    const moved = await resultsVersionsSince([fixture.event.id]);
    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin'));
    expect(await voidOf()).toEqual({ voidedAt: null, voidReason: null });
    // No pick voided, so no board changed: the event's results version stays (#3113).
    await expect(moved()).resolves.toEqual([0]);

    // The two play-ins swap seats: the 4 seat is now fed by other teams, so its pick is void.
    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[3]), toSeat(2, fixture.seedSeat[4])], 'root-admin'));
    expect(await voidOf()).toEqual({ voidedAt: expect.any(Date), voidReason: PredictionVoidReason.PLAY_IN_LINK_CHANGED });
    // The void is a new version of the event's results (#3113).
    await expect(moved()).resolves.toEqual([1]);
  });

  it('[leaves-others] PrismaSeatPickVoidWriter.voidPicksOfSeats voids the standing picks of the seats named, answering how many, leaving another seat\'s pick and one already voided', async () => {
    const [mine, other] = [await seatPickBracket(), await seatPickBracket()];
    const picks = getPrisma().contestEntryRoundMatchPrediction;
    for (const place of [mine, other]) await picks.create({ data: pickRow(place, { sportEventParticipantId: null, fedSeasonSeatId: place.fixture.seedSeat[4] }) });
    const voidOf = async (entryId: string) => (await picks.findFirstOrThrow({ where: { contestEntryId: entryId }, select: { voidedAt: true } })).voidedAt;
    const { seatPickVoids } = integrationAdapters();

    await expect(asWriteRoute(() => seatPickVoids.voidPicksOfSeats([mine.fixture.seedSeat[4], mine.fixture.seedSeat[3]], KICKOFF))).resolves.toBe(1);
    await expect(asWriteRoute(() => seatPickVoids.voidPicksOfSeats([mine.fixture.seedSeat[4]], new Date()))).resolves.toBe(0);

    expect([await voidOf(mine.entryId), await voidOf(other.entryId)]).toEqual([KICKOFF, null]);
    await expect(seatPickVoids.voidPicksOfSeats([], KICKOFF)).resolves.toBe(0);
  });

  it('refuses a pick naming the team that came through a play-in for the side it feeds with 422 PICK_FED_SIDE_BY_SEAT, and saves nothing', async () => {
    const place = await seatPickBracket();
    const { fixture, owner, leagueId, squadId, contestId, entryId, semifinalId, fedSideId } = place;
    const prisma = getPrisma();
    // The bracket is still ahead, and play-in 1's winner already holds the 4 seat's side.
    const ahead = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    // The fixture's slots are not dated yet: the sync dates each to the bracket's kickoff, and the event moves with them.
    const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId: fixture.event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    for (const slot of slots) {
      await dateSyncedSlot(prisma, slot.sportLeagueSeasonCompetitionSlotId, { startsAt: ahead, endsAt: new Date(ahead.getTime() + 3 * 60 * 60 * 1000) });
    }
    await moveEventStart(prisma, fixture.event.id, ahead);
    await prisma.sportEvent.update({ where: { id: fixture.event.id }, data: { status: 'SCHEDULED' } });
    await rescheduleEventRounds(prisma, fixture.event.id, (await prisma.sportEventRound.findMany({ where: { sportEventId: fixture.event.id }, select: { id: true } })).map(() => ahead));
    await prisma.sportEventRoundMatch.updateMany({ where: { sportEventId: fixture.event.id }, data: { scheduledDate: ahead, scheduledDatePrecision: StartPrecision.DATE_TIME } });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventId: fixture.event.id }, data: { scheduledDate: ahead, scheduledDatePrecision: StartPrecision.DATE_TIME } });
    const fedSide = await prisma.sportEventRoundMatchSide.findUniqueOrThrow({ where: { id: fedSideId }, select: { sportEventRoundMatchId: true, sideNumber: true } });
    await new PrismaSportEventRoundMatchRepository(getAppPrisma()).placeSides([{ id: fedSide.sportEventRoundMatchId, sides: [{ sideNumber: fedSide.sideNumber, sportEventParticipantId: fixture.playInTeams[0].rowId }] }], new Date());
    await prisma.leagueMembership.create({ data: { leagueId, userId: owner.user.id } });
    await prisma.squadMembership.create({ data: { leagueId, squadId, userId: owner.user.id } });
    // Every contest is made with its configuration (#2014): the seeded bracket contest type's.
    const templateId = await fixtureTemplateId(prisma, { sportLeagueId: fixture.event.sportLeagueId, contestType: ContestType.BRACKET });
    await prisma.contestConfiguration.create({ data: { contestId, templateId, scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId), rulesConfigurationId: await templateRulesConfigurationId(prisma, templateId) } });
    // A bracket's entries pick on its one entry slot, the first covered slot in play order: the
    // entry's own slot row names it. The contest covers three slots, so an unordered read of them
    // could name a later one, depending on where earlier files' deleted rows left room.
    const { contestSeasonSlotId } = await prisma.contestEntrySlot.findFirstOrThrow({ where: { contestEntryId: entryId }, select: { contestSeasonSlotId: true } });

    const refused = await getApp().inject({
      method: 'PUT', url: `/api/v1/selections/${contestId}/entries/${entryId}/slots/${contestSeasonSlotId}/game-picks`, headers: owner.headers,
      payload: { picks: [{ sportEventRoundMatchId: semifinalId, sportEventParticipantId: fixture.playInTeams[0].rowId }] },
    });
    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([422, 'PICK_FED_SIDE_BY_SEAT']);
    expect(await prisma.contestEntryRoundMatchPrediction.count({ where: { contestEntryId: entryId } })).toBe(0);
  });
});
