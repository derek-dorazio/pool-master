import type { Prisma, PrismaClient } from '@prisma/client';
import type { ContestCreate, ContestRepository } from '@poolmaster/shared/db';
import { entrySlotIdsOf, entrySlotOfCoveredSlot, firstCoveredSlotOfEvent, type Contest, type ContestConfiguration, type ContestConfigurationWrite, type ContestEntryStatus, type ContestTiebreaker, type ContestType, type ContestWithSport } from '@poolmaster/shared/domain';
import { rulesConfigurationCreate } from '../../packages/core-api/src/adapters/contest-rules-rows';
import { scoringConfigurationCreate } from '../../packages/core-api/src/adapters/contest-scoring-rows';
import { inPlayOrder } from '../../packages/core-api/src/adapters/covered-slot-order';
import { COVERED_SLOT_PLAY_ORDER_SELECT } from '../../packages/core-api/src/adapters/season-slot-select';
import { fixtureSeasonId, fixtureTourId, putEventInSlot, RUN_SEASON_YEAR } from './event-edition';
import { seasonCompetitionFor } from './competitions';
import { linkTestSlot } from './test-slots';
import { adaptersOver } from './adapters-over';
import { testRules } from './rules-configuration';
import { TEST_SCORING } from './scoring-fixtures';
import { typeDefinitionOf } from './contest-type-definitions';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * What a fixture contest on these events covers (#2014): their Season and every Season slot of
 * theirs, as a contest made before covered slots covered its events whole. An event with no slot
 * yet is given the one `createRoundRows` would give it, so its rounds are placed in that slot. No
 * events at all puts the contest in a Season of the run's year (`anySeasonId`, `RUN_SEASON_YEAR`), covering nothing.
 */
export async function coverageOfEvents(prisma: Db, sportEventIds: readonly string[]): Promise<{ sportLeagueSeasonId: string; championshipYear: number; seasonSlotIds: string[] }> {
  // A draft on no event yet still sits in a Season, as the commissioner's form leaves one.
  if (sportEventIds.length === 0) {
    const championshipYear = RUN_SEASON_YEAR;
    return { sportLeagueSeasonId: await anySeasonId(prisma, championshipYear), championshipYear, seasonSlotIds: [] };
  }
  const events = await prisma.sportEvent.findMany({
    where: { id: { in: [...sportEventIds] } },
    select: { id: true, sportLeagueSeasonId: true, startDate: true, slots: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
  });
  const seasons = new Set(events.map((event) => event.sportLeagueSeasonId));
  if (events.length !== new Set(sportEventIds).size || seasons.size !== 1) {
    throw new Error(`fixture: a contest covers found events of one Season (${String(events.length)} events, ${String(seasons.size)} Seasons)`);
  }
  const seasonSlotIds: string[] = [];
  for (const event of [...events].sort((left, right) => left.startDate.getTime() - right.startDate.getTime())) {
    if (event.slots.length === 0) {
      seasonSlotIds.push(await linkTestSlot(prisma, event, false));
    } else {
      seasonSlotIds.push(...event.slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId));
    }
  }
  const [sportLeagueSeasonId] = seasons;
  return { sportLeagueSeasonId, championshipYear: await seasonYearOf(prisma, sportLeagueSeasonId), seasonSlotIds };
}

/** A Season's championship year, which a fixture contest copies as creation does (#2021). */
export async function seasonYearOf(prisma: Db, sportLeagueSeasonId: string): Promise<number> {
  return (await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { championshipYear: true } })).championshipYear;
}

/** `prisma.contest.create` data for a fixture contest covering these events whole (`coverageOfEvents`). */
export async function contestOnEvents(prisma: Db, sportEventIds: readonly string[]): Promise<{
  sportLeagueSeasonId: string;
  championshipYear: number;
  seasonSlots: { create: { sportLeagueSeasonCompetitionSlotId: string }[] };
}> {
  const { sportLeagueSeasonId, championshipYear, seasonSlotIds } = await coverageOfEvents(prisma, sportEventIds);
  return { sportLeagueSeasonId, championshipYear, seasonSlots: { create: seasonSlotIds.map((sportLeagueSeasonCompetitionSlotId) => ({ sportLeagueSeasonCompetitionSlotId })) } };
}

/** A fixture contest as tests describe it: on its events, its Season and covered slots worked out. */
export type ContestOnEvents = Omit<ContestCreate, 'sportLeagueSeasonId' | 'seasonSlotIds' | 'championshipYear' | 'configuration'> & {
  sportEventIds: readonly string[];
  /** The status the fixture's row is written in: a row written straight to the database, not a move. */
  status: Contest['status'];
};

