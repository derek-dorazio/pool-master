import { expect } from '@jest/globals';
import { BackgroundJobStatus, BackgroundJobType, PlayInLinkTargetKind, PlayInOutcome, ProviderSyncFindingKind, ProviderSyncFindingStatus, SportEventStatus, ProviderCode, type PlayInLink } from '@poolmaster/shared/domain';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { cleanupTestData, createTestUser, getApp, getPrisma, integrationAdapters, integrationSportEventServices, setupIntegrationTests, teardownIntegrationTests, providerRowIdOf, asRootAdminRequest, asWriteRoute, integrationOwners, integrationReleaseFacts } from '../helpers';
import { SYNCED_PROVIDER_CODE } from '../../support/league-sync';
import { KICKOFF, playInPlayoff, toSeat, toSide } from '../play-in-playoff';
import { createSportEventRow } from '../../support/sport-event-rows';
import { decideMatches } from '../../support/match-rows';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { recordStatements } from '../statement-log';
import { expectDefined } from '../../support/expect-defined';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

// A Season's play-in links (10h.2f.2), against real Postgres: a root admin links each play-in
// match's winner to the main-round seat it fills, the bracket load lays the links onto the event's
// matches, a seat a seated play-in fills stops holding release, a link can be corrected until its
// match has a result, and every write the rule refuses answers its code.

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const { WINNER, LOSER } = PlayInOutcome;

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

/** The row without the named columns: a copy's data. */
function without<Row extends object, Key extends keyof Row>(row: Row, keys: readonly Key[]): Omit<Row, Key> {
  return Object.fromEntries(Object.entries(row).filter(([column]) => !(keys as readonly string[]).includes(column))) as Omit<Row, Key>;
}

const openEmptySeatWarnings = (sportEventId: string) => getPrisma().providerSyncFinding.count({ where: { sportEventId, kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, status: ProviderSyncFindingStatus.OPEN } });

