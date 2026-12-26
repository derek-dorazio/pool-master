/**
 * A member's roster picks in a whole-Season tiered or budget contest against Postgres (#3075): the
 * pick writer keeps the chosen field row as its team's Season team, reads the entry's picks back as
 * the team's field row in any event, refuses a row whose team is not one of the Season's, and
 * removes only the pick named; the pick repository reads a roster of several Season teams in each
 * event; and the one read the pool check makes answers each Season team's tier and price in a
 * slot's set.
 */
import { randomUUID } from 'node:crypto';
import { RosterPickPool, type MemberPickWrite } from '@poolmaster/shared/db';
import { ParticipantType } from '@poolmaster/shared/domain';
import { contestOnEvents, entrySlotIdsOfRow } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { defineTiersByHand, tierSetSlot, valueByHand } from '../../support/event-tier-sets';
import { expectDefined } from '../../support/expect-defined';
import { seasonTeamIdOf } from '../../support/season-team';
import { createSlottedEvent } from '../../support/slotted-events';
import { asWriteRoute, cleanupTestData, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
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
const seasonPick = (entryId: string, sportEventParticipantId: string, lineupSlot: number): MemberPickWrite => ({ pool: RosterPickPool.SEASON_TEAMS, entryId, sportEventParticipantId, lineupSlot });
const addSeasonPick = async (entryId: string, sportEventParticipantId: string, lineupSlot: number) => {
  const added = await asWriteRoute(() => writer().addMemberPick(seasonPick(entryId, sportEventParticipantId, lineupSlot)));
  return expectDefined(added, `the Season team of field row ${sportEventParticipantId}`);
};

describe('ContestEntryPickWriter over Season-team picks (#3075)', () => {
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
    const at = (sportEventId: string) => ({ sportEventId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.SEASON_TEAMS });
    const inMatchday = await asWriteRoute(() => writer().findEntryEvent(fixture.entryIds[0], at(matchday)));
    const inKnockout = await asWriteRoute(() => writer().findEntryEvent(fixture.entryIds[0], at(knockout)));

    expect(stored.map((pick) => [pick.id, pick.sportLeagueSeasonTeamId, pick.lineupSlot, pick.pickSequence, pick.isAutoPicked])).toEqual([
      [firstId, second, 2, null, false],
      [secondId, first, 1, null, false],
    ]);
    await expect(prisma.contestEntryPick.count({ where: { entryId: fixture.entryIds[0] } })).resolves.toBe(0);
    expect(inMatchday?.holdsSeasonTeamPicks).toBe(true);
    expect(inMatchday?.picks).toEqual([
      { id: firstId, sportEventParticipantId: fixture.fieldRowOf(matchday, second), participantId: fixture.participantIds[1], lineupSlot: 2 },
      { id: secondId, sportEventParticipantId: fixture.fieldRowOf(matchday, first), participantId: fixture.participantIds[0], lineupSlot: 1 },
    ]);
    expect(inKnockout?.picks.map((pick) => [pick.id, pick.sportEventParticipantId])).toEqual([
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

    const read = await asWriteRoute(() => writer().findEntryEvent(fixture.entryIds[0], { sportEventId: knockout, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.SEASON_TEAMS }));

    expect(read?.picks).toEqual([]);
    expect(read?.holdsSeasonTeamPicks).toBe(true);
  });

  it('throws for a field row whose team is not one of the Season\'s, writing no pick of either kind', async () => {
    const prisma = getPrisma();
    const fixture = await seedSeasonRoster();

    await expect(asWriteRoute(() => writer().addMemberPick(seasonPick(fixture.entryIds[0], fixture.strayFieldRowId, 1)))).rejects.toThrow('has no Season team row');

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

    await expect(asWriteRoute(() => writer().addMemberPick(seasonPick(fixture.entryIds[0], fixture.fieldRowOf(knockout, first), 2)))).rejects.toMatchObject({ code: 'P2002' });
  });

  it('reads an entry\'s picks in the event in the same statements for one Season-team pick as for three', async () => {
    const one = await seedSeasonRoster();
    const three = await seedSeasonRoster();
    const [oneMatchday] = one.eventIds;
    const [threeMatchday] = three.eventIds;
    await addSeasonPick(one.entryIds[0], one.fieldRowOf(oneMatchday, one.seasonTeamIds[0]), 1);
    for (const [index, seasonTeamId] of three.seasonTeamIds.entries()) await addSeasonPick(three.entryIds[0], three.fieldRowOf(threeMatchday, seasonTeamId), index + 1);
    const read = (fixture: SeasonRoster) => recordStatements(() => asWriteRoute(() => writer().findEntryEvent(fixture.entryIds[0], { sportEventId: fixture.eventIds[0], contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.SEASON_TEAMS })));

    const oneRead = await read(one);
    const threeRead = await read(three);

    expect([oneRead.result?.picks.length, threeRead.result?.picks.length]).toEqual([1, 3]);
    expect(statementCounts(threeRead.statements)).toEqual(statementCounts(oneRead.statements));
  });
});

describe('PrismaContestEntryPickRepository over a roster of several Season teams (#3075)', () => {
  it('findByEntriesAndEvents answers each held Season team as its field row in each event, and as the Season team with no row where the event\'s field does not hold it', async () => {
    const fixture = await seedSeasonRoster();
    const [matchday, knockout] = fixture.eventIds;
    const [first, second, groupOnly] = fixture.seasonTeamIds;
    for (const [index, seasonTeamId] of fixture.seasonTeamIds.entries()) await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, seasonTeamId), index + 1);

    const read = await integrationAdapters().contestEntryPicks.findByEntriesAndEvents([fixture.entryIds[0]], fixture.eventIds);

    expect(read.map((pick) => [pick.sportEventId, pick.sportEventParticipantId]).sort((a, b) => a.join().localeCompare(b.join()))).toEqual([
      [matchday, fixture.fieldRowOf(matchday, first)],
      [matchday, fixture.fieldRowOf(matchday, second)],
      [matchday, fixture.fieldRowOf(matchday, groupOnly)],
      [knockout, fixture.fieldRowOf(knockout, first)],
      [knockout, fixture.fieldRowOf(knockout, second)],
      [knockout, null],
    ].sort((a, b) => a.join().localeCompare(b.join())));
  });

  it('countByEntries counts each held Season team once, whatever events the contest covers', async () => {
    const fixture = await seedSeasonRoster();
    const [matchday] = fixture.eventIds;
    for (const [index, seasonTeamId] of fixture.seasonTeamIds.entries()) await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, seasonTeamId), index + 1);

    const counts = await integrationAdapters().contestEntryPicks.countByEntries(fixture.entryIds);

    expect([counts.get(fixture.entryIds[0]), counts.get(fixture.entryIds[1]) ?? 0]).toEqual([3, 0]);
  });

  it('[season-teams] countByEntriesInEvent counts a held Season team in an event only where the event\'s field holds the team, as the one-event pick read lists it (#3973)', async () => {
    const fixture = await seedSeasonRoster();
    const [matchday, knockout] = fixture.eventIds;
    for (const [index, seasonTeamId] of fixture.seasonTeamIds.entries()) await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, seasonTeamId), index + 1);
    const picks = integrationAdapters().contestEntryPicks;

    const inMatchday = await picks.countByEntriesInEvent(fixture.entryIds, matchday, RosterPickPool.SEASON_TEAMS);
    const inKnockout = await picks.countByEntriesInEvent(fixture.entryIds, knockout, RosterPickPool.SEASON_TEAMS);

    // The group-stage-only team has no row in the knockout field.
    expect([inMatchday.get(fixture.entryIds[0]), inKnockout.get(fixture.entryIds[0]), inKnockout.has(fixture.entryIds[1])]).toEqual([3, 2, false]);
    expect(inKnockout.get(fixture.entryIds[0])).toBe((await picks.findByEntriesWithParticipant([fixture.entryIds[0]], { sportEventId: knockout })).length);
  });

  it('[one-event-of-pool] findByEntriesWithParticipant with the Season-team pool reads the held teams in the named event alone, as the read of both tables does (#3973)', async () => {
    const fixture = await seedSeasonRoster();
    const [matchday] = fixture.eventIds;
    for (const [index, seasonTeamId] of fixture.seasonTeamIds.entries()) await addSeasonPick(fixture.entryIds[0], fixture.fieldRowOf(matchday, seasonTeamId), index + 1);
    const picks = integrationAdapters().contestEntryPicks;

    const ofPool = await picks.findByEntriesWithParticipant([fixture.entryIds[0]], { sportEventId: matchday, pool: RosterPickPool.SEASON_TEAMS });
    const ofField = await picks.findByEntriesWithParticipant([fixture.entryIds[0]], { sportEventId: matchday, pool: RosterPickPool.EVENT_FIELD });

    expect(ofPool).toEqual(await picks.findByEntriesWithParticipant([fixture.entryIds[0]], { sportEventId: matchday }));
    expect(ofPool).toHaveLength(3);
    expect(ofField).toEqual([]);
  });
});

