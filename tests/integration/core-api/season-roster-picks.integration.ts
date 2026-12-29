/**
 * A member's roster picks in a whole-Season tiered or budget contest against Postgres (#3075): the
 * pick writer keeps the chosen field row as its team's Season team, reads the entry's picks back as
 * the team's field row in any event, refuses a row whose team is not one of the Season's, and
 * removes only the pick named; the pick repository reads a roster of several Season teams in each
 * event; and the one read the pool check makes answers each Season team's tier and price in a
 * slot's set.
 */
import { randomUUID } from 'node:crypto';
import { RosterPickPool } from '@poolmaster/shared/db';
import { ParticipantType } from '@poolmaster/shared/domain';
import { contestOnEvents, entrySlotIdsOfRow } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { defineTiersByHand, tierSetSlot, valueByHand } from '../../support/event-tier-sets';
import { expectDefined } from '../../support/expect-defined';
import { seasonTeamIdOf } from '../../support/season-team';
import { createSlottedEvent } from '../../support/slotted-events';
import { asWriteRoute, cleanupTestData, getPrisma, integrationAdapters, integrationPickWrites, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { recordStatements, statementCounts } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const DAY = 24 * 60 * 60 * 1000;

interface SeasonRoster {
  contestId: string;
  contestSeasonSlotId: string;
  /** The first group matchday's event and the knockout's, in play order. */
  eventIds: [string, string];
  entryIds: [string, string];
  /** The Season's three teams: the first two play both events, the third the first event alone. */
  seasonTeamIds: [string, string, string];
  participantIds: [string, string, string];
  /** Each team's field row in an event, by event then Season team. */
  fieldRowOf: (sportEventId: string, seasonTeamId: string) => string;
  /** A field row of the first event whose team is no Season team of the contest's Season. */
  strayFieldRowId: string;
  /** The stray row's team, a participant of the league with no Season-team row. */
  strayParticipantId: string;
}

/**
 * A league's tiered contest over two events of one Season, with two entries: three Season teams
 * all in the first event's field, two of them in the second's, and a fourth team in the first
 * event's field that is no team of the Season.
 */
async function seedSeasonRoster(): Promise<SeasonRoster> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const user = await prisma.user.create({
    data: { email: `roster-${suffix}@integration.test`, username: `roster-${suffix}`, firstName: 'Roster', lastName: 'Commissioner', status: 'ACTIVE' },
  });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `ROS${suffix.toUpperCase()}`, name: `Roster League ${suffix}`, iconKey: 'TROPHY' },
  });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() } });
  const squads = await Promise.all([1, 2].map((number) => prisma.squad.create({ data: { leagueId: league.id, name: `Roster Squad ${number} ${suffix}`, createdBy: user.id } })));

  const edition = await freshEventEdition(prisma);
  const start = Date.now() + 30 * DAY;
  const events = [];
  for (const [index, name] of ['Matchday 1', 'Knockout'].entries()) {
    events.push(await createSlottedEvent(prisma, { ...edition, name: `${name} ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date(start + index * 7 * DAY) }] }));
  }
  const [matchday, knockout] = events;
  const fieldRows = new Map<string, string>();
  const seasonTeamIds: string[] = [];
  const participantIds: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: edition.sportLeagueId, name: `Roster Team ${index} ${suffix}`, participantType: ParticipantType.TEAM } });
    participantIds.push(participant.id);
    const seasonTeamId = await seasonTeamIdOf(prisma, { ...edition, participantId: participant.id });
    seasonTeamIds.push(seasonTeamId);
    for (const event of index < 2 ? [matchday, knockout] : [matchday]) {
      const row = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } });
      fieldRows.set(`${event.id}:${seasonTeamId}`, row.id);
    }
  }
  const stray = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: edition.sportLeagueId, name: `Stray Team ${suffix}`, participantType: ParticipantType.TEAM } });
  const strayRow = await prisma.sportEventParticipant.create({ data: { sportEventId: matchday.id, participantId: stray.id } });
  const contest = await prisma.contest.create({
    data: { leagueId: league.id, ...(await contestOnEvents(prisma, [matchday.id, knockout.id])), name: `Roster Contest ${suffix}`, status: 'OPEN', contestType: 'TIERED' },
  });
  const contestSeasonSlotId = expectDefined((await entrySlotIdsOfRow(prisma, contest.id)).at(0));
  const entries = await Promise.all(squads.map((squad, index) => prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Roster Entry ${index} ${suffix}`, slots: { create: { contestSeasonSlotId } } },
  })));
  return {
    contestId: contest.id,
    contestSeasonSlotId,
    eventIds: [matchday.id, knockout.id],
    entryIds: [entries[0].id, entries[1].id],
    seasonTeamIds: [seasonTeamIds[0], seasonTeamIds[1], seasonTeamIds[2]],
    participantIds: [participantIds[0], participantIds[1], participantIds[2]],
    fieldRowOf: (sportEventId, seasonTeamId) => expectDefined(fieldRows.get(`${sportEventId}:${seasonTeamId}`)),
    strayFieldRowId: strayRow.id,
    strayParticipantId: stray.id,
  };
}