/**
 * A fixture contest row covering its events whole, written straight to the database with no plan
 * limit (#947) and no configuration: a fixture whose subject needs one writes its own. Production
 * writes a contest only with its configuration (`ContestRepository.create`). Read back through
 * the repository, as the services read it.
 */
export async function createContestRow(prisma: Db, contests: Pick<ContestRepository, 'findWithSportById'>, contest: ContestOnEvents): Promise<ContestWithSport> {
  const { sportEventIds, squaresGameId, ...rest } = contest;
  const row = await prisma.contest.create({
    data: {
      ...rest,
      ...(await contestOnEvents(prisma, sportEventIds)),
      ...(squaresGameId !== undefined && { squaresGame: { create: { sportEventRoundMatchGameId: squaresGameId } } }),
    },
    select: { id: true },
  });
  const created = await contests.findWithSportById(row.id);
  if (created === null) throw new Error(`seed: contest ${row.id} not read back`);
  return created;
}

/**
 * A template for a fixture contest's configuration (#2014: every contest has one): the league's
 * first of the contest type, else a seeded league's (the first by id). A fixture makes no
 * template, so seeded templates stay the only ones; its rules live on its configuration. Never a
 * whole-Season one (#2971, #3075): a fixture contest covers its events, and its coverage is its
 * template's, so a whole-Season template would deal or pick from the Season's teams instead.
 */
export async function fixtureTemplateId(prisma: Db, template: { sportLeagueId: string; contestType: ContestType }): Promise<string> {
  const order = [{ sortOrder: 'asc' as const }, { id: 'asc' as const }];
  const own = await prisma.contestConfigTemplate.findFirst({
    where: { sportLeagueId: template.sportLeagueId, contestType: template.contestType, coverageMode: { not: 'SEASON' } },
    orderBy: order,
    select: { id: true },
  });
  const found = own ?? await prisma.contestConfigTemplate.findFirst({
    where: { contestType: template.contestType, coverageMode: { not: 'SEASON' }, sportLeague: { displayOrder: { not: null } } },
    orderBy: order,
    select: { id: true },
  });
  if (found === null) throw new Error(`fixture: no seeded ${template.contestType} template`);
  return found.id;
}

/**
 * A Season for a fixture contest with no events (#2014: every contest is in one): the fixture
 * tour's of the year, made on first use, so no fixture touches a seeded league's Seasons or templates.
 */
export async function anySeasonId(prisma: Db, championshipYear: number): Promise<string> {
  return fixtureSeasonId(prisma, await fixtureTourId(prisma), championshipYear);
}

/** `anySeasonId` with its year, as a fixture contest row needs both (#2021: the year is held to the Season). */
export async function anySeason(prisma: Db, championshipYear: number): Promise<{ sportLeagueSeasonId: string; championshipYear: number }> {
  return { sportLeagueSeasonId: await anySeasonId(prisma, championshipYear), championshipYear };
}

/** The fixture template (`fixtureTemplateId`) for a contest's configuration: its Season league's, of its type. */
export async function contestTemplateId(prisma: Db, contestId: string): Promise<string> {
  const contest = await prisma.contest.findUniqueOrThrow({
    where: { id: contestId },
    select: { contestType: true, sportLeagueSeason: { select: { sportLeagueId: true } } },
  });
  return fixtureTemplateId(prisma, { sportLeagueId: contest.sportLeagueSeason.sportLeagueId, contestType: contest.contestType });
}

/**
 * Adds events to a fixture contest's coverage (`coverageOfEvents`): their slots, in the contest's
 * Season. Each entry's rows then sit on the contest's entry slots, as covering a slot leaves them
 * (#2016): a DRAFT row added on a new one, a row no longer on one gone.
 */
export async function coverEvents(prisma: Db, contestId: string, sportEventIds: readonly string[]): Promise<void> {
  const { sportLeagueSeasonId, seasonSlotIds } = await coverageOfEvents(prisma, sportEventIds);
  await prisma.contestSeasonSlot.createMany({
    data: seasonSlotIds.map((sportLeagueSeasonCompetitionSlotId) => ({ contestId, sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId })),
  });
  const rowSlotIds = await entrySlotIdsOfRow(prisma, contestId);
  await prisma.contestEntrySlot.deleteMany({ where: { contestId, contestSeasonSlotId: { notIn: rowSlotIds } } });
  const entries = await prisma.contestEntry.findMany({ where: { contestId }, select: { id: true } });
  await prisma.contestEntrySlot.createMany({
    data: entries.flatMap((entry) => rowSlotIds.map((contestSeasonSlotId) => ({ contestEntryId: entry.id, contestId, contestSeasonSlotId }))),
    skipDuplicates: true,
  });
}