describe('play-in links (10h.2f.2)', () => {
  it('reads a play-in slot\'s links once a request for its bracket, and again after setPlayInLinks changes them', async () => {
    const fixture = await playInPlayoff();
    const { bracketSeats } = integrationAdapters();
    const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: fixture.playIn.id }, select: { sportLeagueSeasonCompetitionId: true } });
    const link: PlayInLink = { slotId: fixture.playIn.id, matchNumber: 1, outcome: WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: fixture.seedSeat[4] } };
    const linksNow = async () => (await bracketSeats.findSlotBrackets([fixture.playIn.id])).playInLinks;

    await runWithReadMemo(async () => {
      await expect(linksNow()).resolves.toEqual([]);
      const again = await recordStatements(linksNow);
      expect(again.statements.filter(({ sql }) => sql.includes('play_in_link'))).toEqual([]);
      await asWriteRoute(() => bracketSeats.setPlayInLinks({ seasonSlotId: fixture.playIn.id, sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId }, [link], []));

      await expect(linksNow()).resolves.toEqual([link]);
    });
  });

  it('loads a draft\'s play-in games from their seats with each winner linked into the semifinal seat its link names, the fed sides empty until the play-in is played', async () => {
    const fixture = await playInPlayoff();
    const { seats, providerGames } = integrationSportEventServices();
    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin'));

    await expect(providerGames.syncGames({ sportEventId: fixture.event.id, providerCode: SYNCED_PROVIDER_CODE, providerRowId: PROVIDER_ROW_ID, externalId: fixture.externalId, unreadGames: [], games: [] }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: fixture.event.id, matchCount: 5 });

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
    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [
      toSeat(1, fixture.seedSeat[4]),
      toSide(1, 3, 1, LOSER),
      toSide(2, 3, 2),
      toSeat(3, fixture.seedSeat[3]),
    ], 'root-admin'));

    await expect(providerGames.syncGames({ sportEventId: fixture.event.id, providerCode: SYNCED_PROVIDER_CODE, providerRowId: PROVIDER_ROW_ID, externalId: fixture.externalId, unreadGames: [], games: [] }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: fixture.event.id, matchCount: 6 });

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
    const releaseFacts = () => integrationReleaseFacts({ id: fixture.event.id, sportLeagueId: fixture.event.sportLeagueId, format: null });
    await providerGames.syncGames({ sportEventId: fixture.event.id, providerCode: SYNCED_PROVIDER_CODE, providerRowId: PROVIDER_ROW_ID, externalId: fixture.externalId, unreadGames: [], games: [] });
    expect(await openEmptySeatWarnings(fixture.event.id)).toBe(1);
    expect((await releaseFacts()).emptySeatCount).toBe(2);

    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin'));

    expect(await openEmptySeatWarnings(fixture.event.id)).toBe(0);
    expect((await releaseFacts()).emptySeatCount).toBe(0);
  });

  it('holds release for a fed seat while one of its play-in seats is empty', async () => {
    const fixture = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    await getPrisma().sportLeagueSeasonCompetitionSlotBracketSeat.update({ where: { id: fixture.playInSeats[3] }, data: { seasonTeamId: null, teamSetAt: null } });

    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin'));

    const facts = await integrationReleaseFacts({ id: fixture.event.id, sportLeagueId: fixture.event.sportLeagueId, format: null });
    // The empty play-in seat, and the semifinal seat its match fills.
    expect(facts.emptySeatCount).toBe(2);
  });

  it('gives each play-in team on a seat with no seed line the seed of the seat its match\'s winner fills', async () => {
    const fixture = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin'));

    const field = await integrationOwners().events.sportEventParticipants.findBySportEvent(fixture.event.id);
    const seedOf = new Map(field.map((row) => [row.id, row.seedNumber ?? null]));
    expect(fixture.playInTeams.map((each) => seedOf.get(each.rowId))).toEqual([4, 4, 3, 3]);
    expect([seedOf.get(fixture.seedTeams[1].rowId), seedOf.get(fixture.seedTeams[2].rowId)]).toEqual([1, 2]);
  });

  it('rewires the stored play-in matches when a link is corrected before the result, and refuses a correction once the match is decided, moving nothing', async () => {
    const fixture = await playInPlayoff();
    const { seats, providerGames } = integrationSportEventServices();
    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin'));
    await providerGames.syncGames({ sportEventId: fixture.event.id, providerCode: SYNCED_PROVIDER_CODE, providerRowId: PROVIDER_ROW_ID, externalId: fixture.externalId, unreadGames: [], games: [] });
    await getPrisma().sportEvent.update({ where: { id: fixture.event.id }, data: { status: SportEventStatus.SCHEDULED } });

    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[3]), toSeat(2, fixture.seedSeat[4])], 'root-admin'));
    expect((await bracketOf(fixture.event.id)).slice(0, 2).map((match) => match.to)).toEqual(['2#2/2', '2#1/2']);

    const first = await getPrisma().sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: fixture.event.id, matchNumber: 1, sportEventRound: { roundNumber: 1 } }, select: { id: true } });
    // The play-in is decided, as its result is written: the state the refusal guards.
    await decideMatches(getPrisma(), [first.id]);
    await expect(asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin')))
      .rejects.toMatchObject({ code: 'PLAY_IN_DECIDED' });
    expect((await bracketOf(fixture.event.id)).slice(0, 2).map((match) => match.to)).toEqual(['2#2/2', '2#1/2']);
    expect(await getPrisma().sportLeagueSeasonCompetitionPlayInLink.count({ where: { seasonSlotId: fixture.playIn.id, toSeasonSeatId: fixture.seedSeat[3], matchNumber: 1 } })).toBe(1);
  });

  it('[leaves-others] PrismaBracketSeatRepository.setPlayInLinks replaces its own play-in slot\'s links, and PrismaSlotPlayWriter.setPlayInAdvances re-points its own matches, leaving another playoff\'s links and matches', async () => {
    const mine = await playInPlayoff();
    const other = await playInPlayoff();
    const { seats, providerGames } = integrationSportEventServices();
    await asRootAdminRequest(() => seats.setPlayInLinks(other.playIn.id, [toSeat(1, other.seedSeat[4]), toSeat(2, other.seedSeat[3])], 'root-admin'));
    await providerGames.syncGames({ sportEventId: other.event.id, providerCode: SYNCED_PROVIDER_CODE, providerRowId: PROVIDER_ROW_ID, externalId: other.externalId, unreadGames: [], games: [] });
    await asRootAdminRequest(() => seats.setPlayInLinks(mine.playIn.id, [toSeat(1, mine.seedSeat[4]), toSeat(2, mine.seedSeat[3])], 'root-admin'));
    await providerGames.syncGames({ sportEventId: mine.event.id, providerCode: SYNCED_PROVIDER_CODE, providerRowId: PROVIDER_ROW_ID, externalId: mine.externalId, unreadGames: [], games: [] });
    const linksOf = (seasonSlotId: string) => getPrisma().sportLeagueSeasonCompetitionPlayInLink.findMany({ where: { seasonSlotId }, orderBy: { id: 'asc' } });
    const before = { links: await linksOf(other.playIn.id), bracket: await bracketOf(other.event.id) };

    await asRootAdminRequest(() => seats.setPlayInLinks(mine.playIn.id, [toSeat(1, mine.seedSeat[3]), toSeat(2, mine.seedSeat[4])], 'root-admin'));

    expect((await bracketOf(mine.event.id)).slice(0, 2).map((match) => match.to)).toEqual(['2#2/2', '2#1/2']);
    expect({ links: await linksOf(other.playIn.id), bracket: await bracketOf(other.event.id) }).toEqual(before);
  });

  it('PrismaBracketSeatRepository.findSlotBrackets answers a play-in slot\'s links, and none for a slot with no link of its own', async () => {
    const fixture = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4]), toSeat(2, fixture.seedSeat[3])], 'root-admin'));
    const { bracketSeats } = integrationAdapters();

    const { playInLinks } = await bracketSeats.findSlotBrackets([fixture.playIn.id, fixture.semifinal.id]);

    expect(playInLinks).toHaveLength(2);
    expect(playInLinks.map((link) => [link.slotId, link.matchNumber, link.target])).toEqual(expect.arrayContaining([
      [fixture.playIn.id, 1, { kind: PlayInLinkTargetKind.SEAT, seatId: fixture.seedSeat[4] }], [fixture.playIn.id, 2, { kind: PlayInLinkTargetKind.SEAT, seatId: fixture.seedSeat[3] }],
    ]));
    expect((await bracketSeats.findSlotBrackets([fixture.semifinal.id])).playInLinks).toEqual([]);
  });

  it('writes the event pages\' clear with changed links and changed seats, and none with the same links again (#3896)', async () => {
    const fixture = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    const clears = () => getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES, status: BackgroundJobStatus.QUEUED } });
    const cleared = () => getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });
    await cleared();

    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4])], 'root-admin'));
    const afterLinks = await clears();
    await cleared();
    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4])], 'root-admin'));
    const afterSameLinks = await clears();
    await asRootAdminRequest(() => seats.setSeasonSlotSeats(fixture.semifinal.id, [{ seatId: fixture.seedSeat[1], participantId: null, seedGroupId: null }], 'root-admin'));
    const afterSeats = await clears();

    expect([afterLinks.length, afterSameLinks.length, afterSeats.length]).toEqual([1, 0, 1]);
  });

  it('refuses a team keyed onto a seat a play-in link fills', async () => {
    const fixture = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    await asRootAdminRequest(() => seats.setPlayInLinks(fixture.playIn.id, [toSeat(1, fixture.seedSeat[4])], 'root-admin'));

    await expect(seats.setSeasonSlotSeats(fixture.semifinal.id, [{ seatId: fixture.seedSeat[4], participantId: fixture.playInTeams[0].participantId, seedGroupId: null }], 'root-admin'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_FED_BY_PLAY_IN' });
  });

  it('refuses each link the rule cannot place, with its code, and writes none of them', async () => {
    const fixture = await playInPlayoff();
    const other = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    const refused = async (links: Parameters<typeof seats.setPlayInLinks>[1], code: string, seasonSlotId = fixture.playIn.id) => {
      await expect(asRootAdminRequest(() => seats.setPlayInLinks(seasonSlotId, links, 'root-admin'))).rejects.toMatchObject({ code });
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

  it('refuses with 422 PLAY_IN_LINK_TARGET_TAKEN, not a 500 from the unique seat index, a test event\'s link to a seat a freed play-in test slot still links into, and writes none', async () => {
    const fixture = await playInPlayoff();
    const { seats } = integrationSportEventServices();
    const prisma = getPrisma();
    // Test copies of the slots, as the loader makes and reuses: a semifinal with the 4 seed's seat,
    // and two play-in slots of the same Season competition, each with a match 1.
    const testCopy = async (seasonSlotId: string, label: string, seatIds: readonly string[]) => {
      const slotRow = without(await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId } }), ['id', 'createdAt', 'updatedAt']);
      const copy = await prisma.sportLeagueSeasonCompetitionSlot.create({ data: { ...slotRow, isTestData: true, label } });
      const copiedSeats: string[] = [];
      for (const seatId of seatIds) {
        const seatRow = without(await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findUniqueOrThrow({ where: { id: seatId } }), ['id', 'createdAt', 'updatedAt', 'seasonTeamId', 'teamSetAt']);
        copiedSeats.push((await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({ data: { ...seatRow, sportLeagueSeasonCompetitionSlotId: copy.id, isTestData: true } })).id);
      }
      return { id: copy.id, seats: copiedSeats };
    };
    const semifinal = await testCopy(fixture.semifinal.id, 'Test semifinal', [fixture.seedSeat[4]]);
    const [seat4] = semifinal.seats;
    const firstPlayIn = await testCopy(fixture.playIn.id, 'Test play-in 1', fixture.playInSeats.slice(0, 2));
    const secondPlayIn = await testCopy(fixture.playIn.id, 'Test play-in 2', fixture.playInSeats.slice(0, 2));
    const testEvent = async (name: string, seasonSlotIds: readonly string[]) => {
      const event = await createSportEventRow(integrationOwners().events.sportEvents, {
        sportLeagueId: fixture.event.sportLeagueId, sportLeagueSeasonId: fixture.event.sportLeagueSeasonId, name, startDate: KICKOFF, status: SportEventStatus.DRAFT, autoLifecycleEnabled: false,
      });
      for (const seasonSlotId of seasonSlotIds) await prisma.sportEventSlot.create({ data: { sportEventId: event.id, sportLeagueSeasonId: fixture.event.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId } });
      return event;
    };
    // A first test event links its play-in winner into the semifinal seat, and is deleted: its
    // slots are free again, the first play-in slot keeping its link.
    const first = await testEvent('Test copy 1', [firstPlayIn.id, semifinal.id]);
    await asRootAdminRequest(() => seats.setPlayInLinks(firstPlayIn.id, [toSeat(1, seat4)], 'root-admin'));
    await prisma.sportEventSlot.deleteMany({ where: { sportEventId: first.id } });
    await prisma.sportEvent.delete({ where: { id: first.id } });
    // A second test event takes the reused semifinal slot and the other play-in slot.
    await testEvent('Test copy 2', [secondPlayIn.id, semifinal.id]);

    await expect(asRootAdminRequest(() => seats.setPlayInLinks(secondPlayIn.id, [toSeat(1, seat4)], 'root-admin'))).rejects.toMatchObject({ code: 'PLAY_IN_LINK_TARGET_TAKEN' });
    expect(await prisma.sportLeagueSeasonCompetitionPlayInLink.count({ where: { toSeasonSeatId: seat4 } })).toBe(1);
    expect(await prisma.sportLeagueSeasonCompetitionPlayInLink.count({ where: { seasonSlotId: secondPlayIn.id } })).toBe(0);
  });

  it('holds exactly one target per link in the database, and a loser never to a seat', async () => {
    const fixture = await playInPlayoff();
    const row = { sportLeagueSeasonCompetitionId: fixture.playIn.sportLeagueSeasonCompetitionId, seasonSlotId: fixture.playIn.id, matchNumber: 1 };
    await expect(getPrisma().sportLeagueSeasonCompetitionPlayInLink.create({ data: { ...row, outcome: WINNER, toSeasonSeatId: fixture.seedSeat[4], toMatchNumber: 2, toSideNumber: 1 } })).rejects.toThrow();
    await expect(getPrisma().sportLeagueSeasonCompetitionPlayInLink.create({ data: { ...row, outcome: WINNER } })).rejects.toThrow();
    await expect(getPrisma().sportLeagueSeasonCompetitionPlayInLink.create({ data: { ...row, outcome: LOSER, toSeasonSeatId: fixture.seedSeat[4] } })).rejects.toThrow();
  });
});