const writer = () => integrationAdapters().contestEntryPickWriter;
/** A member's pick of a field row, as the pick room writes it, in the row's event; answers the stored pick's id. */
const addSeasonPick = async (entryId: string, sportEventParticipantId: string, lineupSlot: number) => {
  const { participantId, sportEvent } = await getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: sportEventParticipantId }, select: { participantId: true, sportEvent: { select: { id: true, sportLeagueSeasonId: true } } } });
  const { contestId } = await getPrisma().contestEntry.findUniqueOrThrow({ where: { id: entryId }, select: { contestId: true } });
  await integrationPickWrites().changeEntryPick({
    entryId,
    pool: RosterPickPool.SEASON_TEAMS,
    sportEventId: sportEvent.id,
    sportLeagueSeasonId: sportEvent.sportLeagueSeasonId,
    contestSeasonSlotId: expectDefined((await entrySlotIdsOfRow(getPrisma(), contestId)).at(0)),
    at: new Date(),
    decide: () => ({ removePickId: null, add: { sportEventParticipantId, participantId, lineupSlot } }),
    settle: () => null,
  });
  return (await getPrisma().contestEntrySeasonTeamPick.findFirstOrThrow({ where: { entryId, lineupSlot }, select: { id: true } })).id;
};
/** The entry's picks in the event, as a change of them reads them under the entry's lock. */
const lockedPicks = (entryId: string, sportEventId: string) => integrationAdapters().rosterPicks.findOfEntryInEvent(entryId, sportEventId, RosterPickPool.SEASON_TEAMS);

