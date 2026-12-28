/**
 * Whole-Season coverage against Postgres (#2971 slice D): a draw's Season-team picks, the one
 * read that resolves them to each event's field rows beside field-row picks, the removals that
 * take them, the reads the draw and the template rule make, and the template refusals at the API;
 * and a survivor or pick'em's weeks and board key as a later event appears (slice E).
 */
import { randomUUID } from 'node:crypto';
import { RosterPickPool } from '@poolmaster/shared/db';
import { ContestType, ParticipantType, TemplateCoverageMode } from '@poolmaster/shared/domain';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { PrismaContestEntryRepository, PrismaContestRepository, PrismaLeagueRepository, PrismaSquadRepository } from '../../../packages/core-api/src/adapters';
import { contestOnEvents, contestTemplateId, entrySlotIdsOfRow, withFixtureConfiguration } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { rowLocksOver } from '../../support/lock-code';
import { seasonTeamIdOf } from '../../support/season-team';
import { createEventOnSlots, createSlottedEvent } from '../../support/slotted-events';
import { testSlotIdIn } from '../../support/test-slots';
import { asWriteRoute, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationPickWrites, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { loadSurvivorRecords, openWeekShapes } from '../../../packages/core-api/src/modules/contests/survivor-standings';
import { createEventGamesReader } from '../../../packages/core-api/src/modules/events/wiring';
import { recordStatements, statementCounts } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const DAY = 24 * 60 * 60 * 1000;

interface SeasonDraw {
  leagueId: string;
  contestId: string;
  userId: string;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** The group stage's event and the knockout's, in play order. */
  eventIds: [string, string];
  entryIds: [string, string];
  squadIds: [string, string];
  /** The Season's three teams: the first two play both events, the third the first event alone. */
  seasonTeamIds: [string, string, string];
  /** Each team's field row in an event, by event then Season team. */
  fieldRowOf: (sportEventId: string, seasonTeamId: string) => string | undefined;
}

/**
 * A league's random draw over two events of one Season, with two entries: three Season teams all
 * in the first event's field, two of them in the second's.
 */
async function seedSeasonContest(): Promise<SeasonDraw> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const user = await prisma.user.create({
    data: { email: `season-${suffix}@integration.test`, username: `season-${suffix}`, firstName: 'Season', lastName: 'Commissioner', status: 'ACTIVE' },
  });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `SEA${suffix.toUpperCase()}`, name: `Season League ${suffix}`, iconKey: 'TROPHY' },
  });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() } });
  const squads = await Promise.all([1, 2].map((number) => prisma.squad.create({ data: { leagueId: league.id, name: `Season Squad ${number} ${suffix}`, createdBy: user.id } })));

  const edition = await freshEventEdition(prisma);
  const start = Date.now() + 30 * DAY;
  const events = [];
  for (const [index, name] of ['Group stage', 'Knockout'].entries()) {
    events.push(await createSlottedEvent(prisma, { ...edition, name: `${name} ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date(start + index * 7 * DAY) }] }));
  }
  const [groupStage, knockout] = events;
  const fieldRows = new Map<string, string>();
  const seasonTeamIds: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: edition.sportLeagueId, name: `Season Team ${index} ${suffix}`, participantType: ParticipantType.TEAM } });
    const seasonTeamId = await seasonTeamIdOf(prisma, { ...edition, participantId: participant.id });
    seasonTeamIds.push(seasonTeamId);
    for (const event of index < 2 ? [groupStage, knockout] : [groupStage]) {
      const row = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } });
      fieldRows.set(`${event.id}:${seasonTeamId}`, row.id);
    }
  }
  const contest = await prisma.contest.create({
    data: { leagueId: league.id, ...(await contestOnEvents(prisma, [groupStage.id, knockout.id])), name: `Season Contest ${suffix}`, status: 'OPEN', contestType: 'RANDOM_DRAW' },
  });
  // A random draw keeps one row per entry (#2016), on the contest's first covered slot.
  const contestSeasonSlotId = expectDefined((await entrySlotIdsOfRow(prisma, contest.id)).at(0));
  const entries = await Promise.all(squads.map((squad, index) => prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Season Entry ${index} ${suffix}`, slots: { create: { contestSeasonSlotId } } },
  })));
  return {
    leagueId: league.id,
    contestId: contest.id,
    userId: user.id,
    sportLeagueId: edition.sportLeagueId,
    sportLeagueSeasonId: edition.sportLeagueSeasonId,
    eventIds: [groupStage.id, knockout.id],
    entryIds: [entries[0].id, entries[1].id],
    squadIds: [squads[0].id, squads[1].id],
    seasonTeamIds: [seasonTeamIds[0], seasonTeamIds[1], seasonTeamIds[2]],
    fieldRowOf: (sportEventId, seasonTeamId) => fieldRows.get(`${sportEventId}:${seasonTeamId}`),
  };
}