describe('one bracket seats save (#3132)', () => {
  it('keeps none of a save\'s seed group names when its seats are refused, so the names and seats land together or not at all', async () => {
    const fixture = await playInPlayoff();
    const group = await getPrisma().sportLeagueCompetitionSeedGroup.update({
      where: { sportLeagueCompetitionId_code: { sportLeagueCompetitionId: fixture.semifinal.definition.sportLeagueCompetitionId, code: 'LEAGUE' } },
      data: { namedPerSeason: true },
    });
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    const response = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/events/season-slots/${fixture.semifinal.id}/bracket-seats`,
      headers: rootAdmin.headers,
      payload: {
        seedGroupNames: [{ seedGroupId: group.id, name: 'South' }],
        seats: [{ seatId: fixture.seedSeat[4], participantId: null }],
        teamsSetAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json<ErrorEnvelope>().error.code).toBe('BRACKET_SEATS_SET_IN_FUTURE');
    await expect(getPrisma().sportLeagueSeasonCompetitionSeedGroup.count({ where: { seedGroupId: group.id } })).resolves.toBe(0);
  });
});

describe('A Season seed group name a board shows moves its events\' schedule version (#3914)', () => {
  it('SportEventRepository.findIdsPlayingIn answers the events played in a slot of the Season competition, once each in id order, and leaves out another competition\'s event', async () => {
    const fixture = await playInPlayoff();
    const other = await playInPlayoff();
    const events = integrationOwners().events.sportEvents;

    const found = await events.findIdsPlayingIn(fixture.semifinal.sportLeagueSeasonCompetitionId);

    expect(found).toEqual([fixture.event.id]);
    expect(found).not.toContain(other.event.id);
  });

  it('gives each event of the slot\'s Season competition one more schedule version when a root admin names a seed group, and a name sent as it stands moves none', async () => {
    const fixture = await playInPlayoff();
    const other = await playInPlayoff();
    const prisma = getPrisma();
    const group = await prisma.sportLeagueCompetitionSeedGroup.update({
      where: { sportLeagueCompetitionId_code: { sportLeagueCompetitionId: fixture.semifinal.definition.sportLeagueCompetitionId, code: 'LEAGUE' } },
      data: { namedPerSeason: true },
    });
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const name = (seedGroupName: string) => getApp().inject({
      method: 'PUT',
      url: `/api/v1/events/season-slots/${fixture.semifinal.id}/bracket-seats`,
      headers: rootAdmin.headers,
      payload: { seedGroupNames: [{ seedGroupId: group.id, name: seedGroupName }] },
    });
    const versions = async () => Promise.all([fixture.event.id, other.event.id].map(async (id) => (await prisma.sportEvent.findUniqueOrThrow({ where: { id }, select: { scheduleVersion: true, resultsVersion: true } }))));
    const before = await versions();

    const named = await name('South');
    const afterName = await versions();
    const again = await name('South');

    expect([named.statusCode, again.statusCode]).toEqual([200, 200]);
    expect(afterName).toEqual([
      { scheduleVersion: expectDefined(before[0]).scheduleVersion + 1, resultsVersion: expectDefined(before[0]).resultsVersion },
      expectDefined(before[1]),
    ]);
    expect(await versions()).toEqual(afterName);
  });
});
