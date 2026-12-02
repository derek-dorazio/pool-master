import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { MatchStatus, PlayInOutcome, ProviderSyncFindingKind, ProviderSyncFindingStatus, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaSportEventParticipantRepository, PrismaSportEventRepository, PrismaSportEventRoundRepository } from '../../../packages/core-api/src/adapters';
import { createSportEventRow } from '../../support/sport-event-rows';
import { cleanupTestData, getAppPrisma, getPrisma, integrationSportEventServices, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { SYNCED_PROVIDER_ID, syncLeagueTo } from '../../support/league-sync';
import { sportRowKeys } from '../../support/sport-rows';
import { eventRoundSlots, fixtureSeasonId } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';

// A Season's play-in links (10h.2f.2), against real Postgres: a root admin links each play-in
// match's winner to the main-round seat it fills, the bracket load lays the links onto the event's
// matches, a seat a seated play-in fills stops holding release, a link can be corrected until its
// match has a result, and every write the rule refuses answers its code.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const KICKOFF = new Date('2026-11-15T18:00:00.000Z');
const { WINNER, LOSER } = PlayInOutcome;

/** A link as the route takes it: to a seat, or to a side of another play-in match. */
const toSeat = (matchNumber: number, seatId: string, outcome: PlayInOutcome = WINNER) => ({ matchNumber, outcome, toSeatId: seatId, toMatchNumber: null, toSideNumber: null });
const toSide = (matchNumber: number, toMatchNumber: number, toSideNumber: number, outcome: PlayInOutcome = WINNER) => ({ matchNumber, outcome, toSeatId: null, toMatchNumber, toSideNumber });

/**
 * A synced draft playoff of a play-in round, two semifinals and a final. The semifinal seats one
 * league-wide group, 1 v 4 and 2 v 3, the better seed on side 1; the 1 and 2 are seated, and the 3
 * and 4 are left for the play-in. The play-in slot has two matches of two seats each with no seed
 * line (as the NCAA's First Four), all four seated. Every seated team is on the field.
 */
async function playInPlayoff() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Play-in ${randomUUID()}` },
  });
  await syncLeagueTo(prisma, sportLeague.id, 'nfl');
  const externalId = `play-in-${randomUUID().slice(0, 6)}`;
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, 2026);
  const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: sportLeague.id, code: 'ALL', name: 'All teams', description: 'Every team of the test league.', displayOrder: 1 } });
  const event = await createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId,
    providerRef: { providerId: SYNCED_PROVIDER_ID, externalId },
    name: 'Play-in Playoffs',
    startDate: KICKOFF,
    status: SportEventStatus.DRAFT,
    autoLifecycleEnabled: true,
  });
  const eventSlotIds = await eventRoundSlots(prisma, event.id, [{ slotKind: 'PLAY_IN' }, { slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL', isNeutralSite: true }], { isTestData: false });
  const eventSlots = await prisma.sportEventSlot.findMany({
    where: { id: { in: eventSlotIds } },
    select: { id: true, seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, definition: { select: { slotKind: true, sportLeagueCompetitionId: true } } } } },
  });
  const seasonSlotOf = new Map(eventSlots.map((eventSlot) => [eventSlot.id, eventSlot.seasonSlot]));
  await new PrismaSportEventRoundRepository(getAppPrisma()).createMany(eventSlotIds.map((eventSlotId, index) => ({
    sportEventId: event.id, seasonSlotId: seasonSlotOf.get(eventSlotId)?.id ?? '', roundNumber: index + 1, scheduledDate: KICKOFF,
  })));
  const slotOf = (kind: string) => {
    const slot = eventSlots.map((eventSlot) => eventSlot.seasonSlot).find((each) => each.definition.slotKind === kind);
    if (slot === undefined) throw new Error(`fixture: no ${kind} slot`);
    return slot;
  };
  const playIn = slotOf('PLAY_IN');
  const semifinal = slotOf('SEMIFINAL');
  const competitionId = semifinal.definition.sportLeagueCompetitionId;
  const group = await prisma.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competitionId, code: 'LEAGUE', name: 'Play-in League', description: 'The whole league, seeded as one.', orderIndex: 1, namedPerSeason: false },
  });
  /** One team of the Season, on the field. */
  const team = async (name: string) => {
    const participant = await prisma.participant.create({ data: { sportLeagueId: sportLeague.id, name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
    await prisma.participantProviderMapping.create({ data: { participantId: participant.id, sportLeagueId: sportLeague.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: `${externalId}-${name}` } });
    const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId, participantId: participant.id, conferenceId: conference.id } });
    const row = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } });
    return { participantId: participant.id, seasonTeamId: seasonTeam.id, rowId: row.id };
  };
  /** A definition seat and its Season copy, holding `seasonTeamId` if given. */
  const seat = async (slot: typeof playIn, place: { seed: number | null; matchNumber: number; sideNumber: number }, seasonTeamId: string | null) => {
    const seedGroupId = place.seed === null ? null : group.id;
    const definition = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
      data: { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId, seedGroupId, seed: place.seed, matchNumber: place.matchNumber, startingSideNumber: place.sideNumber },
    });
    const { id } = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
      data: {
        sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: slot.id, sportLeagueSeasonId,
        sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, isTestData: slot.isTestData, definitionSeatId: definition.id,
        seedGroupId, seed: place.seed, matchNumber: place.matchNumber, startingSideNumber: place.sideNumber, seasonTeamId, ...(seasonTeamId !== null && { teamSetAt: KICKOFF }),
      },
    });
    return id;
  };
  const seedTeams = { 1: await team('Seed 1'), 2: await team('Seed 2') };
  const seedSeat = {
    1: await seat(semifinal, { seed: 1, matchNumber: 1, sideNumber: 1 }, seedTeams[1].seasonTeamId),
    4: await seat(semifinal, { seed: 4, matchNumber: 1, sideNumber: 2 }, null),
    2: await seat(semifinal, { seed: 2, matchNumber: 2, sideNumber: 1 }, seedTeams[2].seasonTeamId),
    3: await seat(semifinal, { seed: 3, matchNumber: 2, sideNumber: 2 }, null),
  };
  const playInTeams = [await team('Play-in A'), await team('Play-in B'), await team('Play-in C'), await team('Play-in D')];
  const playInSeats = [
    await seat(playIn, { seed: null, matchNumber: 1, sideNumber: 1 }, playInTeams[0].seasonTeamId),
    await seat(playIn, { seed: null, matchNumber: 1, sideNumber: 2 }, playInTeams[1].seasonTeamId),
    await seat(playIn, { seed: null, matchNumber: 2, sideNumber: 1 }, playInTeams[2].seasonTeamId),
    await seat(playIn, { seed: null, matchNumber: 2, sideNumber: 2 }, playInTeams[3].seasonTeamId),
  ];
  return { event, externalId, playIn, semifinal, seedTeams, seedSeat, playInTeams, playInSeats, conference };
}

/** The event's matches by round and number: each side's field row, and where its winner and loser go, by round and number. */
async function bracketOf(sportEventId: string) {
  const rows = await getPrisma().sportEventRoundMatch.findMany({
    where: { sportEventId },
    orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    select: {
      id: true, matchNumber: true, sportEventRound: { select: { roundNumber: true } }, advancesToMatchId: true, advancesToSideNumber: true, loserAdvancesToMatchId: true, loserAdvancesToSideNumber: true,
      sides: { orderBy: { sideNumber: 'asc' }, select: { sportEventParticipantId: true } },
    },
  });
  const placeOf = new Map(rows.map((row) => [row.id, `${String(row.sportEventRound.roundNumber)}#${String(row.matchNumber)}`]));
  return rows.map((row) => ({
    place: placeOf.get(row.id),
    sides: row.sides.map((side) => side.sportEventParticipantId),
    to: row.advancesToMatchId === null ? null : `${placeOf.get(row.advancesToMatchId) ?? '?'}/${String(row.advancesToSideNumber)}`,
    loserTo: row.loserAdvancesToMatchId === null ? null : `${placeOf.get(row.loserAdvancesToMatchId) ?? '?'}/${String(row.loserAdvancesToSideNumber)}`,
  }));
}