describe('ContestEntryPickService over Season-team picks (#3075)', () => {
  it('keeps a member\'s pick of a field row as that row\'s Season team, not auto-picked, with no field-row pick, and reads it back as the team\'s row in each event, oldest first', async () => {
    const prisma = getPrisma();
    const fixture = await seedSeasonRoster();
    const [matchday, knockout] = fixture.eventIds;
    const [first, second] = fixture.seasonTeamIds;
    const firstId = await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, second), 2);
    const secondId = await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, first), 1);
    await prisma.contestEntrySeasonTeamPick.update({ where: { id: firstId }, data: { pickedAt: new Date('2026-06-01T10:00:00.000Z') } });
    await prisma.contestEntrySeasonTeamPick.update({ where: { id: secondId }, data: { pickedAt: new Date('2026-06-01T11:00:00.000Z') } });

    const stored = await prisma.contestEntrySeasonTeamPick.findMany({ where: { entryId: fixture.entryIds[0] }, orderBy: { pickedAt: 'asc' } });
    const inMatchday = await lockedPicks(fixture.entryIds[0], matchday);
    const inKnockout = await lockedPicks(fixture.entryIds[0], knockout);

    expect(stored.map((pick) => [pick.id, pick.sportLeagueSeasonTeamId, pick.lineupSlot, pick.pickSequence, pick.isAutoPicked])).toEqual([
      [firstId, second, 2, null, false],
      [secondId, first, 1, null, false],
    ]);
    await expect(prisma.contestEntryPick.count({ where: { entryId: fixture.entryIds[0] } })).resolves.toBe(0);
    expect((await writer().findEntrySlot(fixture.entryIds[0], fixture.contestSeasonSlotId))?.holdsSeasonTeamPicks).toBe(true);
    expect(inMatchday).toEqual([
      { id: firstId, sportEventParticipantId: fixture.fieldRowOf(matchday, second), participantId: fixture.participantIds[1], lineupSlot: 2 },
      { id: secondId, sportEventParticipantId: fixture.fieldRowOf(matchday, first), participantId: fixture.participantIds[0], lineupSlot: 1 },
    ]);
    expect(inKnockout.map((pick) => [pick.id, pick.sportEventParticipantId])).toEqual([
      [firstId, fixture.fieldRowOf(knockout, second)],
      [secondId, fixture.fieldRowOf(knockout, first)],
    ]);
  });

  it('reads no pick in an event whose field holds no row for the picked team, and leaves out another entry\'s pick', async () => {
    const fixture = await seedSeasonRoster();
    const [matchday, knockout] = fixture.eventIds;
    const [first, , groupOnly] = fixture.seasonTeamIds;
    await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, groupOnly), 1);
    await addSeasonPick(fixture.entryIds[1], fixture.fieldRowOf(matchday, first), 1);

    await expect(lockedPicks(fixture.entryIds[0], knockout)).resolves.toEqual([]);
  });

  it('throws for a field row whose team is not one of the Season\'s, writing no pick of either kind', async () => {
    const prisma = getPrisma();
    const fixture = await seedSeasonRoster();

    await expect(addSeasonPick(fixture.entryIds[0], fixture.strayFieldRowId, 1)).rejects.toThrow('has no Season team row');

    await expect(prisma.contestEntrySeasonTeamPick.count({ where: { entryId: fixture.entryIds[0] } })).resolves.toBe(0);
    await expect(prisma.contestEntryPick.count({ where: { entryId: fixture.entryIds[0] } })).resolves.toBe(0);
  });

  it('[leaves-others] removePick on Season teams deletes the one pick named, leaving the entry\'s other pick and another entry\'s pick of the same team', async () => {
    const prisma = getPrisma();
    const fixture = await seedSeasonRoster();
    const [matchday] = fixture.eventIds;
    const [first, second] = fixture.seasonTeamIds;
    const removedId = await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, first), 1);
    const keptId = await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, second), 2);
    const otherId = await addSeasonPick(fixture.entryIds[1], fixture.fieldRowOf(matchday, first), 1);

    await asWriteRoute(() => writer().removePick({ pool: RosterPickPool.SEASON_TEAMS, pickId: removedId }));

    const left = await prisma.contestEntrySeasonTeamPick.findMany({ where: { entry: { contestId: fixture.contestId } }, select: { id: true } });
    expect(left.map((pick) => pick.id).sort()).toEqual([keptId, otherId].sort());
  });

  it('refuses a second pick of the same Season team by one entry by the table\'s key, through another of the team\'s field rows too', async () => {
    const fixture = await seedSeasonRoster();
    const [matchday, knockout] = fixture.eventIds;
    const [first] = fixture.seasonTeamIds;
    await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, first), 1);

    await expect(addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(knockout, first), 2)).rejects.toMatchObject({ code: 'P2002' });
  });

  it('reads an entry\'s picks in the event in the same statements for one Season-team pick as for three', async () => {
    const one = await seedSeasonRoster();
    const three = await seedSeasonRoster();
    const [oneMatchday] = one.eventIds;
    const [threeMatchday] = three.eventIds;
    await addSeasonPick(one.entryIds[0], one.fieldRowOf(oneMatchday, one.seasonTeamIds[0]), 1);
    for (const [index, seasonTeamId] of three.seasonTeamIds.entries()) await addSeasonPick(three.entryIds[0], three.fieldRowOf(threeMatchday, seasonTeamId), index + 1);
    const read = (fixture: SeasonRoster) => recordStatements(() => lockedPicks(fixture.entryIds[0], fixture.eventIds[0]));

    const oneRead = await read(one);
    const threeRead = await read(three);

    expect([oneRead.result.length, threeRead.result.length]).toEqual([1, 3]);
    expect(statementCounts(threeRead.statements)).toEqual(statementCounts(oneRead.statements));
  });
});