/** Deals the first entry the first Season team (in both events) and the second entry the third (in the first event alone). */
async function drawSeasonTeams(fixture: SeasonDraw): Promise<void> {
  const [first, second] = fixture.entryIds;
  const [inBoth, undealt, groupOnly] = fixture.seasonTeamIds;
  await integrationPickWrites().recordDraw({
    contestId: fixture.contestId,
    seed: 'season-seed',
    pool: RosterPickPool.SEASON_TEAMS,
    fieldOrder: [inBoth, groupOnly, undealt],
    entryOrder: [first, second],
    drawnByUserId: fixture.userId,
    sportEventId: fixture.eventIds[0],
    entries: [{ entryId: first, dealtIds: [inBoth] }, { entryId: second, dealtIds: [groupOnly] }],
  });
}

const seasonPicksOf = (contestId: string) => getPrisma().contestEntrySeasonTeamPick.findMany({ where: { entry: { contestId } }, orderBy: { pickSequence: 'asc' } });
const picks = () => integrationAdapters().contestEntryPicks;
/** Rows in one order whatever order they were read in. */
const sorted = (rows: ReadonlyArray<ReadonlyArray<string | null | undefined>>) => rows.map((row) => row.join(' ')).sort((a, b) => a.localeCompare(b));

describe('a draw of a Season\'s teams (#2971)', () => {
  it('writes each dealt team as a Season-team pick with its deal order, auto-picked, and no field-row pick, with the draw\'s order kept as Season team ids', async () => {
    const fixture = await seedSeasonContest();
    const [first, second] = fixture.entryIds;
    const [inBoth, undealt, groupOnly] = fixture.seasonTeamIds;

    await drawSeasonTeams(fixture);

    expect((await seasonPicksOf(fixture.contestId)).map((pick) => [pick.entryId, pick.sportLeagueSeasonTeamId, pick.lineupSlot, pick.pickSequence, pick.isAutoPicked]))
      .toEqual([[first, inBoth, 1, 1, true], [second, groupOnly, 1, 2, true]]);
    await expect(getPrisma().contestEntryPick.count({ where: { entry: { contestId: fixture.contestId } } })).resolves.toBe(0);
    await expect(getPrisma().contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId }, select: { fieldOrder: true } }))
      .resolves.toEqual({ fieldOrder: [inBoth, groupOnly, undealt] });
    const slots = await getPrisma().contestEntrySlot.findMany({ where: { contestId: fixture.contestId } });
    expect(slots.map((slot) => slot.status)).toEqual(['SUBMITTED', 'SUBMITTED']);
  });
});