/** A fixture contest's entry slots (#2016): `entrySlotIdsOf` its covered slots, read in play order. */
export async function entrySlotIdsOfRow(prisma: Db, contestId: string): Promise<string[]> {
  const contest = await prisma.contest.findUniqueOrThrow({
    where: { id: contestId },
    select: { contestType: true, seasonSlots: { select: { id: true, seasonSlot: { select: COVERED_SLOT_PLAY_ORDER_SELECT } } } },
  });
  return entrySlotIdsOf({ typeDefinition: typeDefinitionOf(contest.contestType), coveredSlots: inPlayOrder(contest.seasonSlots).map((slot, playOrder) => ({ contestSeasonSlotId: slot.id, playOrder })) });
}

/**
 * A fixture contest's first covered Season slot in play order (`sportLeagueSeasonCompetitionSlotId`),
 * the one a one-event contest's settled places and Re-settle sit on. Read in play order, never
 * the first row the table happens to return, which depends on what earlier files deleted.
 */
export async function firstCoveredSeasonSlotIdRow(prisma: Db, contestId: string): Promise<string> {
  const contest = await prisma.contest.findUniqueOrThrow({
    where: { id: contestId },
    select: { seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: COVERED_SLOT_PLAY_ORDER_SELECT } } } },
  });
  const first = inPlayOrder(contest.seasonSlots).at(0);
  if (first === undefined) throw new Error(`fixture: contest ${contestId} covers no slot`);
  return first.sportLeagueSeasonCompetitionSlotId;
}

/**
 * The entry slot that holds an entry's status for an event of a fixture whose event plays one
 * covered slot (a weekly league's week, a bracket's tournament): the event's first covered slot's
 * entry slot (`entrySlotOfCoveredSlot`, 18.A0). A test of an event playing several weeks names the
 * slot instead.
 */
export function entrySlotOfEventInFixture(contest: Pick<Contest, 'typeDefinition' | 'coveredSlots'>, sportEventId: string): string | null {
  const first = firstCoveredSlotOfEvent(contest, sportEventId);
  return first === null ? null : entrySlotOfCoveredSlot(contest, first);
}

/** The same for a stored fixture contest (`entrySlotOfEventInFixture`). */
export async function entrySlotOfEventRow(prisma: PrismaClient, contestId: string, sportEventId: string): Promise<string> {
  const contest = await adaptersOver(prisma).contests.findWithDrawById(contestId);
  const contestSeasonSlotId = contest === null ? null : entrySlotOfEventInFixture(contest, sportEventId);
  if (contestSeasonSlotId === null) throw new Error(`fixture: contest ${contestId} has no entry slot for event ${sportEventId}`);
  return contestSeasonSlotId;
}

/**
 * The covered slot a contest keeps an event's shown board on (#2016): the event's first covered
 * slot. A one-event contest's settled standings sit there too, its one entry slot (18.A).
 */
export async function standingSlotOfEventRow(prisma: PrismaClient, contestId: string, sportEventId: string): Promise<string> {
  const contest = await adaptersOver(prisma).contests.findWithDrawById(contestId);
  const contestSeasonSlotId = contest === null ? null : firstCoveredSlotOfEvent(contest, sportEventId);
  if (contestSeasonSlotId === null) throw new Error(`fixture: contest ${contestId} covers no slot of event ${sportEventId}`);
  return contestSeasonSlotId;
}

/**
 * The nested create of a fixture entry's rows on its contest's entry slots (#2016), each as `row`
 * gives it: what `contestEntry.create`'s `slots` takes, as the entry repository's create writes them.
 */
export async function entrySlotsCreate(
  prisma: Db,
  contestId: string,
  row: { status?: ContestEntryStatus; submittedAt?: Date | null; tiebreakerValue?: number | null } = {},
): Promise<{ create: Array<{ contestSeasonSlotId: string } & typeof row> }> {
  return { create: (await entrySlotIdsOfRow(prisma, contestId)).map((contestSeasonSlotId) => ({ contestSeasonSlotId, ...row })) };
}

/**
 * A seeded template of the event's own league for a contest made through the API (#2014: every
 * contest is made from a template and covers a slot it lists): its active default of the selection
 * type, else its first, with the event put in a Season slot of the template's first listed
 * definition unless it already holds a listed one.
 */