const openEmptySeatWarnings = (sportEventId: string) => getPrisma().providerSyncFinding.count({ where: { sportEventId, kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, status: ProviderSyncFindingStatus.OPEN } });

describe('play-in links (10h.2f.2)', () => {
  it('loads a draft\'s play-in games from their seats with each winner linked into the semifinal seat its link names, the fed sides empty until the play-in is played', async () => {
    const fixture = await playInPlayoff();
    const { seats, providerGames } = integrationSportEventServices();
    await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin');

    await expect(providerGames.afterFieldLoad({ sportEventId: fixture.event.id, providerId: SYNCED_PROVIDER_ID, externalId: fixture.externalId, games: [] }))
      .resolves.toEqual({ outcome: 'LOADED', sportEventId: fixture.event.id, matchCount: 5 });

    const [a, b, c, d] = fixture.playInTeams.map((each) => each.rowId);
    expect(await bracketOf(fixture.event.id)).toEqual([
      { place: '1#1', sides: [a, b], to: '2#1/2', loserTo: null },
      { place: '1#2', sides: [c, d], to: '2#2/2', loserTo: null },
      { place: '2#1', sides: [fixture.seedTeams[1].rowId, null], to: '3#1/1', loserTo: null },
      { place: '2#2', sides: [fixture.seedTeams[2].rowId, null], to: '3#1/2', loserTo: null },
      { place: '3#1', sides: [null, null], to: null, loserTo: null },
    ]);
  });

  it('loads a play-in game whose sides the round\'s other games fill, as the NBA\'s: the first game\'s loser and the second\'s winner meet in a third, whose winner takes the last seat', async () => {
    const fixture = await playInPlayoff();
    const { seats, providerGames } = integrationSportEventServices();
    await seats.setPlayInLinks(fixture.playIn.id, [
      toSeat(1, fixture.seedSeat[4]),
      toSide(1, 3, 1, LOSER),
      toSide(2, 3, 2),
      toSeat(3, fixture.seedSeat[3]),
    ], 'root-admin');

    await expect(providerGames.afterFieldLoad({ sportEventId: fixture.event.id, providerId: SYNCED_PROVIDER_ID, externalId: fixture.externalId, games: [] }))
      .resolves.toEqual({ outcome: 'LOADED', sportEventId: fixture.event.id, matchCount: 6 });

    const [a, b, c, d] = fixture.playInTeams.map((each) => each.rowId);
    expect(await bracketOf(fixture.event.id)).toEqual([
      { place: '1#1', sides: [a, b], to: '2#1/2', loserTo: '1#3/1' },
      { place: '1#2', sides: [c, d], to: '1#3/2', loserTo: null },
      { place: '1#3', sides: [null, null], to: '2#2/2', loserTo: null },
      { place: '2#1', sides: [fixture.seedTeams[1].rowId, null], to: '3#1/1', loserTo: null },
      { place: '2#2', sides: [fixture.seedTeams[2].rowId, null], to: '3#1/2', loserTo: null },
      { place: '3#1', sides: [null, null], to: null, loserTo: null },
    ]);
  });

  it('lets a seat a seated play-in fills wait for the play-in: release is not held by it, though it holds until its link is set', async () => {
    const fixture = await playInPlayoff();
    const { seats, providerGames } = integrationSportEventServices();
    const releaseFacts = () => new PrismaSportEventRepository(getAppPrisma()).findReleaseFacts({ id: fixture.event.id, sportLeagueId: fixture.event.sportLeagueId, pairsBySeed: false, format: null });
    await providerGames.afterFieldLoad({ sportEventId: fixture.event.id, providerId: SYNCED_PROVIDER_ID, externalId: fixture.externalId, games: [] });
    expect(await openEmptySeatWarnings(fixture.event.id)).toBe(1);
    expect((await releaseFacts()).emptySeatCount).toBe(2);

    await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin');

    expect(await openEmptySeatWarnings(fixture.event.id)).toBe(0);
    expect((await releaseFacts()).emptySeatCount).toBe(0);
  });

  it('holds release for a fed seat while one of its play-in seats is empty', async () => {
    const fixture = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    await getPrisma().sportLeagueSeasonCompetitionSlotBracketSeat.update({ where: { id: fixture.playInSeats[3] }, data: { seasonTeamId: null, teamSetAt: null } });

    await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin');

    const facts = await new PrismaSportEventRepository(getAppPrisma()).findReleaseFacts({ id: fixture.event.id, sportLeagueId: fixture.event.sportLeagueId, pairsBySeed: false, format: null });
    // The empty play-in seat, and the semifinal seat its match fills.
    expect(facts.emptySeatCount).toBe(2);
  });

  it('gives each play-in team on a seat with no seed line the seed of the seat its match\'s winner fills', async () => {
    const fixture = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin');

    const field = await new PrismaSportEventParticipantRepository(getAppPrisma()).findBySportEvent(fixture.event.id);
    const seedOf = new Map(field.map((row) => [row.id, row.seedNumber ?? null]));
    expect(fixture.playInTeams.map((each) => seedOf.get(each.rowId))).toEqual([4, 4, 3, 3]);
    expect([seedOf.get(fixture.seedTeams[1].rowId), seedOf.get(fixture.seedTeams[2].rowId)]).toEqual([1, 2]);
  });

  it('rewires the stored play-in matches when a link is corrected before the result, and refuses a correction once the match is decided, moving nothing', async () => {
    const fixture = await playInPlayoff();
    const { seats, providerGames } = integrationSportEventServices();
    await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin');
    await providerGames.afterFieldLoad({ sportEventId: fixture.event.id, providerId: SYNCED_PROVIDER_ID, externalId: fixture.externalId, games: [] });
    await getPrisma().sportEvent.update({ where: { id: fixture.event.id }, data: { status: SportEventStatus.SCHEDULED } });

    await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[3]), toSeat(2, fixture.seedSeat[4])], 'root-admin');
    expect((await bracketOf(fixture.event.id)).slice(0, 2).map((match) => match.to)).toEqual(['2#2/2', '2#1/2']);

    const first = await getPrisma().sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: fixture.event.id, matchNumber: 1, sportEventRound: { roundNumber: 1 } }, select: { id: true } });
    await getPrisma().sportEventRoundMatch.update({ where: { id: first.id }, data: { status: MatchStatus.COMPLETED } });
    await expect(seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin'))
      .rejects.toMatchObject({ code: 'PLAY_IN_DECIDED', statusCode: 422 });
    expect((await bracketOf(fixture.event.id)).slice(0, 2).map((match) => match.to)).toEqual(['2#2/2', '2#1/2']);
    expect(await getPrisma().sportLeagueSeasonCompetitionPlayInLink.count({ where: { seasonSlotId: fixture.playIn.id, toSeasonSeatId: fixture.seedSeat[3], matchNumber: 1 } })).toBe(1);
  });

  it('refuses a team keyed onto a seat a play-in link fills', async () => {
    const fixture = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    await seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4])], 'root-admin');

    await expect(seats.setSeasonSlotSeats(fixture.semifinal.id, [{ seatId: fixture.seedSeat[4], participantId: fixture.playInTeams[0].participantId }], 'root-admin'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_FED_BY_PLAY_IN', statusCode: 422 });
  });

  it('refuses each link the rule cannot place, with its code, and writes none of them', async () => {
    const fixture = await playInPlayoff();
    const other = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    const refused = async (links: Parameters<typeof seats.setPlayInLinks>[1], code: string, seasonSlotId = fixture.playIn.id) => {
      await expect(seats.setPlayInLinks(seasonSlotId, links, 'root-admin')).rejects.toMatchObject({ code, statusCode: 422 });
    };

    await refused([toSeat(1, fixture.seedSeat[4])], 'PLAY_IN_LINK_SLOT_NOT_PLAY_IN', fixture.semifinal.id);
    await refused([toSeat(1, fixture.seedSeat[4], LOSER)], 'PLAY_IN_LINK_TARGET_INVALID');
    await refused([{ matchNumber: 1, outcome: WINNER, toSeatId: fixture.seedSeat[4], toMatchNumber: 2, toSideNumber: 1 }], 'PLAY_IN_LINK_TARGET_INVALID');
    await refused([toSeat(1, fixture.seedSeat[4]), toSeat(1, fixture.seedSeat[3])], 'PLAY_IN_LINK_LISTED_TWICE');
    await refused([toSeat(5, fixture.seedSeat[4])], 'PLAY_IN_LINK_MATCH_NOT_IN_SLOT');
    await refused([toSeat(1, fixture.seedSeat[1])], 'PLAY_IN_LINK_SEAT_TAKEN');
    await refused([toSeat(1, fixture.playInSeats[2])], 'PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND');
    await refused([toSeat(1, other.seedSeat[4])], 'PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND');
    await refused([toSide(1, 2, 1)], 'PLAY_IN_LINK_SIDE_NOT_OPEN');
    await refused([toSide(1, 1, 2, LOSER)], 'PLAY_IN_LINK_SIDE_NOT_OPEN');
    await refused([toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[4])], 'PLAY_IN_LINK_TARGET_TAKEN');
    await refused([toSide(1, 3, 1), toSide(3, 4, 1), toSide(4, 3, 2)], 'PLAY_IN_LINK_CYCLE');

    expect(await getPrisma().sportLeagueSeasonCompetitionPlayInLink.count({ where: { seasonSlotId: fixture.playIn.id } })).toBe(0);
  });

  it('holds exactly one target per link in the database, and a loser never to a seat', async () => {
    const fixture = await playInPlayoff();
    const row = { sportLeagueSeasonCompetitionId: fixture.playIn.sportLeagueSeasonCompetitionId, seasonSlotId: fixture.playIn.id, matchNumber: 1 };
    await expect(getPrisma().sportLeagueSeasonCompetitionPlayInLink.create({ data: { ...row, outcome: WINNER, toSeasonSeatId: fixture.seedSeat[4], toMatchNumber: 2, toSideNumber: 1 } })).rejects.toThrow();
    await expect(getPrisma().sportLeagueSeasonCompetitionPlayInLink.create({ data: { ...row, outcome: WINNER } })).rejects.toThrow();
    await expect(getPrisma().sportLeagueSeasonCompetitionPlayInLink.create({ data: { ...row, outcome: LOSER, toSeasonSeatId: fixture.seedSeat[4] } })).rejects.toThrow();
  });
});