describe('ContestEntryPickWriter.findEntryEvent on a whole-Season entry (#2971)', () => {
  it('says a drawn whole-Season entry holds Season-team picks, which is what refuses it a field-row pick, and that an entry with none does not', async () => {
    const drawn = await seedSeasonContest();
    const undrawn = await seedSeasonContest();
    await drawSeasonTeams(drawn);
    const read = async (fixture: SeasonDraw) => {
      const contestSeasonSlotId = expectDefined((await entrySlotIdsOfRow(getPrisma(), fixture.contestId)).at(0));
      return asWriteRoute(() => integrationAdapters().contestEntryPickWriter.findEntryEvent(fixture.entryIds[0], { sportEventId: fixture.eventIds[0], contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD }));
    };

    expect((await read(drawn))?.holdsSeasonTeamPicks).toBe(true);
    expect((await read(undrawn))?.holdsSeasonTeamPicks).toBe(false);
  });
});

describe('PrismaContestEntryPickRepository over both pick tables (#2971)', () => {
  it('findByEntriesAndEvents answers a Season-team pick as its team\'s field row in each event asked for, and as the Season team itself, with no row, in a covered event whose field does not hold the team', async () => {
    const fixture = await seedSeasonContest();
    const [first, second] = fixture.entryIds;
    const [inBoth, , groupOnly] = fixture.seasonTeamIds;
    const [groupStage, knockout] = fixture.eventIds;
    await drawSeasonTeams(fixture);

    const both = await picks().findByEntriesAndEvents(fixture.entryIds, fixture.eventIds);
    const knockoutAlone = await picks().findByEntriesAndEvents(fixture.entryIds, [knockout]);

    expect(sorted(both.map((pick) => [pick.entryId, pick.sportEventId, pick.sportEventParticipantId]))).toEqual(sorted([
      [first, groupStage, fixture.fieldRowOf(groupStage, inBoth)],
      [first, knockout, fixture.fieldRowOf(knockout, inBoth)],
      [second, groupStage, fixture.fieldRowOf(groupStage, groupOnly)],
      [second, knockout, null],
    ]));
    expect(knockoutAlone.map((pick) => [pick.entryId, pick.sportEventParticipantId])).toEqual([[first, fixture.fieldRowOf(knockout, inBoth)], [second, null]]);
    const [outside] = knockoutAlone.filter((pick) => pick.sportEventParticipantId === null);
    const team = await getPrisma().sportLeagueSeasonTeam.findUniqueOrThrow({ where: { id: groupOnly }, select: { team: { select: { id: true, name: true } } } });
    expect(outside).toMatchObject({ sportEventId: knockout, seasonTeam: { sportLeagueSeasonTeamId: groupOnly, participantId: team.team.id, participantName: team.team.name } });
    // One pick, whichever event it is read in.
    expect(new Set(both.filter((pick) => pick.entryId === first).map((pick) => pick.id)).size).toBe(1);
  });

  it('findByEntriesAndEvents answers no pick at all for a Season-team pick in an event its contest does not cover', async () => {
    const fixture = await seedSeasonContest();
    const other = await seedSeasonContest();
    await drawSeasonTeams(fixture);

    await expect(picks().findByEntriesAndEvents(fixture.entryIds, other.eventIds)).resolves.toEqual([]);
  });

  it('findByEntriesAndEvents and findByEntriesWithParticipant read Season-team picks in the same statements for one entry in one event as for every entry in every event', async () => {
    const fixture = await seedSeasonContest();
    const [first] = fixture.entryIds;
    const [groupStage] = fixture.eventIds;
    await drawSeasonTeams(fixture);

    const oneInEvents = await recordStatements(() => picks().findByEntriesAndEvents([first], [groupStage]));
    const manyInEvents = await recordStatements(() => picks().findByEntriesAndEvents(fixture.entryIds, fixture.eventIds));
    const oneWithParticipant = await recordStatements(() => picks().findByEntriesWithParticipant([first]));
    const manyWithParticipant = await recordStatements(() => picks().findByEntriesWithParticipant(fixture.entryIds));

    expect(manyInEvents.result).toHaveLength(4);
    expect(statementCounts(manyInEvents.statements)).toEqual(statementCounts(oneInEvents.statements));
    expect(manyWithParticipant.result).toHaveLength(2);
    expect(statementCounts(manyWithParticipant.statements)).toEqual(statementCounts(oneWithParticipant.statements));
  });

  it('findByEntriesWithParticipant answers a Season-team pick once for every event, as its team\'s row in the contest\'s first event, and in one event as its row there', async () => {
    const fixture = await seedSeasonContest();
    const [first, second] = fixture.entryIds;
    const [inBoth, , groupOnly] = fixture.seasonTeamIds;
    const [groupStage, knockout] = fixture.eventIds;
    await drawSeasonTeams(fixture);

    const everyEvent = await picks().findByEntriesWithParticipant(fixture.entryIds);
    const inKnockout = await picks().findByEntriesInEvent(fixture.entryIds, knockout, RosterPickPool.SEASON_TEAMS);

    expect(everyEvent.map((pick) => [pick.entryId, pick.sportEventParticipantId])).toEqual([
      [first, fixture.fieldRowOf(groupStage, inBoth)],
      [second, fixture.fieldRowOf(groupStage, groupOnly)],
    ]);
    expect(inKnockout.map((pick) => [pick.entryId, pick.sportEventParticipantId])).toEqual([[first, fixture.fieldRowOf(knockout, inBoth)]]);
  });

  it('countByEntries counts a Season-team pick once and a field-row pick once, and reads field-row picks as before beside them', async () => {
    const season = await seedSeasonContest();
    const event = await seedSeasonContest();
    await drawSeasonTeams(season);
    // The other contest's draw deals field rows of its first event, as every other coverage does.
    const [groupStage] = event.eventIds;
    const rows = event.seasonTeamIds.map((seasonTeamId) => expectDefined(event.fieldRowOf(groupStage, seasonTeamId)));
    await integrationPickWrites().recordDraw({
      contestId: event.contestId, seed: 'event-seed', pool: RosterPickPool.EVENT_FIELD, fieldOrder: rows, entryOrder: [...event.entryIds], drawnByUserId: event.userId, sportEventId: groupStage,
      entries: [{ entryId: event.entryIds[0], dealtIds: [rows[0], rows[2]] }, { entryId: event.entryIds[1], dealtIds: [rows[1]] }],
    });

    const counts = await picks().countByEntries([...season.entryIds, ...event.entryIds]);
    const fieldPicks = await picks().findByEntriesAndEvents(event.entryIds, event.eventIds);

    expect([...season.entryIds, ...event.entryIds].map((id) => counts.get(id))).toEqual([1, 1, 2, 1]);
    expect(sorted(fieldPicks.map((pick) => [pick.entryId, pick.sportEventId, pick.sportEventParticipantId])))
      .toEqual(sorted([[event.entryIds[0], groupStage, rows[0]], [event.entryIds[0], groupStage, rows[2]], [event.entryIds[1], groupStage, rows[1]]]));
    await expect(seasonPicksOf(event.contestId)).resolves.toEqual([]);
  });
});