export async function templateForEvent(prisma: PrismaClient, sportEventId: string, contestType: ContestType): Promise<string> {
  const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true } });
  const template = await prisma.contestConfigTemplate.findFirstOrThrow({
    where: { sportLeagueId: event.sportLeagueId, contestType, active: true },
    orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  await placeEventForTemplate(prisma, sportEventId, template.id);
  return template.id;
}

/** Puts the event in the template's first listed slot unless it already holds a listed one. */
export async function placeEventForTemplate(prisma: PrismaClient, sportEventId: string, templateId: string): Promise<void> {
  const [event, template] = await Promise.all([
    prisma.sportEvent.findUniqueOrThrow({
      where: { id: sportEventId },
      select: { sportLeagueId: true, sportLeagueSeasonId: true, slots: { select: { seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true, label: true } } }, orderBy: { id: 'asc' } } },
    }),
    prisma.contestConfigTemplate.findUniqueOrThrow({
      where: { id: templateId },
      select: { slots: { select: { definition: { select: { id: true, sportLeagueCompetitionId: true, competition: { select: { sportLeaguePhaseId: true } } } } }, orderBy: { id: 'asc' } } },
    }),
  ]);
  const listed = new Set(template.slots.map((slot) => slot.definition.id));
  if (event.slots.some((slot) => listed.has(slot.seasonSlot.sportLeagueCompetitionSlotId))) return;
  const first = template.slots.at(0)?.definition;
  if (first === undefined) throw new Error(`fixture: template ${templateId} lists no slot`);
  const held = event.slots.at(0)?.seasonSlot;
  if (held === undefined) {
    await putEventInSlot(prisma, sportEventId, first.id);
    return;
  }
  // The event's own slot takes the listed definition, keeping the tiers, prices and rounds on it.
  const seasonCompetitionId = await seasonCompetitionFor(prisma, {
    sportLeagueId: event.sportLeagueId,
    sportLeagueSeasonId: event.sportLeagueSeasonId,
    competition: { competitionId: first.sportLeagueCompetitionId, phaseId: first.competition.sportLeaguePhaseId },
  });
  // A label of the event's own keeps it apart from a Season slot the definition already has.
  const label = held.label ?? `event ${sportEventId}`;
  const taken = await prisma.sportLeagueSeasonCompetitionSlot.count({
    where: { sportLeagueSeasonId: event.sportLeagueSeasonId, sportLeagueCompetitionSlotId: first.id, label, id: { not: held.id } },
  });
  // Its bracket seats are its old definition's (#2182), so they go before it takes the new one.
  await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueSeasonCompetitionSlotId: held.id } });
  await prisma.sportLeagueSeasonCompetitionSlot.update({
    where: { id: held.id },
    data: { sportLeagueCompetitionSlotId: first.id, sportLeagueSeasonCompetitionId: seasonCompetitionId, label: taken === 0 ? label : `${label} (event ${sportEventId})`, isTestData: true },
  });
}

/**
 * A fixture contest's configuration, written onto a contest row made with none
 * (`createContestRow`), through the same row builders the contest's create writes it with
 * (`PrismaContestRepository.create`), and read back as the services read it.
 */
export async function writeFixtureConfiguration(
  prisma: PrismaClient,
  configuration: ContestConfigurationWrite,
  tiebreaker: ContestTiebreaker | null = null,
): Promise<ContestConfiguration> {
  await prisma.contestConfiguration.create({
    data: {
      contest: { connect: { id: configuration.contestId } },
      template: { connect: { id: configuration.templateId } },
      rulesConfiguration: { create: rulesConfigurationCreate('CONTEST', configuration.rules) },
      minimumEntries: configuration.minimumEntries ?? null,
      maxEntriesPerSquad: configuration.maxEntriesPerSquad ?? null,
      totalPrizePoolAmount: configuration.totalPrizePoolAmount ?? null,
      scoringConfiguration: { create: scoringConfigurationCreate('CONTEST', configuration.scoring, tiebreaker) },
    },
    select: { id: true },
  });
  const written = await adaptersOver(prisma).contestConfigurations.findForEditByContest(configuration.contestId);
  if (written === null) throw new Error(`seed: configuration of contest ${configuration.contestId} not read back`);
  return written;
}

/**
 * Gives a fixture contest row (`createContestRow`, made with none) the configuration production
 * writes with every contest: its Season league's template of its type, that type's test rules and
 * the test scoring. For a test of a write that reads the contest's preset, as Change event does (#3468).
 */
export async function withFixtureConfiguration(prisma: PrismaClient, contest: Pick<Contest, 'id' | 'contestType'>): Promise<ContestConfiguration> {
  return writeFixtureConfiguration(prisma, {
    contestId: contest.id,
    templateId: await contestTemplateId(prisma, contest.id),
    rules: testRules(contest.contestType),
    scoring: TEST_SCORING,
  });
}