/** Rows in one order whatever order they were read in. */
const sorted = (rows: ReadonlyArray<readonly string[]>) => rows.map((row) => row.join(' ')).sort((a, b) => a.localeCompare(b));

describe('SportEventSlotParticipantValuationRepository.findSeasonPoolSets (#3075)', () => {
  it('answers each of the slot\'s Season teams with whether its field row there holds a tier and a price, a team valued only in another event\'s slot holding neither, and each valued row of the slot by its team, a team with no Season-team row included', async () => {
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

    const sets = await integrationAdapters().sportEventSlotParticipantValuations.findSeasonPoolSets([matchdaySlot.id]);

    // The Season is the fixture tour's, which other tests add teams to: only this test's are read here.
    const mine = new Set(fixture.participantIds);
    const set = expectDefined(sets.get(matchdaySlot.id));
    expect(set.seasonTeams.filter((team) => mine.has(team.participantId))).toEqual(expect.arrayContaining([
      { participantId: fixture.participantIds[0], tiered: true, priced: true },
      { participantId: fixture.participantIds[1], tiered: false, priced: true },
      { participantId: fixture.participantIds[2], tiered: false, priced: false },
    ]));
    expect(set.seasonTeams.filter((team) => mine.has(team.participantId))).toHaveLength(3);
    expect(set.seasonTeams.map((team) => team.participantId)).not.toContain(fixture.strayParticipantId);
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

    const none = await recordStatements(() => repository.findSeasonPoolSets([]));
    const single = await recordStatements(() => repository.findSeasonPoolSets([slots[0].id]));
    const several = await recordStatements(() => repository.findSeasonPoolSets(slots.map((slot) => slot.id)));

    expect([none.result.size, single.result.size, several.result.size]).toEqual([0, 1, 3]);
    expect(statementCounts(none.statements)).toEqual([]);
    expect(statementCounts(several.statements)).toEqual(statementCounts(single.statements));
  });
});