/** A slot the contest covers that no event holds yet, as a knockout's slot is before its event is synced. */
async function coverSlotNoEventHolds(fixture: SeasonDraw): Promise<string> {
  const seasonSlotId = await testSlotIdIn(getPrisma(), fixture.sportLeagueId, fixture.sportLeagueSeasonId, new Date(Date.now() + 60 * DAY), null, false);
  await getPrisma().contestSeasonSlot.create({ data: { contestId: fixture.contestId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId } });
  return seasonSlotId;
}

const eventOnSlot = (fixture: SeasonDraw, seasonSlotId: string) => createEventOnSlots(getPrisma(), { sportLeagueId: fixture.sportLeagueId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, name: `Final ${randomUUID().slice(0, 8)}`, status: 'SCHEDULED', seasonSlotIds: [seasonSlotId] });

describe('a whole-Season survivor or pick\'em\'s weeks as its events appear (#2971 slice E)', () => {
  it('loadSurvivorRecords keeps every week\'s number when a later covered slot comes to hold an event, which then joins as the next week', async () => {
    const fixture = await seedSeasonContest();
    await getPrisma().contest.update({ where: { id: fixture.contestId }, data: { contestType: ContestType.SURVIVOR } });
    const seasonSlotId = await coverSlotNoEventHolds(fixture);
    const adapters = integrationAdapters();
    const weeksOf = async () => {
      const contest = expectDefined(await adapters.contests.findWithDrawById(fixture.contestId) ?? undefined);
      const { weeks } = await loadSurvivorRecords({ sportEvents: adapters.sportEvents, slotStandings: adapters.contestEntrySlotStandings, predictions: adapters.contestEntryRoundMatchPredictions }, contest, [], new Date(), openWeekShapes(createEventGamesReader(adapters)));
      return weeks.map((week) => [week.weekNumber, week.event.id]);
    };

    const before = await weeksOf();
    const final = await eventOnSlot(fixture, seasonSlotId);

    expect(before).toEqual([[1, fixture.eventIds[0]], [2, fixture.eventIds[1]]]);
    await expect(weeksOf()).resolves.toEqual([[1, fixture.eventIds[0]], [2, fixture.eventIds[1]], [3, final.id]]);
  });
});