describe('RosterPicks over a roster of several Season teams (#3075)', () => {
  it('findByEntriesAndEvents answers each held Season team as its field row in each event, and as the Season team with no row where the event\'s field does not hold it', async () => {
    const fixture = await seedSeasonRoster();
    const [matchday, knockout] = fixture.eventIds;
    const [first, second, groupOnly] = fixture.seasonTeamIds;
    for (const [index, seasonTeamId] of fixture.seasonTeamIds.entries()) await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, seasonTeamId), index + 1);

    const read = await integrationAdapters().rosterPicks.findByEntriesAndEvents([fixture.entryIds[0]], fixture.eventIds, RosterPickPool.SEASON_TEAMS);

    expect(read.map((pick) => [pick.sportEventId, pick.sportEventParticipantId]).sort((a, b) => a.join().localeCompare(b.join()))).toEqual([
      [matchday, fixture.fieldRowOf(matchday, first)],
      [matchday, fixture.fieldRowOf(matchday, second)],
      [matchday, fixture.fieldRowOf(matchday, groupOnly)],
      [knockout, fixture.fieldRowOf(knockout, first)],
      [knockout, fixture.fieldRowOf(knockout, second)],
      [knockout, null],
    ].sort((a, b) => a.join().localeCompare(b.join())));
  });

  it('[season-teams] ContestEntryPickRepository.countByEntriesInEvent counts a held Season team in an event only where the event\'s field holds the team, as the one-event pick read lists it (#3973)', async () => {
    const fixture = await seedSeasonRoster();
    const [matchday, knockout] = fixture.eventIds;
    for (const [index, seasonTeamId] of fixture.seasonTeamIds.entries()) await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, seasonTeamId), index + 1);
    const { contestEntryPicks: picks, rosterPicks } = integrationAdapters();

    const inMatchday = await picks.countByEntriesInEvent(fixture.entryIds, matchday, RosterPickPool.SEASON_TEAMS);
    const inKnockout = await picks.countByEntriesInEvent(fixture.entryIds, knockout, RosterPickPool.SEASON_TEAMS);

    // The group-stage-only team has no row in the knockout field.
    expect([inMatchday.get(fixture.entryIds[0]), inKnockout.get(fixture.entryIds[0]), inKnockout.has(fixture.entryIds[1])]).toEqual([3, 2, false]);
    expect(inKnockout.get(fixture.entryIds[0])).toBe((await rosterPicks.findByEntriesInEvent([fixture.entryIds[0]], knockout, RosterPickPool.SEASON_TEAMS)).length);
  });

  it('[season-teams] findByEntriesInEvent reads the held teams in the named event, as their rows in its field, and the field-row table holds none of them (#3973)', async () => {
    const fixture = await seedSeasonRoster();
    const [matchday] = fixture.eventIds;
    for (const [index, seasonTeamId] of fixture.seasonTeamIds.entries()) await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, seasonTeamId), index + 1);
    const picks = integrationAdapters().rosterPicks;

    const ofPool = await picks.findByEntriesInEvent([fixture.entryIds[0]], matchday, RosterPickPool.SEASON_TEAMS);
    const ofField = await picks.findByEntriesInEvent([fixture.entryIds[0]], matchday, RosterPickPool.EVENT_FIELD);

    expect(ofPool.map((pick) => pick.sportEventParticipantId).sort()).toEqual(fixture.seasonTeamIds.map((id) => fixture.fieldRowOf(matchday, id)).sort());
    expect(ofField).toEqual([]);
  });
});

/** Rows in one order whatever order they were read in. */
const sorted = (rows: ReadonlyArray<readonly string[]>) => rows.map((row) => row.join(' ')).sort((a, b) => a.localeCompare(b));