describe('a board\'s key when an event comes to hold a covered slot (#2971)', () => {
  it.each([ContestType.RANDOM_DRAW, ContestType.SURVIVOR, ContestType.PICK_EM])('findLeaderboardInputVersions names the new event once a slot a %s contest already covers comes to hold one, so the kept board is not served', async (contestType) => {
    const fixture = await seedSeasonContest();
    await getPrisma().contest.update({ where: { id: fixture.contestId }, data: { contestType } });
    const seasonSlotId = await coverSlotNoEventHolds(fixture);
    const eventsOf = async () => {
      const [versions] = await integrationAdapters().contests.findLeaderboardInputVersions([fixture.contestId]);
      return sorted(expectDefined(versions).events.map(({ sportEventId }) => [sportEventId]));
    };

    const before = await eventsOf();
    const final = await eventOnSlot(fixture, seasonSlotId);

    expect(before).toEqual(sorted(fixture.eventIds.map((id) => [id])));
    await expect(eventsOf()).resolves.toEqual(sorted([...fixture.eventIds, final.id].map((id) => [id])));
  });
});

describe('removals take an entry\'s Season-team picks (#2971)', () => {
  const locks = () => rowLocksOver(getAppPrisma());
  /** Two drawn whole-Season contests: the one a removal acts on and one it must leave alone. */
  async function drawnPair() {
    const [target, other] = [await seedSeasonContest(), await seedSeasonContest()];
    await drawSeasonTeams(target);
    await drawSeasonTeams(other);
    return { target, other };
  }

  it('[leaves-others] PrismaContestRepository.delete deletes a contest with its entries\' Season-team picks, leaving another contest\'s', async () => {
    const { target, other } = await drawnPair();

    await new PrismaContestRepository(getAppPrisma(), locks()).delete(target.contestId);

    await expect(seasonPicksOf(target.contestId)).resolves.toEqual([]);
    await expect(getPrisma().contest.findUnique({ where: { id: target.contestId } })).resolves.toBeNull();
    await expect(seasonPicksOf(other.contestId)).resolves.toHaveLength(2);
  });

  it('[leaves-others] PrismaContestEntryRepository.delete deletes an undrawn contest\'s entry with its Season-team pick, leaving the contest\'s other entry\'s', async () => {
    const fixture = await seedSeasonContest();
    const [first, second] = fixture.entryIds;
    // Season-team picks with no draw row: the entry delete refuses a drawn contest's entry.
    await getPrisma().contestEntrySeasonTeamPick.createMany({ data: [
      { entryId: first, sportLeagueSeasonTeamId: fixture.seasonTeamIds[0], isAutoPicked: true },
      { entryId: second, sportLeagueSeasonTeamId: fixture.seasonTeamIds[1], isAutoPicked: true },
    ] });

    const result = await asWriteRoute(() => new PrismaContestEntryRepository(getAppPrisma(), locks()).delete(first));

    expect(result).toEqual({ status: 'deleted' });
    expect((await seasonPicksOf(fixture.contestId)).map((pick) => pick.entryId)).toEqual([second]);
  });

  it('[leaves-others] PrismaSquadRepository.deleteSquadCascade deletes a team with its entries\' Season-team picks, leaving another team\'s entry and pick in the same contest', async () => {
    const fixture = await seedSeasonContest();
    await drawSeasonTeams(fixture);
    const [gone, kept] = fixture.squadIds;
    // Only an inactive team is deleted.
    await getPrisma().squad.update({ where: { id: gone }, data: { status: 'INACTIVE' } });

    const deleted = await asWriteRoute(() => new PrismaSquadRepository(getAppPrisma(), locks()).deleteSquadCascade(gone));

    expect(deleted).toBe(true);
    expect((await seasonPicksOf(fixture.contestId)).map((pick) => pick.entryId)).toEqual([fixture.entryIds[1]]);
    await expect(getPrisma().squad.findUnique({ where: { id: kept }, select: { id: true } })).resolves.toEqual({ id: kept });
  });

  it('[leaves-others] PrismaLeagueRepository.deleteLeagueCascade deletes an inactive league with its contests\' Season-team picks, leaving another league\'s', async () => {
    const { target, other } = await drawnPair();
    await getPrisma().league.update({ where: { id: target.leagueId }, data: { status: 'INACTIVE' } });

    const deleted = await asWriteRoute(() => new PrismaLeagueRepository(getAppPrisma(), locks()).deleteLeagueCascade(target.leagueId));

    expect(deleted).toBe(true);
    await expect(getPrisma().contestEntrySeasonTeamPick.count({ where: { entryId: { in: target.entryIds } } })).resolves.toBe(0);
    await expect(seasonPicksOf(other.contestId)).resolves.toHaveLength(2);
  });
});

describe('a contest\'s coverage once made (#2971)', () => {
  it('keeps the slots it covered when it was made: an event and slot added to its Season afterwards are not covered, and its first covered slot does not move', async () => {
    const fixture = await seedSeasonContest();
    const contests = integrationAdapters().contests;
    const before = expectDefined(await contests.findWithCoverageById(fixture.contestId)).coveredSlots.map((slot) => slot.seasonSlotId);

    // A later load adds a slot to the same Season, earlier than every covered one.
    const added = await createSlottedEvent(getPrisma(), {
      sportLeagueId: fixture.sportLeagueId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, name: `Added later ${randomUUID().slice(0, 8)}`, status: 'SCHEDULED', slots: [{ startsAt: new Date(Date.now() + DAY) }],
    });

    const after = expectDefined(await contests.findWithCoverageById(fixture.contestId)).coveredSlots;
    expect(after.map((slot) => slot.seasonSlotId)).toEqual(before);
    expect(before).toHaveLength(2);
    expect(after.map((slot) => slot.sportEventId)).not.toContain(added.id);
  });
});

describe('the reads a whole-Season contest adds (#2971)', () => {
  it('ContestConfigurationRepository.findRosterRulesByContest, findPickSetupByContest and findRosterScoringByContest read the coverage mode of the template the contest was made from, and nothing for a contest with none', async () => {
    const fixture = await seedSeasonContest();
    const bare = await seedSeasonContest();
    const configurations = integrationAdapters().contestConfigurations;
    const configuration = await withFixtureConfiguration(getPrisma(), { id: fixture.contestId, contestType: ContestType.RANDOM_DRAW });
    const template = await getPrisma().contestConfigTemplate.findUniqueOrThrow({ where: { id: configuration.templateId }, select: { coverageMode: true } });

    await expect(configurations.findRosterRulesByContest(fixture.contestId)).resolves.toMatchObject({ coverageMode: template.coverageMode });
    await expect(configurations.findPickSetupByContest(fixture.contestId)).resolves.toMatchObject({ coverageMode: template.coverageMode });
    await expect(configurations.findRosterScoringByContest(fixture.contestId)).resolves.toMatchObject({ coverageMode: template.coverageMode });
    await expect(configurations.findRosterRulesByContest(bare.contestId)).resolves.toBeNull();
    await expect(configurations.findPickSetupByContest(bare.contestId)).resolves.toBeNull();
    await expect(configurations.findRosterScoringByContest(bare.contestId)).resolves.toBeNull();
  });

  it('BracketSeatRepository.findSeasonTeamIds lists the Season\'s teams by id, and none of another Season\'s', async () => {
    const fixture = await seedSeasonContest();
    const other = await seedSeasonContest();

    const ids = await integrationAdapters().bracketSeats.findSeasonTeamIds(fixture.sportLeagueSeasonId);

    expect(ids).toEqual([...ids].sort());
    expect(ids).toEqual(expect.arrayContaining(fixture.seasonTeamIds));
    if (other.sportLeagueSeasonId !== fixture.sportLeagueSeasonId) expect(ids.some((id) => other.seasonTeamIds.includes(id))).toBe(false);
    await expect(integrationAdapters().bracketSeats.findSeasonTeamIds(randomUUID())).resolves.toEqual([]);
  });

  it('ContestConfigTemplateRepository.hasContests is true once a contest\'s configuration names the template, and false for a template none names', async () => {
    const fixture = await seedSeasonContest();
    const templates = integrationAdapters().contestConfigTemplates;
    const { templateId } = await withFixtureConfiguration(getPrisma(), { id: fixture.contestId, contestType: ContestType.RANDOM_DRAW });

    await expect(templates.hasContests(templateId)).resolves.toBe(true);
    await expect(templates.hasContests(randomUUID())).resolves.toBe(false);
  });
});