describe('SportEventSlotParticipantValuationRepository.findSeasonPoolRows (#3075)', () => {
  it('answers the slot\'s Season and each of its rows by its team with whether it holds a tier and a price, a team with no Season-team row included and one valued only in another event\'s slot left out', async () => {
    const prisma = getPrisma();
    const fixture = await seedSeasonRoster();
    const [matchday, knockout] = fixture.eventIds;
    const [first, second] = fixture.seasonTeamIds;
    const matchdaySlot = await tierSetSlot(prisma, matchday);
    const knockoutSlot = await tierSetSlot(prisma, knockout);
    await defineTiersByHand(prisma, matchdaySlot, [{ tierKey: 'A', tierNumber: 1 }]);
    await valueByHand(prisma, matchdaySlot, [
      { sportEventParticipantId: fixture.fieldRowOf(matchday, first), tierKey: 'A', price: 9_000 },
      { sportEventParticipantId: fixture.fieldRowOf(matchday, second), price: 7_000 },
      { sportEventParticipantId: fixture.strayFieldRowId, tierKey: 'A' },
    ]);
    await defineTiersByHand(prisma, knockoutSlot, [{ tierKey: 'A', tierNumber: 1 }]);
    await valueByHand(prisma, knockoutSlot, [{ sportEventParticipantId: fixture.fieldRowOf(knockout, second), tierKey: 'A', price: 8_000 }]);

    const sets = await integrationAdapters().sportEventSlotParticipantValuations.findSeasonPoolRows([matchdaySlot.id]);

    const set = expectDefined(sets.get(matchdaySlot.id));
    const { sportLeagueSeasonId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: matchday }, select: { sportLeagueSeasonId: true } });
    expect(set.sportLeagueSeasonId).toBe(sportLeagueSeasonId);
    // The slot's valued rows: the two Season teams' and the stray team's, which has no Season-team row.
    expect(sorted(set.rows.map((row) => [row.participantId, String(row.tiered), String(row.priced)]))).toEqual(sorted([
      [fixture.participantIds[0], 'true', 'true'],
      [fixture.participantIds[1], 'false', 'true'],
      [fixture.strayParticipantId, 'true', 'false'],
    ]));
    expect([...sets.keys()]).toEqual([matchdaySlot.id]);
  });

  it('reads nothing for no slot, and answers several slots in the same statements as one', async () => {
    const prisma = getPrisma();
    const one = await seedSeasonRoster();
    const two = await seedSeasonRoster();
    const slots = [await tierSetSlot(prisma, one.eventIds[0]), await tierSetSlot(prisma, two.eventIds[0]), await tierSetSlot(prisma, two.eventIds[1])];
    const repository = integrationAdapters().sportEventSlotParticipantValuations;

    const none = await recordStatements(() => repository.findSeasonPoolRows([]));
    const single = await recordStatements(() => repository.findSeasonPoolRows([slots[0].id]));
    const several = await recordStatements(() => repository.findSeasonPoolRows(slots.map((slot) => slot.id)));

    expect([none.result.size, single.result.size, several.result.size]).toEqual([0, 1, 3]);
    expect(statementCounts(none.statements)).toEqual([]);
    expect(statementCounts(several.statements)).toEqual(statementCounts(single.statements));
  });
});

describe('BracketSeatRepository.findSeasonTeamParticipantIds (#3075)', () => {
  it('answers each Season\'s teams by their participants, a team with a field row but no Season-team row left out, and a Season with no team not at all, in one statement however many Seasons', async () => {
    const prisma = getPrisma();
    const fixture = await seedSeasonRoster();
    const { sportLeagueSeasonId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: fixture.eventIds[0] }, select: { sportLeagueSeasonId: true } });
    const teamless = randomUUID();
    const seats = integrationAdapters().bracketSeats;

    const single = await recordStatements(() => seats.findSeasonTeamParticipantIds([sportLeagueSeasonId]));
    const both = await recordStatements(() => seats.findSeasonTeamParticipantIds([sportLeagueSeasonId, teamless]));

    // The Season is the fixture tour's, which other tests add teams to: only this test's are read here.
    const mine = new Set([...fixture.participantIds, fixture.strayParticipantId]);
    expect(expectDefined(both.result.get(sportLeagueSeasonId)).filter((id) => mine.has(id)).sort()).toEqual([...fixture.participantIds].sort());
    expect(both.result.has(teamless)).toBe(false);
    expect(statementCounts(both.statements)).toEqual(statementCounts(single.statements));
    expect((await seats.findSeasonTeamParticipantIds([])).size).toBe(0);
  });
});