describe('PUT /api/v1/contest-config-templates/:id coverage mode (#2971)', () => {
  const put = async (templateId: string, payload: Record<string, unknown>) => {
    const admin = await createTestUser({ isRootAdmin: true });
    return getApp().inject({ method: 'PUT', url: `/api/v1/contest-config-templates/${templateId}`, headers: admin.headers, payload });
  };

  it('refuses SEASON coverage on a template whose contest type does not take it with 422 CONTEST_CONFIG_TEMPLATE_SEASON_NOT_ALLOWED, storing nothing', async () => {
    const template = await getPrisma().contestConfigTemplate.findFirstOrThrow({ where: { contestType: 'SQUARES', coverageMode: { not: 'SEASON' } }, orderBy: { id: 'asc' }, select: { id: true, coverageMode: true } });

    const response = await put(template.id, { coverageMode: TemplateCoverageMode.SEASON });

    expect(response.statusCode).toBe(422);
    expect(response.json<ErrorEnvelope>().error.code).toBe('CONTEST_CONFIG_TEMPLATE_SEASON_NOT_ALLOWED');
    await expect(getPrisma().contestConfigTemplate.findUniqueOrThrow({ where: { id: template.id }, select: { coverageMode: true } })).resolves.toEqual({ coverageMode: template.coverageMode });
  });

  it('refuses a coverage mode change on a template a contest was made from with 422 CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE, storing nothing', async () => {
    const fixture = await seedSeasonContest();
    await withFixtureConfiguration(getPrisma(), { id: fixture.contestId, contestType: ContestType.RANDOM_DRAW });
    const templateId = await contestTemplateId(getPrisma(), fixture.contestId);
    const before = await getPrisma().contestConfigTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { coverageMode: true } });
    const other = before.coverageMode === 'SEASON' ? TemplateCoverageMode.ONE_SLOT : TemplateCoverageMode.SEASON;

    const response = await put(templateId, { coverageMode: other });

    expect(response.statusCode).toBe(422);
    expect(response.json<ErrorEnvelope>().error.code).toBe('CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE');
    await expect(getPrisma().contestConfigTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { coverageMode: true } })).resolves.toEqual(before);
  });
});
