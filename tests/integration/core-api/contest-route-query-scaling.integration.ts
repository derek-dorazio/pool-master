/**
 * #1248 — a contest's leaderboards, entries and selection reads cost the same SQL statements for
 * 2 rows as for 20, which keeps the audit's fixes to them fixed (#1162, #1197, #1201).
 *
 * Each case seeds one fresh contest and scales one thing the read lists: its entries, its events
 * (a season's majors or weeks), its field, or one week's games. `rules/testing-rules.md` §9B
 * *Query Scaling Tests* says when a route needs one.
 */
import {
  ContestEntryStatus,
  ContestEventGroup,
  ContestStatus,
  PickEmMode,
  ContestType,
  Sport,
  SportEventStatus,
  type ContestRules,
    contestEntryStatusMoveTo,
  storedContestRules,
  SeasonSlotStatus,
} from '@poolmaster/shared/domain';
import {
  ContestConfigTemplateListResponseSchema,
  ContestEntryDetailResponseSchema,
  ContestEntryListResponseSchema,
  ContestExpansionResponseSchema,
  ContestFinishedYearsResponseSchema,
  ContestListResponseSchema,
  ContestEventListResponseSchema,
  ContestOfferingAtSlotResponseSchema,
  CreateContestSetUpResponseSchema, ContestOfferingParticipantListResponseSchema,
  ContestStartListResponseSchema,
  ContestManagementResponseSchema,
  ContestResponseSchema,
  GamePicksResponseSchema,
  LeaguePlanUsageResponseSchema,
  MyContestEntryListResponseSchema,
  SelectionStateResponseSchema,
  CreateContestMenuResponseSchema,
  SquaresBoardResponseSchema,
} from '@poolmaster/shared/dto';
import type { ContestConfigTemplateChoiceListResponse, ContestTypesCatalogResponse, HowToPlayCatalogResponse } from '@poolmaster/shared/dto';
import { randomUUID } from 'crypto';
import type { z } from 'zod';
import { setUpStartsOf } from '../../support/set-up-starts';
import { expectDefined } from '../../support/expect-defined';
import { bracketLeaderboardSchema, chosenGameChoicesSchema, expectEntryStanding, lineupLeaderboardSchema, pickEmLeaderboardSchema, survivorLeaderboardSchema } from '../../support/registered-schema';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { writePicks } from '../../support/prediction-writes';
import { SQUARES_SCORING } from '../../support/scoring-fixtures';
import { REQUEST_QUERY_BUDGET } from '../../../packages/core-api/src/core/request-query-usage';
import {
  asJobUnit,
  asWriteRouteCalls,
  authHeaders,
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationAdapters,
  integrationSettlementWiring,
  requestQueryCount,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { DAY, HOUR, get, okBody, seedEventWithField, seedFootballWeek, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';
import { readsBeyondEntry } from '../one-entry-reads';
import { expectConstantQueries, expectSameStatementCount } from '../query-scaling';
import { homePicks, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';
import { expectCountsWithin, recordStatements, type RecordedStatement, statementCounts, statementParams, statementsNamingScores, statementsOn, StatementVerb } from '../statement-log';
import { finishSlotsAndSettle } from '../finish-slots';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { setEventSlotsStatusByHand } from '../../support/slot-status-by-hand';
import { testDomainEvents } from '../../support/domain-events';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { oneEventSlotId } from '../../support/test-slots';
import { seasonTeamIdOf } from '../../support/season-team';
import { makeSeasonCurrent } from '../../support/current-season';
import { HOME_SIDE } from '../../support/match-sides';
import { rowSideTeam } from '../../support/match-rows';
import { anySeason, contestOnEvents, contestTemplateId, entrySlotIdsOfRow, entrySlotsCreate, standingSlotOfEventRow, entrySlotOfEventInFixture } from '../../support/contest-rows';
import { squaresGameCreate } from '../../support/squares-game-row';
import { newScoringConfigurationId, newTemplateScoringConfigurationId, newTemplateScoringConfigurationIds, PICK_EM_SCORING, templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId, newTemplateRulesConfigurationId, testRules } from '../../support/rules-configuration';
import { createSlottedEvent } from '../../support/slotted-events';
import { scoreOfText } from '../../support/score-text';
import { type SettledPlace, writeSettledSlotStandings, writeSettledStandings } from '../../support/settled-standings';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());
// The template rows hold their sports league, which the cleanup would otherwise empty; a contest
// made from one (#3468) lets go of it first.
afterEach(async () => {
  const scaling = { templateKey: { startsWith: SCALING_TEMPLATE_KEY } };
  await getPrisma().contestConfiguration.deleteMany({ where: { template: scaling } });
  await getPrisma().contestConfigTemplate.deleteMany({ where: scaling });
});

/**
 * An ACTIVE golf roster contest over `events` majors a week apart, each team of the league in it
 * with one entry that submitted every major and picked its whole field of `golfers`, dealt into
 * `tiers` tiers. Every major but the last is played, its entry standings frozen; the last is
 * under way, scored live.
 */
/**
 * With `wholeSeason`, the contest is made from a whole-Season template of the event's own sports
 * league (#3075), so each entry's picks are kept as the picked rows' Season teams.
 */
async function seedRosterContest({ entries, events, golfers = 2, tiers = 2, wholeSeason = false }: { entries: number; events: number; golfers?: number; tiers?: number; wholeSeason?: boolean }) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(entries);
  const majors = [];
  for (let index = 0; index < events; index += 1) {
    const live = index === events - 1;
    const major = await seedEventWithField(golfers, {
      startsInDays: live ? -1 : -7 * (events - index),
      status: live ? SportEventStatus.IN_PROGRESS : SportEventStatus.COMPLETED,
      ownSportLeague: wholeSeason,
    });
    await seedTiers(major.event.id, major.field, tiers);
    majors.push(major);
  }
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, majors.map(({ event }) => event.id))),
      name: `Majors ${seeded.suffix}`,
      status: ContestStatus.ACTIVE,
      contestType: ContestType.TIERED,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
      contestId: contest.id,
      templateId: wholeSeason ? await wholeSeasonTemplateId(expectDefined(majors[0]).event.sportLeagueId) : await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
    },
  });
  const settledAt = new Date();
  const contestEntries = [];
  for (const [index, squad] of seeded.squads.entries()) {
    const entry = await prisma.contestEntry.create({
      data: {
        contestId: contest.id,
        squadId: squad.id,
        entryNumber: 1,
        name: squad.name,
        // A roster entry keeps one row (#2016), submitted the day before the first major.
        slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date(expectDefined(majors[0]).event.startDate.getTime() - DAY) }),
      },
    });
    if (wholeSeason) {
      await prisma.contestEntrySeasonTeamPick.createMany({
        data: await Promise.all(majors.flatMap(({ event, field }) => field.map(async (row, pickIndex) => ({
          entryId: entry.id,
          sportLeagueSeasonTeamId: await seasonTeamIdOf(prisma, { sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: contest.sportLeagueSeasonId, participantId: row.participantId }),
          isAutoPicked: false,
          lineupSlot: pickIndex + 1,
          pickedAt: settledAt,
        })))),
      });
    } else {
      await prisma.contestEntryPick.createMany({
        data: majors.flatMap(({ field }) => field.map((row) => ({
          entryId: entry.id, sportEventParticipantId: row.id, pickedAt: settledAt,
        }))),
      });
    }
    await prisma.contestEntrySlotStanding.createMany({
      data: await Promise.all(majors.slice(0, -1).map(async ({ event }) => ({
        contestId: contest.id, contestEntryId: entry.id, contestSeasonSlotId: await standingSlotOfEventRow(prisma, contest.id, event.id), position: index + 1, displayPosition: String(index + 1),
        scoredPickCount: 2, asOf: settledAt, settledAt, totalScore: index,
      }))),
    });
    contestEntries.push(entry);
  }
  return { ...seeded, contest, majors, entries: contestEntries };
}

/** A tiered template of the sports league covering its whole Season (#3075), as a full-tournament one does. */
async function wholeSeasonTemplateId(sportLeagueId: string): Promise<string> {
  const prisma = getPrisma();
  const template = await prisma.contestConfigTemplate.create({
    data: {
      scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
      rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
      sportLeagueId,
      coverageMode: 'SEASON',
      contestType: ContestType.TIERED,
      // A scaling key, so the test's clean-up deletes it with the other scaling templates.
      templateKey: `${SCALING_TEMPLATE_KEY}-whole-season-${sportLeagueId}`,
      name: 'Whole Season',
      description: 'A query-scaling fixture covering the whole Season.',
      sortOrder: 1,
    },
    select: { id: true },
  });
  return template.id;
}

/** An OPEN tiered contest on one upcoming major in a league of `teams` teams, none entered, every other one with a draft entry (#3437). */
async function seedOpenContestAwaitingTeams(teams: number) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(teams);
  const major = await seedEventWithField(2, { startsInDays: 7, status: SportEventStatus.SCHEDULED });
  await seedTiers(major.event.id, major.field, 2);
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [major.event.id])),
      name: `Open major ${seeded.suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.TIERED,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
    },
  });
  for (const [index, squad] of seeded.squads.entries()) {
    if (index % 2 === 1) continue;
    await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id, {}) },
    });
  }
  return { ...seeded, contest };
}

/**
 * What one read of each list costs, as it did before the list said when to read it again (#4401):
 * that time comes from the rows the read has loaded, so it adds none. My entries was 16 until its rows
 * said whether entries are open beside the team's limit (#4445), which reads the open contests' events.
 */
const CURRENT_CONTESTS_STATEMENTS = 17;
const MY_ENTRIES_STATEMENTS = 17;

/** A league whose commissioner has a team with one draft entry in each of `contests` OPEN contests, each over `events` upcoming majors of its own. */
async function seedMyEntries({ contests, events, contestType = ContestType.TIERED, notEntered = 0 }: { contests: number; events: number; contestType?: ContestType; notEntered?: number }) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(0);
  const viewer = seeded.commissioner;
  const squad = await prisma.squad.create({ data: { leagueId: seeded.league.id, createdBy: viewer.user.id, name: `Team ${seeded.suffix}` } });
  await prisma.squadMembership.create({ data: { squadId: squad.id, leagueId: seeded.league.id, userId: viewer.user.id } });
  const entered: string[] = [];
  for (let index = 0; index < contests + notEntered; index += 1) {
    const majors = [];
    // One Season holds a contest's events (#2014), whichever calendar years their weeks fall in.
    const championshipYear = new Date(Date.now() + 30 * DAY).getUTCFullYear();
    for (let event = 0; event < events; event += 1) majors.push(await seedEventWithField(2, { startsInDays: 30 + 7 * event, championshipYear }));
    const contest = await prisma.contest.create({
      data: {
        leagueId: seeded.league.id,
        ...(await contestOnEvents(prisma, majors.map(({ event }) => event.id))),
        name: `Contest ${seeded.suffix} ${index}`,
        status: ContestStatus.OPEN,
        contestType,
      },
    });
    // The contests past `contests` are open in the league and the viewer's team is in none of them.
    if (index >= contests) continue;
    entered.push(contest.id);
    await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id) },
    });
  }
  return { ...seeded, viewer, entered };
}

/**
 * The time a case seeded by `seedMyLiveEntries` may take. Its seed is most of it: 22 live contests
 * over 44 events of their own, each with tiers, entries, picks and frozen standings. Measured: about
 * 7 s a case locally (the measured requests well under 1 s of it), the whole file 90 to 125 s on a CI shard, where
 * one such run passed Jest's 30 s default (#3399). The seed keeps every contest on events of its
 * own, so a read per event still shows as growth. 90 s is about 12 times the local time, three
 * times what the shard that timed out needed.
 */
const LIVE_ENTRIES_CASE_TIMEOUT_MS = 90_000;

/**
 * A league whose commissioner's team has a submitted entry in each of `contests` ACTIVE golf
 * contests, each over a major of its own that is played, its standings frozen, and one under way,
 * with a rival team's entry beside it: every contest has a leaderboard to rank.
 */
async function seedMyLiveEntries(contests: number) {
  const prisma = getPrisma();
  const seeded = await seedMyEntries({ contests: 0, events: 0 });
  const mySquad = await prisma.squad.findFirstOrThrow({ where: { leagueId: seeded.league.id } });
  const rival = await createTestUser({ displayName: `Scaling Rival ${seeded.suffix}` });
  await prisma.leagueMembership.create({ data: { leagueId: seeded.league.id, userId: rival.user.id, role: 'MEMBER', status: 'ACTIVE' } });
  const rivalSquad = await prisma.squad.create({ data: { leagueId: seeded.league.id, createdBy: rival.user.id, name: `Rivals ${seeded.suffix}` } });
  for (let index = 0; index < contests; index += 1) {
    const played = await seedEventWithField(2, { startsInDays: -8, status: SportEventStatus.COMPLETED });
    const live = await seedEventWithField(2, { startsInDays: -1, status: SportEventStatus.IN_PROGRESS });
    const majors = [played, live];
    for (const major of majors) await seedTiers(major.event.id, major.field, 2);
    const contest = await prisma.contest.create({
      data: {
        leagueId: seeded.league.id,
        ...(await contestOnEvents(prisma, majors.map(({ event }) => event.id))),
        name: `Live ${seeded.suffix} ${index}`,
        status: ContestStatus.ACTIVE,
        contestType: ContestType.TIERED,
      },
    });
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
        contestId: contest.id,
        templateId: await contestTemplateId(prisma, contest.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
      },
    });
    const settledAt = new Date();
    const frozen: SettledPlace[] = [];
    for (const [place, squad] of [mySquad, rivalSquad].entries()) {
      const entry = await prisma.contestEntry.create({
        data: {
          contestId: contest.id,
          squadId: squad.id,
          entryNumber: 1,
          name: squad.name,
          slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date(expectDefined(majors[0]).event.startDate.getTime() - DAY) }),
        },
      });
      await prisma.contestEntryPick.createMany({
        data: majors.flatMap(({ field }) => field.map((row) => ({
          entryId: entry.id, sportEventParticipantId: row.id, pickedAt: settledAt,
        }))),
      });
      frozen.push({ contestEntryId: entry.id, position: place + 1, scoredPickCount: 2, asOf: settledAt, settledAt, totalScore: place });
    }
    // Frozen standings at set places are the leaderboard read's input, not its subject.
    await writeSettledSlotStandings(prisma, contest.id, await standingSlotOfEventRow(prisma, contest.id, played.event.id), frozen);
  }
  return seeded;
}

/** When the two weeks of `seedMyWeeklyEntries` start, from now. */
const FINISHED = [-4 * DAY, -3 * DAY] as const;
const ALL_AHEAD = [4 * DAY, 8 * DAY] as const;
const UNDER_WAY = [-HOUR / 2, 4 * DAY] as const;
/** What the viewer's own entries read for one live weekly contest, before asking for its open week. */
const MY_WEEKLY_ENTRY_STATEMENTS = 15;

const WEEKLY_RULES = {
  PICK_EM: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
  RANKED_PICK_EM: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25 },
  SURVIVOR: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: false },
} as const satisfies Record<string, ContestRules>;

/**
 * A league whose commissioner's team has an entry in each of three live contests picked week by
 * week (a pick'em, a ranked pick'em whose polls are in, a survivor, or the `kinds` named), `sets` times over, all on the
 * same two football weeks, each `startsIn` its time from now. Each entry is submitted for the
 * first week with a pick on its second game.
 */
async function seedMyWeeklyEntries({ sets, startsIn, kinds = Object.values(WEEKLY_RULES) }: { sets: number; startsIn: readonly [number, number]; kinds?: readonly ContestRules[] }) {
  const prisma = getPrisma();
  const seeded = await seedMyEntries({ contests: 0, events: 0 });
  const squad = await prisma.squad.findFirstOrThrow({ where: { leagueId: seeded.league.id } });
  const statusOf = (ahead: number) => (ahead > 0 ? SportEventStatus.SCHEDULED : ahead > -DAY ? SportEventStatus.IN_PROGRESS : SportEventStatus.COMPLETED);
  const first = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + startsIn[0]), status: statusOf(startsIn[0]) });
  const second = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + startsIn[1]), status: statusOf(startsIn[1]), sportLeagueSeasonId: first.event.sportLeagueSeasonId });
  const laterGame = expectDefined(first.games[1]);
  const picked = await prisma.sportEventParticipant.findUniqueOrThrow({ where: { id: expectDefined(rowSideTeam(laterGame, HOME_SIDE)) } });
  for (const week of [first, second]) {
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: week.event.id } });
    const team = await prisma.sportEventParticipant.findUniqueOrThrow({ where: { id: expectDefined(rowSideTeam(expectDefined(week.games[1]), HOME_SIDE)) } });
    await prisma.sportLeagueSeasonCompetitionSlotPollRank.create({ data: { seasonSlotId, participantId: team.participantId, rank: 1 } });
  }
  for (let set = 0; set < sets; set += 1) {
    for (const [kind, rules] of kinds.entries()) {
      const contest = await prisma.contest.create({
        data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [first.event.id, second.event.id])), name: `Weekly ${seeded.suffix} ${set} ${kind}`, status: ContestStatus.ACTIVE, contestType: rules.contestType },
      });
      const templateId = await contestTemplateId(prisma, contest.id);
      await prisma.contestConfiguration.create({
        data: { contestId: contest.id, templateId, scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId), rulesConfigurationId: await newRulesConfigurationId(prisma, rules) },
      });
      const entry = await prisma.contestEntry.create({
        data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Mine ${set} ${kind}`, slots: await entrySlotsCreate(prisma, contest.id) },
      });
      await writePicks(asWriteRouteCalls(integrationAdapters().gamePicks), {
        contestEntryId: entry.id, sportEventId: first.event.id, contestSeasonSlotId: expectDefined((await entrySlotIdsOfRow(prisma, contest.id))[0]),
        saves: [{ sportEventRoundMatchId: laterGame.id, sportEventParticipantId: picked.id, fedSeasonSeatId: null, sideNumber: HOME_SIDE, confidence: null }],
        clearedMatchIds: [], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), at: new Date(Date.now() - DAY),
      });
    }
  }
  return seeded;
}

/**
 * A league whose commissioner runs `contests` contests of `status`, each on an event of its own in
 * a sports league of its own, `startsInDays` from now, with one entry from the commissioner's team.
 * With `brackets`, every other contest is a bracket.
 */
async function seedContestsInSportLeagues(
  contests: number,
  { status, startsInDays, brackets = false }: { status: ContestStatus; startsInDays: number; brackets?: boolean },
) {
  const prisma = getPrisma();
  const seeded = await seedMyEntries({ contests: 0, events: 0 });
  const squad = await prisma.squad.findFirstOrThrow({ where: { leagueId: seeded.league.id } });
  const events = [];
  for (let index = 0; index < contests; index += 1) {
    const { event } = await seedEventWithField(2, { startsInDays, ownSportLeague: true });
    const bracket = brackets && index % 2 === 1;
    const contest = await prisma.contest.create({
      data: {
        leagueId: seeded.league.id,
        ...(await contestOnEvents(prisma, [event.id])),
        name: `Contest ${seeded.suffix} ${index}`,
        status,
        contestType: bracket ? ContestType.BRACKET : ContestType.TIERED,
      },
    });
    await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id) },
    });
    if (bracket) {
      await prisma.contestConfiguration.create({
        data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.BRACKET })},
      });
    }
    events.push({ ...event, championshipYear: contest.championshipYear });
  }
  // The contests' championship year (#2021), and their sports leagues as a page would offer them.
  return { ...seeded, championshipYear: expectDefined(events[0]).championshipYear, sportLeagueIds: events.map((event) => event.sportLeagueId) };
}

/** A league whose commissioner ran a contest that went final in each of `years` years, the last of them last year. */
async function seedFinishedYears(years: number) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(0);
  for (let offset = 1; offset <= years; offset += 1) {
    const year = new Date().getUTCFullYear() - offset;
    await prisma.contest.create({
      data: {
        leagueId: seeded.league.id,
        ...await anySeason(prisma, year),
        name: `Final ${seeded.suffix} ${String(year)}`,
        status: ContestStatus.COMPLETED,
        contestType: ContestType.TIERED,
        endsAt: new Date(`${String(year)}-06-15T16:00:00.000Z`),
      },
    });
  }
  return seeded;
}

/** `templates` active golf contest templates offered for a sports league of their own; the test deletes them. */
async function seedTemplates(templates: number) {
  const prisma = getPrisma();
  const { event } = await seedEventWithField(0, { ownSportLeague: true });
  const { sportLeagueId } = event;
  const scoringConfigurationIds = await newTemplateScoringConfigurationIds(prisma, templates);
  const rulesConfigurationIds = await Promise.all(scoringConfigurationIds.map(() => newTemplateRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 })));
  await prisma.contestConfigTemplate.createMany({
    data: scoringConfigurationIds.map((scoringConfigurationId, index) => ({
      scoringConfigurationId,
      rulesConfigurationId: rulesConfigurationIds[index],
      sportLeagueId,
      coverageMode: 'ONE_SLOT' as const,
      contestType: ContestType.TIERED,
      templateKey: `${SCALING_TEMPLATE_KEY}-${String(index)}`,
      name: `Scaling Template ${String(index)}`,
      description: 'A query-scaling fixture.',
      sortOrder: index,
    })),
  });
  return { sportLeagueId, viewer: await createTestUser() };
}

const SCALING_TEMPLATE_KEY = 'query-scaling';

/** The response, once it is a 200: these answers' schemas stay inside the DTO file, so the body is read by its type. */
function answeredOk(response: Awaited<ReturnType<typeof get>>) {
  expect(response.statusCode).toBe(200);
  return response;
}

/**
 * A commissioner, and a golf sports league of its own whose current Season holds `events` events,
 * each on a test slot of one definition, with `templates` active one-slot templates listing that
 * definition (#2020): every template is offered on every event's slot. The first event starts
 * `startsInDays` days ahead (30 unless given) and each later one a day after the one before, unless
 * `startsInDaysOf` names when the one at that index starts. The templates take `contestTypes` in turn, tiered unless given. The test deletes them.
 */
async function seedOfferings({ templates, events, startsInDays, startsInDaysOf, contestTypes = [ContestType.TIERED] }: { templates: number; events: number; startsInDays?: number; startsInDaysOf?: (index: number) => number | undefined; contestTypes?: readonly (typeof ContestType.TIERED | typeof ContestType.BUDGET_PICK)[] }) {
  const prisma = getPrisma();
  const first = await seedEventWithField(0, { ownSportLeague: true, ...(startsInDays === undefined ? {} : { startsInDays }) });
  const { sportLeagueId, sportLeagueSeasonId } = first.event;
  await makeSeasonCurrent(prisma, sportLeagueId, sportLeagueSeasonId);
  const eventIds = [first.event.id];
  for (let index = 1; index < events; index += 1) {
    const named = startsInDaysOf?.(index);
    const startsAt = named === undefined ? new Date(first.event.startDate.getTime() + index * DAY) : new Date(Date.now() + named * DAY);
    const later = await createSlottedEvent(prisma, { sportLeagueId, sportLeagueSeasonId, name: `${first.event.name} ${String(index)}`, status: SportEventStatus.SCHEDULED, slots: [{ startsAt }] });
    eventIds.push(later.id);
  }
  const eventSlotIds = [];
  for (const eventId of eventIds) eventSlotIds.push(await oneEventSlotId(prisma, eventId));
  const definitionIds = [...new Set((await prisma.sportEventSlot.findMany({ where: { id: { in: eventSlotIds } }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true, sportLeagueSeasonId: true } } } }))
    .map((slot) => slot.seasonSlot.sportLeagueCompetitionSlotId))];
  const scoringConfigurationIds = await newTemplateScoringConfigurationIds(prisma, templates);
  for (const [index, scoringConfigurationId] of scoringConfigurationIds.entries()) {
    const contestType = expectDefined(contestTypes.at(index % contestTypes.length));
    await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId,
        sportLeagueId,
        coverageMode: 'ONE_SLOT' as const,
        contestType,
        templateKey: `${SCALING_TEMPLATE_KEY}-${String(index)}`,
        name: `Scaling Template ${String(index)}`,
        description: 'A query-scaling fixture.',
        sortOrder: index,
        rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, contestType === ContestType.TIERED ? { contestType, picksPerTier: 1, countedScores: 2 } : testRules(contestType)),
        slots: { create: definitionIds.map((sportLeagueCompetitionSlotId) => ({ sportLeagueCompetitionSlotId })) },
      },
    });
  }
  const { commissioner, league } = await seedLeagueWithTeams(0);
  return { sportLeagueId, slotDefinitionIds: definitionIds, eventIds, commissioner, league };
}

/**
 * Two templates of one format on one event's slot (`seedOfferings`), and `contests` of the
 * league's current contests made from the second on that slot: what an offering of the first
 * warns of (#3468). `listed`: the event starts tomorrow with a golfer in its field, so it is one
 * Create contest's event list shows as ready (#3960).
 */
async function seedOtherPresetsRunning(contests: number, { listed = false }: { listed?: boolean } = {}) {
  const prisma = getPrisma();
  const seeded = await seedOfferings({ templates: 2, events: 1, ...(listed ? { startsInDays: 1 } : {}) });
  if (listed) await withGolferOnEach(seeded);
  const [target, other] = await prisma.contestConfigTemplate.findMany({
    where: { sportLeagueId: seeded.sportLeagueId, templateKey: { startsWith: SCALING_TEMPLATE_KEY } },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, scoringConfigurationId: true },
  });
  const eventId = expectDefined(seeded.eventIds[0]);
  for (let index = 0; index < contests; index += 1) {
    const contest = await prisma.contest.create({
      data: { leagueId: seeded.league.id, name: `Other Preset ${String(index)}`, status: ContestStatus.OPEN, contestType: ContestType.TIERED, ...(await contestOnEvents(prisma, [eventId])) },
      select: { id: true, seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
    });
    await prisma.contestConfiguration.create({
      data: {
        contestId: contest.id,
        templateId: expectDefined(other).id,
        scoringConfigurationId: await newScoringConfigurationId(prisma),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
      },
    });
  }
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  return { ...seeded, templateId: expectDefined(target).id, seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId };
}

/**
 * A week of `games` games still to lock, a squares preset on its slot, and a league with the preset's
 * contest on every game but the last: what Create contest's game picker reads (#4655).
 */
async function seedChosenGames(games: number) {
  const prisma = getPrisma();
  const { event, games: matches } = await seedFootballWeek({ games, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED });
  const seeded = await seedLeagueWithTeams(0);
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
  const template = await prisma.contestConfigTemplate.create({
    data: {
      scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, SQUARES_SCORING),
      rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, testRules(ContestType.SQUARES)),
      sportLeagueId: event.sportLeagueId,
      coverageMode: 'ONE_SLOT',
      contestType: ContestType.SQUARES,
      templateKey: `${SCALING_TEMPLATE_KEY}-squares-${event.id}`,
      name: 'Squares',
      description: 'A query-scaling squares preset.',
      sortOrder: 1,
      slots: { create: { sportLeagueCompetitionSlotId: slot.seasonSlot.sportLeagueCompetitionSlotId } },
    },
    select: { id: true },
  });
  for (const match of matches.slice(0, -1)) {
    const contest = await prisma.contest.create({
      data: { leagueId: seeded.league.id, name: `Squares on ${match.id}`, status: ContestStatus.OPEN, contestType: ContestType.SQUARES, squaresGame: await squaresGameCreate(prisma, match.id), ...(await contestOnEvents(prisma, [event.id])) },
      select: { id: true },
    });
    await prisma.contestConfiguration.create({
      data: {
        contestId: contest.id,
        templateId: template.id,
        scoringConfigurationId: await newScoringConfigurationId(prisma, SQUARES_SCORING),
        rulesConfigurationId: await newRulesConfigurationId(prisma, testRules(ContestType.SQUARES)),
      },
    });
  }
  return { ...seeded, sportEventId: event.id, templateId: template.id };
}

/** A golfer in the field of each of the seeded events, so each is one a contest can open on. */
async function withGolferOnEach(seeded: { sportLeagueId: string; eventIds: readonly string[]; league: { id: string } }) {
  const prisma = getPrisma();
  const golfer = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: seeded.sportLeagueId, name: `Listed Golfer ${seeded.league.id}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' } });
  for (const sportEventId of seeded.eventIds) await prisma.sportEventParticipant.create({ data: { sportEventId, participantId: golfer.id } });
}

/**
 * One template on `events` events' slots (`seedOfferings`), each event with a golfer in its field
 * so each is a start that can open, and the league's tiered contest in Set up from the template on
 * the first: what Change event lists the starts of (#3960).
 */
async function seedContestStarts(events: number) {
  const prisma = getPrisma();
  const seeded = await seedOfferings({ templates: 1, events });
  const template = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { sportLeagueId: seeded.sportLeagueId, templateKey: { startsWith: SCALING_TEMPLATE_KEY } }, select: { id: true } });
  await withGolferOnEach(seeded);
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, name: 'Moving Contest', status: ContestStatus.DRAFT, contestType: ContestType.TIERED, ...(await contestOnEvents(prisma, [expectDefined(seeded.eventIds[0])])) },
    select: { id: true },
  });
  await prisma.contestConfiguration.create({
    data: {
      contestId: contest.id,
      templateId: template.id,
      scoringConfigurationId: await newScoringConfigurationId(prisma),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
    },
  });
  return { ...seeded, contest };
}

type PredictionType = typeof ContestType.PICK_EM | typeof ContestType.SURVIVOR;

const RULES_OF: Record<PredictionType, ContestRules> = {
  [ContestType.PICK_EM]: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
  [ContestType.SURVIVOR]: storedContestRules({ contestType: ContestType.SURVIVOR }),
};

/** The settlement service as a job calls it. */
const integrationSettlement = () => calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);

/**
 * An ACTIVE pick'em or survivor contest over `weeks` NFL weeks of `games` games, each team of the
 * league in it with one entry that submitted every week: the home team in every game in a
 * pick'em pool, the first game's home team in a survivor pool. Every week but the last is played,
 * the home teams winning, and settled by the settlement itself, so each holds all that a settled
 * board reads (#4052). The last is under way with its first game played.
 */
async function seedPredictionContest(contestType: PredictionType, { entries, weeks, games = 3 }: { entries: number; weeks: number; games?: number }) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(entries);
  const season: Awaited<ReturnType<typeof seedFootballWeek>>[] = [];
  for (let index = 0; index < weeks; index += 1) {
    const live = index === weeks - 1;
    season.push(await seedFootballWeek({
      games,
      startDate: new Date(Date.now() - (live ? 3 * HOUR : 7 * (weeks - index) * DAY)),
      status: live ? SportEventStatus.IN_PROGRESS : SportEventStatus.COMPLETED,
      played: live ? 1 : games,
      // Every week is in the first week's Season, as a season contest's weeks are, across New Year too.
      sportLeagueSeasonId: season[0]?.event.sportLeagueSeasonId,
    }));
  }
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, season.map(({ event }) => event.id))),
      name: `Season ${seeded.suffix}`,
      status: ContestStatus.ACTIVE,
      contestType,
    },
  });
  await prisma.contestConfiguration.create({ data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, RULES_OF[contestType])} });
  const gamePicks = asWriteRouteCalls(integrationAdapters().gamePicks);
  // Each week's entry slot (#2016): where an entry's status for the week is kept.
  const covering = expectDefined(await integrationAdapters().contests.findWithDrawById(contest.id));
  const contestEntries = [];
  for (const squad of seeded.squads) {
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id) },
    });
    for (const week of season) {
      const picked = contestType === ContestType.SURVIVOR ? week.games.slice(0, 1) : week.games;
      await writePicks(gamePicks, {
        contestEntryId: entry.id,
        sportEventId: week.event.id,
        contestSeasonSlotId: expectDefined(entrySlotOfEventInFixture(covering, week.event.id)),
        saves: picked.map((game) => ({
          sportEventRoundMatchId: game.id,
          sportEventParticipantId: expectDefined(rowSideTeam(game, HOME_SIDE)),
          fedSeasonSeatId: null,
          sideNumber: HOME_SIDE,
          confidence: null,
        })),
        clearedMatchIds: [],
        slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED),
        at: new Date(week.event.startDate.getTime() - HOUR),
      });
    }
    contestEntries.push(entry);
  }
  // A root admin finishes the played weeks' slots: settlement is what fills them, not their roll-up.
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  for (const { event } of season.slice(0, -1)) await setEventSlotsStatusByHand(prisma, event.id, SeasonSlotStatus.COMPLETED, rootAdmin.user.id);
  await asJobUnit(() => integrationSettlement().settleContest(contest.id, { settleAt: new Date() }));
  return { ...seeded, contest, season, entries: contestEntries };
}

/**
 * An ACTIVE bracket contest on a four-team knockout under way, its two semifinals played (the
 * home teams winning) and its final to come, each team of the league in it with one entry that
 * picked the home team of every game, the final's being the first semifinal's winner.
 */
async function seedBracketContest(entries: number) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(entries);
  // The week loads as a knockout: each semifinal advancing into the final, the first's winner to
  // its home side and the second's to its away side, so the played semifinals fill the final.
  const { event, games: semifinals, final: loadedFinal } = await seedFootballWeek({
    games: 2, startDate: new Date(Date.now() - DAY), status: SportEventStatus.IN_PROGRESS, played: 2, rounds: 2, final: true,
  });
  const [first, second] = semifinals.map((game) => expectDefined(game));
  const final = expectDefined(loadedFinal);
  await Promise.all([first, second].map((game, index) => prisma.sportEventParticipant.update({
    where: { id: expectDefined(rowSideTeam(game, HOME_SIDE)) }, data: { seedNumber: index + 1 },
  })));
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [event.id])),
      name: `Bracket ${seeded.suffix}`,
      status: ContestStatus.ACTIVE,
      contestType: ContestType.BRACKET,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } }),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.BRACKET }),
    },
  });
  const gamePicks = asWriteRouteCalls(integrationAdapters().gamePicks);
  const [contestSeasonSlotId] = await entrySlotIdsOfRow(prisma, contest.id);
  for (const squad of seeded.squads) {
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id) },
    });
    await writePicks(gamePicks, {
      contestEntryId: entry.id,
      sportEventId: event.id,
      contestSeasonSlotId: expectDefined(contestSeasonSlotId),
      saves: [first, second, final].map((game) => ({
        sportEventRoundMatchId: game.id,
        sportEventParticipantId: expectDefined(rowSideTeam(game, HOME_SIDE)),
        fedSeasonSeatId: null,
        sideNumber: HOME_SIDE,
        confidence: null,
      })),
      clearedMatchIds: [],
      slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED),
      at: new Date(event.startDate.getTime() - HOUR),
    });
  }
  return { ...seeded, contest };
}

/**
 * An ACTIVE tiered contest of teams on one knockout week under way: `games` round 1 games, every one
 * played and won by its home team, each a win worth a point. The league's teams each pick the field.
 */
async function seedTeamRosterContest({ games, entries = 2 }: { games: number; entries?: number }) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(entries);
  const { event } = await seedFootballWeek({ games, played: games, startDate: new Date(Date.now() - DAY), status: SportEventStatus.IN_PROGRESS });
  const field = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, orderBy: { id: 'asc' } });
  await seedTiers(event.id, field, 2);
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [event.id])),
      name: `Team roster ${seeded.suffix}`,
      status: ContestStatus.ACTIVE,
      contestType: ContestType.TIERED,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } }),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: games, countedScores: 2 * games }),
    },
  });
  for (const squad of seeded.squads) {
    const entry = await prisma.contestEntry.create({
      data: {
        contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name,
        slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date(event.startDate.getTime() - DAY) }),
      },
    });
    await prisma.contestEntryPick.createMany({ data: field.map((row) => ({ entryId: entry.id, sportEventParticipantId: row.id, pickedAt: event.startDate })) });
  }
  return { ...seeded, contest, event };
}

/** An OPEN squares contest on next month's game, each team of the league in it with one entry holding one box. */
async function seedSquaresContest(entries: number) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(entries);
  const { event, games: [game] } = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() + 30 * DAY), status: SportEventStatus.SCHEDULED });
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [event.id])),
      squaresGame: await squaresGameCreate(prisma, expectDefined(game).id),
      name: `Squares ${seeded.suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.SQUARES,
    },
  });
  await prisma.contestConfiguration.create({
    data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 })},
  });
  for (const [index, squad] of seeded.squads.entries()) {
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id) },
    });
    await prisma.contestEntrySquare.create({
      data: { contestId: contest.id, contestEntryId: entry.id, rowIndex: Math.floor(index / 10), columnIndex: index % 10, claimedByUserId: seeded.commissioner.user.id },
    });
  }
  return { ...seeded, contest };
}

describe('contest reads cost the same statements for 2 rows as for 20', () => {
  it("GET a roster contest's leaderboard: the same statements for 2 entries as for 20 (#1162)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/leaderboard',
      seed: (entries) => seedRosterContest({ entries, events: 2 }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/leaderboard`, commissioner),
      rowsShown: (response) => okBody(response, lineupLeaderboardSchema).entries.length,
    });
  });

  it("GET a roster contest's leaderboard narrowed to My entries and a search: the same statements for 2 entries as for 20 (#3173)", async () => {
    // The commissioner holds no team, so My entries answers the whole board, and every team's name holds "team".
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/leaderboard',
      seed: (entries) => seedRosterContest({ entries, events: 2 }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/leaderboard?mine=true&search=team`, commissioner),
      rowsShown: (response) => okBody(response, lineupLeaderboardSchema).entries.length,
    });
  });

  it("GET a roster contest's leaderboard: the same statements for 2 majors as for 20 (#1162)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/leaderboard',
      seed: (events) => seedRosterContest({ entries: 2, events }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/leaderboard`, commissioner),
      rowsShown: (response) => okBody(response, lineupLeaderboardSchema).events.length,
    });
  });

  it("GET a team contest's leaderboard: the same statements for a field of 4 teams as for 40, scored from its games' winners without reading a score (#3985, #4052)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/leaderboard',
      seed: (games) => seedTeamRosterContest({ games }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/leaderboard`, commissioner),
      // Its one round's points are a point a game won: the total grows with the field.
      rowsShown: (response) => scoreOfText(okBody(response, lineupLeaderboardSchema).entries[0]?.totalText) ?? 0,
    });
    const { contest, commissioner } = await seedTeamRosterContest({ games: 2 });
    const { result: response, statements } = await recordStatements(() => get(`/api/v1/contests/${contest.id}/leaderboard`, commissioner));

    expect(okBody(response, lineupLeaderboardSchema).entries.map((entry) => entry.totalText)).toEqual(['2', '2']);
    expect(statementsNamingScores(statements)).toEqual([]);
  });

  it("settles a team contest from its games' winners, reading neither a score nor its field with games (#3985, #4052)", async () => {
    const { contest, event } = await seedTeamRosterContest({ games: 2 });
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.COMPLETED } });

    const { statements } = await recordStatements(() => finishSlotsAndSettle(integrationSettlement(), event.id, { settleAt: new Date() }));

    const frozen = await getPrisma().contestEntryStanding.findMany({ where: { contestId: contest.id } });
    expect(frozen.map((row) => row.totalScore)).toEqual([2, 2]);
    expect(statementsNamingScores(statements)).toEqual([]);
  });

  it("GET a contest's entries: the same statements for 2 entries as for 20 (#1197)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/entries',
      seed: (entries) => seedRosterContest({ entries, events: 2 }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/entries`, commissioner),
      rowsShown: (response) => okBody(response, ContestEntryListResponseSchema).entries.length,
    });
  });

  it("GET a contest's entries counts who has entered from its own rows: one statement on the entries and one count of the league's teams", async () => {
    const { contest, commissioner } = await seedRosterContest({ entries: 2, events: 2 });

    const { result: response, statements } = await recordStatements(() => get(`/api/v1/contests/${contest.id}/entries`, commissioner));

    expect(okBody(response, ContestEntryListResponseSchema)).toMatchObject({ enteredTeamCount: 2, leagueTeamCount: 2 });
    // The entry list joins each row's team, so a count of teams is a statement on squads with no entries.
    const [entryStatement, ...others] = statements.filter(({ sql }) => sql.includes('"contest_entries"'));
    expect(others).toEqual([]);
    // The submitted slots counted with it are this contest's alone, not every contest's grouped.
    expect(entryStatement.sql).toMatch(/COUNT\(\*\)[^)]*"contest_entry_slots"\."contest_id" = \$\d+/);
    expect(statements.filter(({ sql }) => sql.includes('COUNT') && sql.includes('"squads"') && !sql.includes('"contest_entries"'))).toHaveLength(1);
  });

  it("GET a contest's entries reads no picks: no statement on the picks table for a contest whose submitted entries hold picks, and each row is the entry's id, name and team, its current pick and status null for a reader with no team", async () => {
    const { contest, commissioner } = await seedRosterContest({ entries: 2, events: 2 });
    expect(await getPrisma().contestEntryPick.count({ where: { entry: { contestId: contest.id } } })).toBeGreaterThan(0);

    const { result: response, statements } = await recordStatements(() => get(`/api/v1/contests/${contest.id}/entries`, commissioner));

    const { entries } = okBody(response, ContestEntryListResponseSchema);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => Object.keys(entry).sort())).toEqual([['currentPick', 'currentSlotStatus', 'id', 'name', 'squad'], ['currentPick', 'currentSlotStatus', 'id', 'name', 'squad']]);
    expect(entries.map((entry) => [entry.currentPick, entry.currentSlotStatus])).toEqual([[null, null], [null, null]]);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entry_picks')).toEqual([]);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entry_slots')).toEqual([]);
  });

  /** A two-week prediction contest and the headers of its first entry's team. */
  const seededForFirstTeam = async (contestType: PredictionType, entries: number) => {
    const seeded = await seedPredictionContest(contestType, { entries, weeks: 2 });
    const ownerId = expectDefined(seeded.squads[0]).createdBy;
    return { ...seeded, own: { headers: authHeaders(ownerId, `test-${ownerId}@integration.test`) } };
  };
  const getAs = (url: string, { headers }: { headers: Record<string, string> }) => getApp().inject({ method: 'GET', url: `/api/v1/contests/${url}`, headers });
  const listFor = async (contestId: string, viewer: { headers: Record<string, string> }) => okBody(await getAs(`${contestId}/entries`, viewer), ContestEntryListResponseSchema).entries;

  it("GET a contest's entries: a survivor team's own row names its pick on the slot the contest's pages open on, submitted or a draft, and nobody else's row does, locked or not (#4380)", async () => {
    const prisma = getPrisma();
    const { contest, season, entries, own, commissioner } = await seededForFirstTeam(ContestType.SURVIVOR, 2);
    const mine = expectDefined(entries[0]).id;
    const { currentSlotId, coveredSlots } = okBody(await getAs(contest.id, own), ContestResponseSchema).contest;
    const { contestSeasonSlotId } = expectDefined(coveredSlots.find((slot) => slot.seasonSlotId === currentSlotId));
    const pickedRow = expectDefined(rowSideTeam(expectDefined(expectDefined(season.at(-1)).games[0]), HOME_SIDE));
    const { participant } = await prisma.sportEventParticipant.findUniqueOrThrow({ where: { id: pickedRow }, include: { participant: true } });
    const myPick = { contestSeasonSlotId, team: participant.name, teamShortName: participant.shortName };
    const picksSeenBy = async (viewer: typeof own) => new Map((await listFor(contest.id, viewer)).map((entry) => [entry.id, entry.currentPick]));

    expect([...await picksSeenBy(own)]).toEqual([[mine, myPick], [expectDefined(entries[1]).id, null]]);
    expect([...(await picksSeenBy(commissioner)).values()]).toEqual([null, null]);

    await prisma.contestEntrySlot.updateMany({ where: { contestEntryId: mine, contestSeasonSlotId }, data: { status: ContestEntryStatus.DRAFT, submittedAt: null } });
    expect((await picksSeenBy(own)).get(mine)).toEqual(myPick);
    // Its status is its own slot's, so a draft again there, and another team's row has none.
    expect((await listFor(contest.id, own)).map((entry) => entry.currentSlotStatus)).toEqual([ContestEntryStatus.DRAFT, null]);
    // The entry's own read holds the row of the list, for its team; another team's holds no pick.
    const detailPick = async (viewer: typeof own) => okBody(await getAs(`${contest.id}/entries/${mine}`, viewer), ContestEntryDetailResponseSchema).entry.currentPick;
    expect([await detailPick(own), await detailPick(commissioner)]).toEqual([myPick, null]);
  });

  it("GET a contest's entries: a pick'em team's own row names no pick, with several a week, and none is read (#4380)", async () => {
    const { contest, own } = await seededForFirstTeam(ContestType.PICK_EM, 2);

    const { result, statements } = await recordStatements(() => listFor(contest.id, own));

    expect(result.map((entry) => entry.currentPick)).toEqual([null, null]);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entry_round_match_predictions')).toEqual([]);
  });

  it("GET a survivor contest's entries: the same statements for a team's own 2 entries with a pick each as for 20 (#4380)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/entries',
      seed: async (count) => {
        const seeded = await seededForFirstTeam(ContestType.SURVIVOR, count);
        const squadId = expectDefined(seeded.squads[0]).id;
        await Promise.all(seeded.entries.map((entry, index) => getPrisma().contestEntry.update({ where: { id: entry.id }, data: { squadId, entryNumber: index + 1 } })));
        return seeded;
      },
      call: ({ contest, own }) => getAs(`${contest.id}/entries`, own),
      rowsShown: (response) => okBody(response, ContestEntryListResponseSchema).entries.filter((entry) => entry.currentPick !== null).length,
    });
  });

  it('GET one entry: the same statements for its picks in 2 majors as in 20 (#1197)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/entries/{entryId}',
      seed: (events) => seedRosterContest({ entries: 1, events }),
      call: ({ contest, entries, commissioner }) => get(`/api/v1/contests/${contest.id}/entries/${expectDefined(entries[0]).id}`, commissioner),
      rowsShown: (response) => okBody(response, ContestEntryDetailResponseSchema).entry.lineups.flatMap(({ picks }) => picks).length,
    });
  });

  it('GET a contest: the same statements for 2 majors as for 20 (#1197)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}',
      seed: (events) => seedRosterContest({ entries: 2, events }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}`, commissioner),
      rowsShown: (response) => okBody(response, ContestResponseSchema).contest.sportEvents.length,
    });
  });

  it("GET a completed contest: the same statements for a team's own 2 entries' places as for 20, each place its own (#4270)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}',
      seed: async (count) => {
        const prisma = getPrisma();
        const { contest, squads, entries } = await seedRosterContest({ entries: count, events: 1 });
        const owner = expectDefined(squads[0]);
        await Promise.all(entries.map(({ id }, index) => prisma.contestEntry.update({ where: { id }, data: { squadId: owner.id, entryNumber: index + 1 } })));
        await prisma.contest.update({ where: { id: contest.id }, data: { status: ContestStatus.COMPLETED } });
        await writeSettledStandings(prisma, contest.id, entries.map(({ id }, index) => ({ contestEntryId: id, position: index + 1 })));
        return { contest, owner: await prisma.user.findUniqueOrThrow({ where: { id: owner.createdBy } }) };
      },
      call: ({ contest, owner }) => getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}`, headers: authHeaders(owner.id, owner.email) }),
      rowsShown: (response) => okBody(response, ContestResponseSchema).contest.myFinishes.length,
    });
  });

  it.each([
    ['its own page', ''],
    ['its entries', '/entries'],
    ['its leaderboard', '/leaderboard'],
  ])('GET a contest, %s: a contest page reads no provider mapping and no sync provider of its events (#3981)', async (_page, path) => {
    const { contest, commissioner } = await seedRosterContest({ entries: 2, events: 2 });

    const { result, statements } = await recordStatements(() => get(`/api/v1/contests/${contest.id}${path}`, commissioner));

    expect(result.statusCode).toBe(200);
    expect(statements.map(({ sql }) => sql).filter((sql) => sql.includes('"sport_event_slots"'))).not.toEqual([]);
    expect(statements.map(({ sql }) => sql).filter((sql) => /"(?:sport_event_provider_mappings|sport_league_sync_providers|sport_league_provider_mappings)"/.test(sql))).toEqual([]);
  });

  it("GET my entries in a league's current contests: the same statements for 2 contests as for 20 (#1197)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/my-entries',
      seed: (contests) => seedMyEntries({ contests, events: 1 }),
      call: ({ league, viewer }) => get(`/api/v1/leagues/${league.id}/contests/my-entries`, viewer),
      rowsShown: (response) => okBody(response, MyContestEntryListResponseSchema).entries.length,
    });
  });

  it("GET my entries in a league's current contests: reads the entry limits of the open contests my team is in and of no other, the same statements with 18 more open contests in the league, none of them for when to read the list again (#3980, #4401)", async () => {
    const read = async (notEntered: number) => {
      const { league, viewer, entered } = await seedMyEntries({ contests: 2, events: 1, notEntered });
      const { result, statements } = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/my-entries`, viewer));
      const limits = statementsOn(statements, StatementVerb.SELECT, 'contest_configurations');
      const { entries, answeredAt, checkAgainAt } = okBody(result, MyContestEntryListResponseSchema);
      expect(expectDefined(checkAgainAt) > answeredAt).toBe(true);
      return {
        entered,
        rowContests: entries.map((entry) => entry.contestId),
        statements: statements.length,
        counts: statementCounts(statements),
        limitReads: limits.length,
        limitsAsked: limits.flatMap((statement) => statementParams(statement)).filter((param): param is string => typeof param === 'string'),
      };
    };

    const alone = await read(0);
    const among = await read(18);

    expect(among.counts).toEqual(alone.counts);
    expect(alone.statements).toBe(MY_ENTRIES_STATEMENTS);
    expect(among.limitReads).toBe(1);
    expect([...among.limitsAsked].sort()).toEqual([...among.entered].sort());
    expect([...among.rowContests].sort()).toEqual([...among.entered].sort());
  });

  it("GET my entries in a league's current contests: works out whether my team may add an entry to 1 open contest in the same statements as to 20, counting no contest's entries, and the first request stays inside the request's query budget (#4445)", async () => {
    const read = async (contests: number) => {
      const { league, viewer } = await seedMyEntries({ contests, events: 1 });
      const url = `/api/v1/leagues/${league.id}/contests/my-entries`;
      const { result: first, queries } = await requestQueryCount(() => get(url, viewer));
      const { result, statements } = await recordStatements(() => get(url, viewer));
      const counted = statementsOn(statements, StatementVerb.SELECT, 'contest_entries').filter(({ sql }) => /COUNT\(/i.test(sql));
      const refusals = [first, result].map((response) => okBody(response, MyContestEntryListResponseSchema).entries.map((entry) => entry.addEntryRefusal));
      return { cold: queries, counts: statementCounts(statements), entryCounts: counted.length, refusals };
    };

    const [one, many] = [await read(1), await read(20)];

    expect(many.refusals).toEqual([1, 2].map(() => Array.from({ length: 20 }, () => null)));
    expect(many.counts).toEqual(one.counts);
    expect([one.entryCounts, many.entryCounts]).toEqual([0, 0]);
    expect(many.cold).toBe(one.cold);
    expect(many.cold).toBeLessThanOrEqual(REQUEST_QUERY_BUDGET);
  });

  it("GET my entries in a league's current contests: reads no entry limit for a team in no open contest (#3980)", async () => {
    const { league, viewer } = await seedMyEntries({ contests: 0, events: 1, notEntered: 2 });

    const { result, statements } = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/my-entries`, viewer));

    expect(okBody(result, MyContestEntryListResponseSchema).entries).toEqual([]);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_configurations')).toEqual([]);
  });

  it("GET my entries in a league's current contests: the same statements for my entries in 2 live roster contests as in 20, reading no entry's picks or standings, since the list works out no leaderboard (#4166)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/my-entries',
      seed: (contests) => seedMyLiveEntries(contests),
      call: ({ league, viewer }) => recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/my-entries`, viewer)),
      rowsShown: ({ result, statements }) => {
        expect(['contest_entry_picks', 'contest_entry_slot_standings'].flatMap((table) => statementsOn(statements, StatementVerb.SELECT, table))).toEqual([]);
        return okBody(result, MyContestEntryListResponseSchema).entries.length;
      },
    });
  }, LIVE_ENTRIES_CASE_TIMEOUT_MS);

  it("GET my entries in a league's current contests: the same statements for my entries in 6 live weekly contests as in 60, a week of each under way and its picks still changing (#4148)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/my-entries',
      seed: (sets) => seedMyWeeklyEntries({ sets, startsIn: UNDER_WAY }),
      call: ({ league, viewer }) => get(`/api/v1/leagues/${league.id}/contests/my-entries`, viewer),
      rowsShown: (response) => okBody(response, MyContestEntryListResponseSchema).entries.filter(({ openPickSlot }) => openPickSlot?.status === 'SUBMITTED').length / 3,
    });
  }, LIVE_ENTRIES_CASE_TIMEOUT_MS);

  it("GET my entries in a league's current contests: the first request stays inside the request's query budget with a pick'em, a ranked pick'em and a survivor under way, at the same count for 6 contests as for 60 (#4166)", async () => {
    const firstRead = async (sets: number) => {
      const { league, viewer } = await seedMyWeeklyEntries({ sets, startsIn: UNDER_WAY });
      const { result, queries } = await requestQueryCount(() => get(`/api/v1/leagues/${league.id}/contests/my-entries`, viewer));
      expect(okBody(result, MyContestEntryListResponseSchema).entries).toHaveLength(3 * sets);
      return queries;
    };

    const [few, many] = [await firstRead(2), await firstRead(20)];

    expect(few).toBeLessThanOrEqual(REQUEST_QUERY_BUDGET);
    expect(many).toBe(few);
  }, LIVE_ENTRIES_CASE_TIMEOUT_MS);

  it.each([
    ["a pick'em: whether its weeks' matchups are known, whether each has a game to lock, and its rules", WEEKLY_RULES.PICK_EM, 3, 3],
    ["a ranked pick'em: those, its tiebreaker, its weeks' polls and their games", WEEKLY_RULES.RANKED_PICK_EM, 9, 9],
    ["a survivor: its matchups and games to lock, and once a week has locked, its rules, the entry's own picks and the open week's games", WEEKLY_RULES.SURVIVOR, 2, 6],
  ])("GET my entries in a league's current contests: what naming the open week adds, and nothing once every week is finished, for %s (#4148)", async (_kind, rules, ahead, underWay) => {
    const read = async (startsIn: readonly [number, number]) => {
      const { league, viewer } = await seedMyWeeklyEntries({ sets: 1, startsIn, kinds: [rules] });
      const url = `/api/v1/leagues/${league.id}/contests/my-entries`;
      await get(url, viewer); // The viewer's membership is kept from here.
      const { result, statements } = await recordStatements(() => get(url, viewer));
      return { named: okBody(result, MyContestEntryListResponseSchema).entries.map(({ openPickSlot }) => openPickSlot?.status ?? null), statements: statements.length };
    };

    expect([await read(FINISHED), await read(ALL_AHEAD), await read(UNDER_WAY)]).toEqual([
      { named: [null], statements: MY_WEEKLY_ENTRY_STATEMENTS },
      { named: ['SUBMITTED'], statements: MY_WEEKLY_ENTRY_STATEMENTS + ahead },
      { named: ['SUBMITTED'], statements: MY_WEEKLY_ENTRY_STATEMENTS + underWay },
    ]);
  });

  it("GET my entries in a league's current contests: the same statements for an entry with 2 slot rows as with 20 (#1197, #2016)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/my-entries',
      // A pick'em entry keeps a row per covered slot, so its rows grow with the weeks.
      seed: async (events) => ({ ...(await seedMyEntries({ contests: 1, events, contestType: ContestType.PICK_EM })), slotRows: events }),
      call: async ({ league, viewer, slotRows }) => ({ response: await get(`/api/v1/leagues/${league.id}/contests/my-entries`, viewer), slotRows }),
      // The answer says one status for the entry whatever its slot rows (#3980), so the rows the
      // read had to cover are the seed's own count; the answer must still be the one entry.
      rowsShown: ({ response, slotRows }) => {
        expect(okBody(response, MyContestEntryListResponseSchema).entries).toHaveLength(1);
        return slotRows;
      },
    });
  });

  it("GET a major's selection room: the same statements for 2 entries as for 20 (#1201)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/selections/{contestId}',
      seed: (entries) => seedRosterContest({ entries, events: 1 }),
      call: ({ contest, commissioner }) => get(`/api/v1/selections/${contest.id}`, commissioner),
      rowsShown: (response) => okBody(response, SelectionStateResponseSchema).entries.length,
    });
  });

  it("GET a whole-Season tiered contest's selection room: the same statements for 2 entries holding Season-team picks as for 20 (#3075)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/selections/{contestId}',
      seed: (entries) => seedRosterContest({ entries, events: 1, wholeSeason: true }),
      call: ({ contest, commissioner }) => get(`/api/v1/selections/${contest.id}`, commissioner),
      rowsShown: (response) => okBody(response, SelectionStateResponseSchema).entries.length,
    });
  });

  it("GET a whole-Season tiered contest's selection room: the same statements for an entry's 2 Season-team picks as its 20 (#3075)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/selections/{contestId}',
      seed: (golfers) => seedRosterContest({ entries: 1, events: 1, golfers, wholeSeason: true }),
      call: ({ contest, commissioner }) => get(`/api/v1/selections/${contest.id}`, commissioner),
      rowsShown: (response) => okBody(response, SelectionStateResponseSchema).pickHistories.length,
    });
  });

  it("GET a major's selection room: the same statements for a field of 2 as of 20 (#1201)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/selections/{contestId}',
      seed: (golfers) => seedRosterContest({ entries: 1, events: 1, golfers }),
      call: ({ contest, commissioner }) => get(`/api/v1/selections/${contest.id}`, commissioner),
      rowsShown: (response) => okBody(response, SelectionStateResponseSchema).pickHistories.length,
    });
  });

  it("GET a league's finished-contest years: the same statements for 2 years as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/contest-years',
      seed: seedFinishedYears,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/contest-years`, commissioner),
      rowsShown: (response) => okBody(response, ContestFinishedYearsResponseSchema).years.length,
    });
  });

  it("GET Create contest's menu: the same statements for 2 sports leagues used as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/menu',
      seed: (contests) => seedContestsInSportLeagues(contests, { status: ContestStatus.OPEN, startsInDays: 30 }),
      call: ({ league, viewer }) => get(`/api/v1/leagues/${league.id}/contest-management/menu`, viewer),
      rowsShown: (response) => okBody(response, CreateContestMenuResponseSchema).yourLeagues.filter((each) => each.isUsed).length,
    });
  });

  it("GET a league's plan usage reads each open contest's covered slots for their locks alone, and no slot definition, round or game (#3978)", async () => {
    const { league, viewer } = await seedContestsInSportLeagues(2, { status: ContestStatus.OPEN, startsInDays: 2 });

    const { result, statements } = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/plan-usage`, viewer));

    expect(okBody(result, LeaguePlanUsageResponseSchema).openContests).toHaveLength(2);
    expect(statements.filter(({ sql }) => /"sport_league_competition_slots"|"sport_event_rounds"|"sport_event_round_matches"/.test(sql))).toEqual([]);
  });

  it("GET a league's current contests and GET one of them each read an open contest's events with their dates once, and judge whether it takes entries from that read (#3978)", async () => {
    const { league, viewer } = await seedContestsInSportLeagues(2, { status: ContestStatus.OPEN, startsInDays: 2 });
    // The page also reads the events' statuses to find their tier sets: another question, asked without a date.
    const datedEventReads = (statements: readonly RecordedStatement[]) => statementsOn(statements, StatementVerb.SELECT, 'sport_events').filter(({ sql }) => sql.includes('"start_date"'));

    const list = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/`, viewer));
    const { contests } = okBody(list.result, ContestListResponseSchema);
    const page = await recordStatements(() => get(`/api/v1/contests/${expectDefined(contests.at(0)).id}`, viewer));

    expect(contests.map((contest) => contest.entriesOpen)).toEqual([true, true]);
    expect(okBody(page.result, ContestResponseSchema).contest.entriesOpen).toBe(true);
    expect(datedEventReads(list.statements)).toHaveLength(1);
    expect(datedEventReads(page.statements)).toHaveLength(1);
  });

  it("GET a league's current contests: the same statements for an open contest covering 1 slot as for one covering 18, each row's close and start the ones GET that contest answers, and when to read the list again the soonest of them, read by no statement of its own (#3980, #4401)", async () => {
    const read = async (events: number) => {
      const { league, viewer } = await seedMyEntries({ contests: 1, events });
      const list = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/`, viewer));
      const { contests, answeredAt, checkAgainAt } = okBody(list.result, ContestListResponseSchema);
      const row = expectDefined(contests.at(0));
      const whole = okBody(await get(`/api/v1/contests/${row.id}`, viewer), ContestResponseSchema).contest;
      return { row, whole, answeredAt, checkAgainAt, statements: list.statements.map(({ sql }) => sql) };
    };

    const [one, eighteen] = [await read(1), await read(18)];

    expect(eighteen.whole.coveredSlots).toHaveLength(18);
    expect(eighteen.statements).toHaveLength(one.statements.length);
    expect(one.statements).toHaveLength(CURRENT_CONTESTS_STATEMENTS);
    for (const { row, whole, answeredAt, checkAgainAt } of [one, eighteen]) {
      expect(row.locksAt).not.toBeNull();
      expect(checkAgainAt).toBe(row.locksAt);
      expect(expectDefined(checkAgainAt) > answeredAt).toBe(true);
      expect({ locksAt: row.locksAt, startsAt: row.startsAt, entriesOpen: row.entriesOpen, eventName: row.eventName })
        .toEqual({ locksAt: whole.locksAt, startsAt: whole.startsAt, entriesOpen: whole.entriesOpen, eventName: whole.eventName });
    }
  });

  it("GET a league's plan usage: the same statements for 2 open contests in 2 sports leagues as for 20 in 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/plan-usage',
      seed: (contests) => seedContestsInSportLeagues(contests, { status: ContestStatus.OPEN, startsInDays: 1 / 24 }),
      call: ({ league, viewer }) => get(`/api/v1/leagues/${league.id}/contests/plan-usage`, viewer),
      rowsShown: (response) => {
        const usage = okBody(response, LeaguePlanUsageResponseSchema);
        return Math.min(usage.openContests.length, usage.years.flatMap((year) => year.sportLeagueIds).length);
      },
    });
  });

  it("GET a league's plan usage: the same statements for 2 open contests in 2 sports leagues as for 20 in 20, half of them brackets", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/plan-usage',
      seed: (contests) => seedContestsInSportLeagues(contests, { status: ContestStatus.OPEN, startsInDays: 1 / 24, brackets: true }),
      call: ({ league, viewer }) => get(`/api/v1/leagues/${league.id}/contests/plan-usage`, viewer),
      rowsShown: (response) => {
        const usage = okBody(response, LeaguePlanUsageResponseSchema);
        return Math.min(usage.openContests.length, usage.years.flatMap((year) => year.sportLeagueIds).length);
      },
    });
  });

  it("GET a contest's entry cap and expansions: the same statements for 2 entries as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/billing/contests/{contestId}/expansion',
      seed: (entries) => seedRosterContest({ entries, events: 1 }),
      call: ({ league, contest, commissioner }) => get(`/api/v1/leagues/${league.id}/billing/contests/${contest.id}/expansion`, commissioner),
      rowsShown: (response) => okBody(response, ContestExpansionResponseSchema).entryCount,
    });
  });

  it("GET a contest to manage: the same statements for 2 majors' tiers as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/contests/{contestId}',
      seed: (events) => seedRosterContest({ entries: 1, events }),
      call: ({ league, contest, commissioner }) => get(`/api/v1/leagues/${league.id}/contest-management/contests/${contest.id}`, commissioner),
      rowsShown: (response) => okBody(response, ContestManagementResponseSchema).contest.sportEvents.length,
    });
  });

  it('GET an open contest to manage: the same statements for 2 teams yet to enter as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/contests/{contestId}',
      seed: seedOpenContestAwaitingTeams,
      call: ({ league, contest, commissioner }) => get(`/api/v1/leagues/${league.id}/contest-management/contests/${contest.id}`, commissioner),
      rowsShown: (response) => okBody(response, ContestManagementResponseSchema).contest.squadsYetToEnter.length,
    });
  });

  it('GET a contest to manage: the same statements for 2 tiers as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/contests/{contestId}',
      seed: (tiers) => seedRosterContest({ entries: 1, events: 1, golfers: tiers, tiers }),
      call: ({ league, contest, commissioner }) => get(`/api/v1/leagues/${league.id}/contest-management/contests/${contest.id}`, commissioner),
      rowsShown: (response) => expectDefined(okBody(response, ContestManagementResponseSchema).contest.sportEvents[0]).effectiveTiers.length,
    });
  });

  it("GET a sports league's contest templates: the same statements for 2 templates as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contest-config-templates/',
      seed: seedTemplates,
      call: ({ sportLeagueId, viewer }) => get(`/api/v1/contest-config-templates/?sportLeagueId=${sportLeagueId}`, viewer),
      rowsShown: (response) => okBody(response, ContestConfigTemplateListResponseSchema).templates.length,
    });
  });

  it("GET Create contest's template choices for an event's slot definitions: the same statements for 2 templates as for 20 (#2984)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contest-config-templates/choices',
      seed: (templates) => seedOfferings({ templates, events: 1 }),
      call: ({ sportLeagueId, slotDefinitionIds, commissioner }) => get(`/api/v1/contest-config-templates/choices?sportLeagueId=${sportLeagueId}&${slotDefinitionIds.map((id) => `slotDefinitionIds=${id}`).join('&')}`, commissioner),
      rowsShown: (response) => answeredOk(response).json<ContestConfigTemplateChoiceListResponse>().templates.length,
    });
  });

  /**
   * Seeds `templates` setups under a sport league of their own, then saves one, which clears the
   * contest types pages' kept copy (#1181), so each run reads the setups afresh.
   */
  const seedCatalogTemplates = async (templates: number) => {
    const seeded = await seedTemplates(templates);
    const admin = await createTestUser({ isRootAdmin: true });
    const saved = await getPrisma().contestConfigTemplate.findFirstOrThrow({ where: { sportLeagueId: seeded.sportLeagueId }, select: { id: true, description: true } });
    const save = await getApp().inject({ method: 'PUT', url: `/api/v1/contest-config-templates/${saved.id}`, headers: admin.headers, payload: { description: saved.description } });
    expect(save.statusCode).toBe(200);
    return seeded;
  };

  it('GET How to Play\'s contest types: the same statements for 2 setups as for 20 (#3977)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contest-config-templates/how-to-play',
      seed: seedCatalogTemplates,
      call: ({ viewer }) => get('/api/v1/contest-config-templates/how-to-play', viewer),
      // One setup shows each league's format: each seed's league adds its own.
      rowsShown: (response) => answeredOk(response).json<HowToPlayCatalogResponse>().sports
        .flatMap((sport) => sport.leagues.flatMap((league) => league.tiles.map((tile) => tile.featured)))
        .filter((setup) => setup.templateKey.startsWith(SCALING_TEMPLATE_KEY)).length,
    });
  });

  it('GET the Contest types page\'s setups: the same statements for 2 setups as for 20 (#3977)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contest-config-templates/contest-types',
      seed: seedCatalogTemplates,
      call: ({ viewer }) => get('/api/v1/contest-config-templates/contest-types', viewer),
      // Every switched-on league's setups, the seeded ones among them: each seed adds its own league's.
      rowsShown: (response) => answeredOk(response).json<ContestTypesCatalogResponse>().sports
        .flatMap((sport) => sport.leagues.flatMap((league) => league.tiles.flatMap((tile) => [tile.featured, ...tile.variations])))
        .filter((setup) => setup.templateKey.startsWith(SCALING_TEMPLATE_KEY)).length,
    });
  });

  it("GET what a league can set up on one event: the same statements for 2 presets as for 20 (#2020, #4569)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/set-up',
      // Two events a seed: the read is the asked event's alone, whatever else its Season holds. Every
      // other setup is a budget one and the events have a field, so each start's tiers or
      // prices are asked about (#4378). The unpriced budget setups wait, so as many again are seeded.
      seed: async (presets) => {
        const seeded = await seedOfferings({ templates: presets * 2, events: 2, contestTypes: [ContestType.TIERED, ContestType.BUDGET_PICK] });
        await withGolferOnEach(seeded);
        return seeded;
      },
      call: ({ league, commissioner, eventIds }) => get(`/api/v1/leagues/${league.id}/contest-management/set-up?sportEventId=${expectDefined(eventIds[0])}`, commissioner),
      rowsShown: (response) => setUpStartsOf(okBody(response, CreateContestSetUpResponseSchema)).length,
    });
  });

  it('GET who a contest of an offering covers: the same statements for 2 games\' teams as for 20 (#3453)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/offerings/participants',
      seed: async (games) => {
        const { event } = await seedFootballWeek({ games, startDate: new Date(Date.now() + 30 * DAY), status: SportEventStatus.SCHEDULED });
        const slots = await getPrisma().sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
        return { ...(await seedLeagueWithTeams(0)), event, slotQuery: slots.map((slot) => `seasonSlotIds=${slot.sportLeagueSeasonCompetitionSlotId}`).join('&') };
      },
      call: ({ league, commissioner, event, slotQuery }) => get(`/api/v1/leagues/${league.id}/contest-management/offerings/participants?sportEventId=${event.id}&${slotQuery}`, commissioner),
      rowsShown: (response) => okBody(response, ContestOfferingParticipantListResponseSchema).participants.length,
    });
  });

  it("GET Create contest's events of a sport league: the same statements for 2 events as for 20 (#3960)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/sport-leagues/{sportLeagueId}/events',
      // A sport league of each seed's own, so neither run reads the other's cached list; every event starts within the coming-soon window.
      seed: (events) => seedOfferings({ templates: 1, events, startsInDays: 1 }),
      call: ({ league, commissioner, sportLeagueId }) => get(`/api/v1/leagues/${league.id}/contest-management/sport-leagues/${sportLeagueId}/events`, commissioner),
      rowsShown: (response) => okBody(response, ContestEventListResponseSchema).groups.flatMap((group) => group.events).length,
    });
  });

  it("GET Create contest's events of a sport league: the same statements for 2 of the league's contests running on a listed event as for 20 (#3960)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/sport-leagues/{sportLeagueId}/events',
      seed: (contests) => seedOtherPresetsRunning(contests, { listed: true }),
      call: ({ league, commissioner, sportLeagueId }) => get(`/api/v1/leagues/${league.id}/contest-management/sport-leagues/${sportLeagueId}/events`, commissioner),
      rowsShown: (response) => okBody(response, ContestEventListResponseSchema).groups.flatMap((group) => group.events).flatMap((event) => event.contestTypes).flatMap((type) => type.runningContestIds).length,
    });
  });

  it("GET a template's offering on a slot: the same statements for 2 of the league's contests of another preset on it as for 20 (#3468)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/offerings/at-slot',
      seed: (contests) => seedOtherPresetsRunning(contests),
      call: ({ league, commissioner, templateId, seasonSlotId }) => get(`/api/v1/leagues/${league.id}/contest-management/offerings/at-slot?templateId=${templateId}&seasonSlotId=${seasonSlotId}`, commissioner),
      rowsShown: (response) => okBody(response, ContestOfferingAtSlotResponseSchema).sameFormatRunning.length,
    });
  });

  it("GET the games a contest can be played on: the same statements for 2 games with the league's contest on all but one as for 20, the free one the default (#4655)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/offerings/chosen-game-choices',
      seed: seedChosenGames,
      call: ({ league, commissioner, sportEventId, templateId }) => get(`/api/v1/leagues/${league.id}/contest-management/offerings/chosen-game-choices?sportEventId=${sportEventId}&templateId=${templateId}`, commissioner),
      rowsShown: (response) => {
        const { games, usedGames, defaultSportEventRoundMatchGameId, setUpRefusal } = okBody(response, chosenGameChoicesSchema);
        expect([games.map(({ game }) => game.sportEventRoundMatchGameId), setUpRefusal]).toEqual([[defaultSportEventRoundMatchGameId], null]);
        return games.length + usedGames.length;
      },
    });
  });

  it("GET the starts a contest in Set up can move to: the same statements for 2 events' starts as for 20 (#3960)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contest-management/contests/{contestId}/starts',
      seed: seedContestStarts,
      call: ({ league, contest, commissioner }) => get(`/api/v1/leagues/${league.id}/contest-management/contests/${contest.id}/starts`, commissioner),
      rowsShown: (response) => okBody(response, ContestStartListResponseSchema).starts.length,
    });
  });

  it('GET the starts a contest in Set up can move to reads its own preset alone: 20 other presets of the sport league add no statement and are never read', async () => {
    const seeded = await seedContestStarts(2);
    const url = `/api/v1/leagues/${seeded.league.id}/contest-management/contests/${seeded.contest.id}/starts`;
    // A first call fills what the API keeps between requests, so both recorded calls start alike.
    expect((await get(url, seeded.commissioner)).statusCode).toBe(200);
    const alone = await recordStatements(() => get(url, seeded.commissioner));
    const prisma = getPrisma();
    const own = await prisma.contestConfiguration.findUniqueOrThrow({ where: { contestId: seeded.contest.id }, select: { templateId: true } });
    for (let index = 0; index < 20; index += 1) {
      await prisma.contestConfigTemplate.create({
        data: {
          scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
          sportLeagueId: seeded.sportLeagueId,
          coverageMode: 'ONE_SLOT' as const,
          contestType: ContestType.TIERED,
          templateKey: `${SCALING_TEMPLATE_KEY}-other-${String(index)}`,
          name: `Other Preset ${String(index)}`,
          description: 'A query-scaling fixture.',
          sortOrder: 100 + index,
          rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
          slots: { create: seeded.slotDefinitionIds.map((sportLeagueCompetitionSlotId) => ({ sportLeagueCompetitionSlotId })) },
        },
      });
    }

    const beside = await recordStatements(() => get(url, seeded.commissioner));

    expect(okBody(beside.result, ContestStartListResponseSchema)).toEqual(okBody(alone.result, ContestStartListResponseSchema));
    expect(beside.statements).toHaveLength(alone.statements.length);
    // Every read of presets names the contest's own: none asks for the sport league's whole list.
    const presetReads = statementsOn(beside.statements, StatementVerb.SELECT, 'contest_config_templates');
    expect(presetReads.length).toBeGreaterThan(0);
    for (const read of presetReads) expect(statementParams(read)).toContain(own.templateId);
  });

  it("GET the starts a pick'em contest in Set up can move to counts its weeks' games in the database once for every start and every game check, reading no match row", async () => {
    const prisma = getPrisma();
    const weeks: Awaited<ReturnType<typeof seedFootballWeek>>[] = [];
    for (let index = 0; index < 3; index += 1) {
      weeks.push(await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + (7 + 7 * index) * DAY), status: SportEventStatus.SCHEDULED, sportLeagueSeasonId: weeks[0]?.event.sportLeagueSeasonId }));
    }
    const first = expectDefined(weeks[0]).event;
    const definitionIds = [...new Set(await Promise.all(weeks.map(async ({ event }) => {
      const slot = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id: await oneEventSlotId(prisma, event.id) }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
      return slot.seasonSlot.sportLeagueCompetitionSlotId;
    })))];
    const rules = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null } as const;
    const template = await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, PICK_EM_SCORING),
        sportLeagueId: first.sportLeagueId,
        coverageMode: 'ONE_SLOT' as const,
        contestType: ContestType.PICK_EM,
        templateKey: `${SCALING_TEMPLATE_KEY}-weekly-pick-em`,
        name: 'Scaling Weekly Pick\'em',
        description: 'A query-scaling fixture.',
        sortOrder: 0,
        rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, rules),
        slots: { create: definitionIds.map((sportLeagueCompetitionSlotId) => ({ sportLeagueCompetitionSlotId })) },
      },
      select: { id: true },
    });
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const contest = await prisma.contest.create({
      data: { leagueId: league.id, name: 'Moving Pick\'em', status: ContestStatus.DRAFT, contestType: ContestType.PICK_EM, ...(await contestOnEvents(prisma, [first.id])) },
      select: { id: true },
    });
    await prisma.contestConfiguration.create({
      data: { contestId: contest.id, templateId: template.id, scoringConfigurationId: await newScoringConfigurationId(prisma, PICK_EM_SCORING), rulesConfigurationId: await newRulesConfigurationId(prisma, rules) },
    });
    const url = `/api/v1/leagues/${league.id}/contest-management/contests/${contest.id}/starts`;
    expect((await get(url, commissioner)).statusCode).toBe(200);

    const { result, statements } = await recordStatements(() => get(url, commissioner));

    expect(okBody(result, ContestStartListResponseSchema).starts.map((start) => start.sportEventId)).toEqual(weeks.map(({ event }) => event.id));
    // The week-by-week games are counted by the database (#3956): three grouped counts of every start's matches, and no match row is read.
    const matchReads = statementsOn(statements, StatementVerb.SELECT, 'sport_event_round_matches');
    expect(matchReads).toHaveLength(3);
    expect(matchReads.every((statement) => statement.sql.startsWith('SELECT COUNT(*)'))).toBe(true);
  });

  it("GET a pick'em leaderboard: the same statements for 2 entries as for 20 (#1162)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/pick-em-leaderboard',
      seed: (entries) => seedPredictionContest(ContestType.PICK_EM, { entries, weeks: 2 }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/pick-em-leaderboard`, commissioner),
      rowsShown: (response) => okBody(response, pickEmLeaderboardSchema).entries.length,
    });
  });

  // The commissioner holds no team, so My entries answers the whole board.
  it("GET a pick'em leaderboard narrowed to My entries: the same statements for 2 entries as for 20 (#3173)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/pick-em-leaderboard',
      seed: (entries) => seedPredictionContest(ContestType.PICK_EM, { entries, weeks: 2 }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/pick-em-leaderboard?mine=true`, commissioner),
      rowsShown: (response) => okBody(response, pickEmLeaderboardSchema).entries.length,
    });
  });

  it("GET a pick'em leaderboard: the same statements for 2 weeks as for 20 (#1162)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/pick-em-leaderboard',
      seed: (weeks) => seedPredictionContest(ContestType.PICK_EM, { entries: 2, weeks }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/pick-em-leaderboard`, commissioner),
      rowsShown: (response) => okBody(response, pickEmLeaderboardSchema).weeks.length,
    });
  });

  it('GET a survivor leaderboard: the same statements for 2 entries as for 20 (#1162)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/survivor-leaderboard',
      seed: (entries) => seedPredictionContest(ContestType.SURVIVOR, { entries, weeks: 2 }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/survivor-leaderboard`, commissioner),
      rowsShown: (response) => okBody(response, survivorLeaderboardSchema).entries.length,
    });
  });

  // The commissioner holds no team, so My entries answers the whole board.
  it('GET a survivor leaderboard narrowed to My entries: the same statements for 2 entries as for 20 (#3173)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/survivor-leaderboard',
      seed: (entries) => seedPredictionContest(ContestType.SURVIVOR, { entries, weeks: 2 }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/survivor-leaderboard?mine=true`, commissioner),
      rowsShown: (response) => okBody(response, survivorLeaderboardSchema).entries.length,
    });
  });

  it('GET a survivor leaderboard: the same statements for 2 weeks as for 20 (#1162)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/survivor-leaderboard',
      seed: (weeks) => seedPredictionContest(ContestType.SURVIVOR, { entries: 2, weeks }),
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/survivor-leaderboard`, commissioner),
      rowsShown: (response) => okBody(response, survivorLeaderboardSchema).weeks.length,
    });
  });

  it("GET an entry's game picks for a week: the same statements for 2 games as for 20 (#1201)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/selections/{contestId}/entries/{entryId}/slots/{contestSeasonSlotId}/game-picks',
      seed: async (games) => {
        const seeded = await seedPredictionContest(ContestType.PICK_EM, { entries: 1, weeks: 1, games });
        // The one week's entry slot (#2016).
        return { ...seeded, weekSlotId: expectDefined((await entrySlotIdsOfRow(getPrisma(), seeded.contest.id))[0]) };
      },
      call: ({ contest, entries, weekSlotId, commissioner }) => get(
        `/api/v1/selections/${contest.id}/entries/${expectDefined(entries[0]).id}/slots/${weekSlotId}/game-picks`,
        commissioner,
      ),
      rowsShown: (response) => okBody(response, GamePicksResponseSchema).games.length,
    });
  });

  // A survivor week reads the entry's whole season, every covered event's weeks and picks, as a
  // whole-Season survivor does across its group stage and knockout (#2971 slice E).
  it("GET a survivor entry's game picks for its last week: the same statements for a season of 2 events as of 20 (#2971)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/selections/{contestId}/entries/{entryId}/slots/{contestSeasonSlotId}/game-picks',
      seed: async (weeks) => {
        // Two entries still in: with one left the contest would have ended after its first week (#4625).
        const seeded = await seedPredictionContest(ContestType.SURVIVOR, { entries: 2, weeks });
        return { ...seeded, weekSlotId: expectDefined((await entrySlotIdsOfRow(getPrisma(), seeded.contest.id)).at(-1)) };
      },
      call: ({ contest, entries, weekSlotId, commissioner }) => get(
        `/api/v1/selections/${contest.id}/entries/${expectDefined(entries[0]).id}/slots/${weekSlotId}/game-picks`,
        commissioner,
      ),
      rowsShown: (response) => expectDefined(okBody(response, GamePicksResponseSchema).survivor ?? undefined).slotWeeks.length,
    });
  });

  it('GET a bracket leaderboard: the same statements for 2 entries as for 20 (#1162)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/bracket-leaderboard',
      seed: seedBracketContest,
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/bracket-leaderboard`, commissioner),
      rowsShown: (response) => okBody(response, bracketLeaderboardSchema).entries.length,
    });
  });

  it("GET a bracket leaderboard for a team with an entry makes three statements, its membership one of them, and names its best placed entry, as its tag tells (#4270)", async () => {
    const { contest, commissioner } = await seedBracketContest(2);
    const first = await getPrisma().contestEntry.findFirstOrThrow({ where: { contestId: contest.id }, orderBy: { createdAt: 'asc' } });
    const squad = await getPrisma().squad.findUniqueOrThrow({ where: { id: first.squadId } });
    const url = `/api/v1/contests/${contest.id}/bracket-leaderboard`;
    const read = (headers: Record<string, string>) => getApp().inject({ method: 'GET', url, headers });
    const own = authHeaders(squad.createdBy, `test-${squad.createdBy}@integration.test`);
    // The first read keeps the board and the reader's league membership (#1438), as any earlier poll did.
    await read(own);

    const { result, statements } = await recordStatements(() => read(own));
    const mine = okBody(result, bracketLeaderboardSchema);
    const noTeam = await get(url, commissioner);

    expect(mine.myBestEntryId).toBe(mine.entries.find((entry) => entry.squad.id === squad.id && entry.position !== null)?.id ?? null);
    expect(okBody(noTeam, bracketLeaderboardSchema).myBestEntryId).toBeNull();
    expect(result.headers.etag).not.toBe(noTeam.headers.etag);
    expect((await read({ ...own, 'if-none-match': String(result.headers.etag) })).statusCode).toBe(304);
    expect((await read({ ...own, 'if-none-match': String(noTeam.headers.etag) })).statusCode).toBe(200);
    // The contest's row, the board's key, and the viewer's team, which a viewer with none costs too.
    expect(statementsOn(statements, StatementVerb.SELECT, 'squad_memberships')).toHaveLength(1);
    expect(statements).toHaveLength(3);
  });

  // The commissioner holds no team, so My entries answers the whole board.
  it('GET a bracket leaderboard narrowed to My entries: the same statements for 2 entries as for 20 (#3173)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/bracket-leaderboard',
      seed: seedBracketContest,
      call: ({ contest, commissioner }) => get(`/api/v1/contests/${contest.id}/bracket-leaderboard?mine=true`, commissioner),
      rowsShown: (response) => okBody(response, bracketLeaderboardSchema).entries.length,
    });
  });

  it("GET a squares grid: the same statements for 2 entries' boxes as for 20 (#1201)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/selections/{contestId}/squares',
      seed: seedSquaresContest,
      call: ({ contest, commissioner }) => get(`/api/v1/selections/${contest.id}/squares`, commissioner),
      rowsShown: (response) => okBody(response, SquaresBoardResponseSchema).boxes.length,
    });
  });
});

describe('squares actions read what each one checks (#3989)', () => {
  /** A contest of `entries` teams, with its first team's entry and that team's owner. */
  async function seedOwnEntry(entries: number) {
    const seeded = await seedSquaresContest(entries);
    const squad = expectDefined(seeded.squads[0]);
    const owner = await getPrisma().user.findUniqueOrThrow({ where: { id: squad.createdBy } });
    const entry = await getPrisma().contestEntry.findFirstOrThrow({ where: { contestId: seeded.contest.id, squadId: squad.id } });
    return { ...seeded, owner, entry, entries };
  }
  type Seeded = Awaited<ReturnType<typeof seedOwnEntry>>;
  const act = async (method: 'PUT' | 'DELETE' | 'POST', path: string, { contest }: Seeded, user: { id: string; email: string }, payload?: { contestEntryId: string }) => {
    const headers = authHeaders(user.id, user.email);
    const answer = await getApp().inject({ method, url: `/api/v1/selections/${contest.id}/squares/${path}`, headers: payload === undefined ? withoutJsonBodyHeaders(headers) : headers, ...(payload && { payload }) });
    return okBody(answer, SquaresBoardResponseSchema);
  };
  const claim = (seeded: Seeded) => act('PUT', '9/9', seeded, seeded.owner, { contestEntryId: seeded.entry.id });
  const clear = (seeded: Seeded) => act('DELETE', '0/0', seeded, seeded.owner);

  /** What every board answered after an action reads: the contest, its rules, its one Game and its two teams. */
  const BOARD_CEILINGS = [
    ['SELECT contest_configurations', 1],
    ['SELECT contests', 3],
    ['SELECT leagues', 1],
    ['SELECT sport_event_participants', 1],
    ['SELECT sport_event_round_match_games', 1],
    ['SELECT sport_league_participants', 1],
    ['SELECT sport_league_season_competition_slot_bracket_seats', 1],
    // One read checks the claim or clear against the entry's squad; the other finds the viewer's
    // team, whose entry the answered board opens claiming on (#4683).
    ['SELECT squad_memberships', 2],
  ] as const;

  it('claims a box reading the one entry it is for, and the grid only once, after the write', async () => {
    const seeded = await seedOwnEntry(3);

    const { result: board, statements } = await recordStatements(() => claim(seeded));

    expect(board.boxes).toHaveLength(4);
    expectCountsWithin(statementCounts(statements), [
      ...BOARD_CEILINGS,
      ['INSERT contest_entry_squares', 1],
      // The one entry by its id, then the grid's names.
      ['SELECT contest_entries', 2],
      // The claim's count of the entry's boxes under its lock, then the grid.
      ['SELECT contest_entry_squares', 2],
      // The claim's own check under its lock: whether the contest is drawn is on its row.
      ['SELECT contest_squares_draws', 1],
      ['SELECT league_memberships', 1],
      ['SELECT users', 1],
    ]);
  });

  it('clears a box reading that box and its entry, and the grid only once, after the write', async () => {
    const seeded = await seedOwnEntry(3);

    const { result: board, statements } = await recordStatements(() => clear(seeded));

    expect(board.boxes).toHaveLength(2);
    expectCountsWithin(statementCounts(statements), [
      ...BOARD_CEILINGS,
      ['DELETE contest_entry_squares', 1],
      ['SELECT contest_entries', 2],
      ['SELECT contest_entry_squares', 2],
      ['SELECT contest_squares_draws', 1],
      ['SELECT league_memberships', 1],
      ['SELECT users', 1],
    ]);
  });

  it('draws the numbers reading the boxes and the entries once each, and no draw before its own', async () => {
    const seeded = await seedOwnEntry(3);

    const { result: board, statements } = await recordStatements(() => act('POST', 'draw', seeded, seeded.commissioner.user));

    expect(board.digits).not.toBeNull();
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_squares_draws')).toHaveLength(0);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entry_squares')).toHaveLength(1);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entries')).toHaveLength(1);
  });

  it('claiming a box sends the same statements with 2 entries holding boxes and with 20', async () => {
    await expectSameStatementCount({
      route: 'PUT /api/v1/selections/{contestId}/squares/{rowIndex}/{columnIndex}',
      seed: seedOwnEntry,
      call: async (seeded) => {
        await claim(seeded);
        return seeded.entries;
      },
      rowsShown: (entries) => entries,
    });
  });

  it('clearing a box sends the same statements with 2 entries holding boxes and with 20', async () => {
    await expectSameStatementCount({
      route: 'DELETE /api/v1/selections/{contestId}/squares/{rowIndex}/{columnIndex}',
      seed: seedOwnEntry,
      call: async (seeded) => {
        await clear(seeded);
        return seeded.entries;
      },
      rowsShown: (entries) => entries,
    });
  });
});

describe('game pick actions read what each one checks (#3989)', () => {
  /** An open pick'em week of two games, with the owner of its one entry. */
  async function seedWeek() {
    const { week1: { input, games } } = await seedSeasonOfTwoWeeks();
    const owner = await getPrisma().user.findUniqueOrThrow({ where: { id: input.actorUserId } });
    const url = `/api/v1/selections/${input.contestId}/entries/${input.entryId}/slots/${input.contestSeasonSlotId}/game-picks`;
    const headers = authHeaders(owner.id, owner.email);
    const save = async () => okBody(await getApp().inject({ method: 'PUT', url, headers, payload: { picks: homePicks(games), tiebreakerValue: 37 } }), GamePicksResponseSchema);
    const submit = async () => okBody(await getApp().inject({ method: 'POST', url: `${url}/submit`, headers: withoutJsonBodyHeaders(headers) }), GamePicksResponseSchema);
    return { save, submit };
  }

  it("saves a week's picks reading the viewer's own seat on the team, and the entry's picks once more only under its lock", async () => {
    const { save } = await seedWeek();

    const { result: week, statements } = await recordStatements(save);

    expect(week).toMatchObject({ pickedCount: 2, submitRefusal: null });
    expectCountsWithin(statementCounts(statements), [
      // The entry by its address, then its lock; its picks as the screen shows them, then under the lock.
      ['DELETE contest_entry_round_match_predictions', 1],
      ['INSERT contest_entry_round_match_predictions', 1],
      ['INSERT contest_entry_slots', 1],
      ['SELECT contest_configurations', 1],
      ['SELECT contest_entries', 2],
      ['SELECT contest_entry_round_match_predictions', 2],
      ['SELECT contest_entry_slots', 2],
      ['SELECT contests', 2],
      ['SELECT league_memberships', 1],
      ['SELECT leagues', 1],
      ['SELECT sport_event_participants', 1],
      ['SELECT sport_event_round_match_sides', 1],
      ['SELECT sport_event_round_matches', 2],
      ['SELECT sport_event_rounds', 1],
      ['SELECT sport_events', 1],
      ['SELECT sport_league_participants', 1],
      ['SELECT sport_league_season_competition_slot_bracket_seats', 1],
      ['SELECT squad_memberships', 1],
      ['SELECT users', 1],
      ['UPDATE contest_entries', 1],
    ]);
  });

  it("submits a week reading the team's owners once, for the check and the receipt", async () => {
    const { save, submit } = await seedWeek();
    await save();

    const { result: week, statements } = await recordStatements(submit);

    expect(week.status).toBe(ContestEntryStatus.SUBMITTED);
    // Not every statement: the outbox's sender wakes on the receipt and reads it at its own time.
    // The team's name for the receipt and its owners are one statement on the team.
    expect(statementsOn(statements, StatementVerb.SELECT, 'squads')).toHaveLength(1);
    expect(statementsOn(statements, StatementVerb.SELECT, 'squad_memberships')).toHaveLength(0);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contests')).toHaveLength(2);
  });
});

describe('A poll of a kept prediction leaderboard (#1435, #3114)', () => {
  it.each([
    ['bracket', 'bracket-leaderboard', 3, () => seedBracketContest(3)],
    ['survivor', 'survivor-leaderboard', 2, () => seedPredictionContest(ContestType.SURVIVOR, { entries: 3, weeks: 2 })],
    ['pick\'em', 'pick-em-leaderboard', 2, () => seedPredictionContest(ContestType.PICK_EM, { entries: 3, weeks: 2 })],
  ])('answers a %s board from the board the task keeps in a pinned count, reading no entries, picks or games', async (_kind, path, pinned, seed) => {
    const { contest, commissioner } = await seed();
    const url = `/api/v1/contests/${contest.id}/${path}`;
    expect((await get(url, commissioner)).statusCode).toBe(200);

    const { result, statements } = await recordStatements(() => get(url, commissioner));

    expect(result.statusCode).toBe(200);
    for (const table of ['contest_entries', 'contest_entry_round_match_predictions', 'sport_event_round_matches', 'contest_configurations']) {
      expect(statementsOn(statements, StatementVerb.SELECT, table)).toEqual([]);
    }
    // The contest's own row (1: read once for the league check, #2089; the task keeps the league
    // membership, #1438) and the board's key (1, one statement, #3114): the same 2 for every
    // prediction board, as for a lineup board. A bracket board also reads the viewer's team, for
    // their best placed entry, which the kept board does not hold (#4270).
    expect(statements).toHaveLength(pinned);
  });

  it.each([
    ['bracket', 'bracket-leaderboard', () => seedBracketContest(3)],
    ['survivor', 'survivor-leaderboard', () => seedPredictionContest(ContestType.SURVIVOR, { entries: 3, weeks: 2 })],
    ['pick\'em', 'pick-em-leaderboard', () => seedPredictionContest(ContestType.PICK_EM, { entries: 3, weeks: 2 })],
  ])('answers a %s poll that holds the kept board\'s tag with 304 and no body (#1436)', async (_kind, path, seed) => {
    const { contest, commissioner } = await seed();
    const url = `/api/v1/contests/${contest.id}/${path}`;
    const first = await get(url, commissioner);
    const etag = String(first.headers.etag);

    const unchanged = await getApp().inject({ method: 'GET', url, headers: { ...commissioner.headers, 'if-none-match': etag } });

    expect(etag).toMatch(/^"lb-[\w-]+"$/);
    expect([unchanged.statusCode, unchanged.body, unchanged.headers.etag]).toEqual([304, '', etag]);
  });
});

describe("One entry's opened leaderboard row (#4096)", () => {
  /** The opened row a 200 answers. */
  const openedRow = (response: Parameters<typeof okBody>[0]) => {
    expect(response.statusCode).toBe(200);
    return expectEntryStanding(response.json());
  };

  /** The contest's covered slots, first to last. */
  const slotsOf = async (contestId: string) => expectDefined(await integrationAdapters(getAppPrisma()).contests.findWithDrawById(contestId)).coveredSlots.map((slot) => slot.contestSeasonSlotId);

  /** An entry's row opened on one of the contest's slots, with its board kept by the task: the answer, the board's own answer and the statements the open sent. */
  async function openedOnKeptBoard<Schema extends z.ZodType>({ contest, commissioner }: { contest: { id: string }; commissioner: Awaited<ReturnType<typeof createTestUser>> }, path: string, schema: Schema, slotIndex: number) {
    const board = okBody(await get(`/api/v1/contests/${contest.id}/${path}`, commissioner), schema);
    const entries = await getPrisma().contestEntry.findMany({ where: { contestId: contest.id }, orderBy: { id: 'asc' }, select: { id: true } });
    const entryId = expectDefined(entries[0]).id;
    const slotId = expectDefined((await slotsOf(contest.id)).at(slotIndex));
    const { result, statements } = await recordStatements(() => get(`/api/v1/contests/${contest.id}/leaderboard/entries/${entryId}?contestSeasonSlotId=${slotId}`, commissioner));
    return { board, entryId, slotId, detail: openedRow(result), statements };
  }

  const KINDS = [
    ['lineup in a live event', 'leaderboard', lineupLeaderboardSchema, (entries: number) => seedRosterContest({ entries, events: 1 }), -1],
    ['team lineup in a live knockout week', 'leaderboard', lineupLeaderboardSchema, (entries: number) => seedTeamRosterContest({ games: 2, entries }), -1],
    ['bracket under way', 'bracket-leaderboard', bracketLeaderboardSchema, seedBracketContest, -1],
    ["pick'em entry in the week under way", 'pick-em-leaderboard', pickEmLeaderboardSchema, (entries: number) => seedPredictionContest(ContestType.PICK_EM, { entries, weeks: 2 }), -1],
    ["pick'em entry in a settled week", 'pick-em-leaderboard', pickEmLeaderboardSchema, (entries: number) => seedPredictionContest(ContestType.PICK_EM, { entries, weeks: 2 }), 0],
    ['survivor entry in the week under way', 'survivor-leaderboard', survivorLeaderboardSchema, (entries: number) => seedPredictionContest(ContestType.SURVIVOR, { entries, weeks: 2 }), -1],
    ['survivor entry in a settled week', 'survivor-leaderboard', survivorLeaderboardSchema, (entries: number) => seedPredictionContest(ContestType.SURVIVOR, { entries, weeks: 2 }), 0],
  ] as const;

  it.each(KINDS)('a %s: with the current board kept, reads only that entry\'s rows and computes no board, in the same statements for 2 entries as for 20, at the place its board gives it', async (_kind, path, schema, seed, slotIndex) => {
    const two = await openedOnKeptBoard(await seed(2), path, schema, slotIndex);
    const twenty = await openedOnKeptBoard(await seed(20), path, schema, slotIndex);

    expect(statementCounts(twenty.statements)).toEqual(statementCounts(two.statements));
    // Beside its own rows, a lineup's open asks only whether its slot has settled.
    const { reads, beyond } = await readsBeyondEntry(twenty.statements, twenty.entryId);
    expect(reads).toBeGreaterThan(0);
    expect(beyond.filter((statement) => !statementParams(statement).includes(twenty.slotId))).toEqual([]);
    const boardRow = expectDefined(twenty.board.entries.find((entry) => entry.id === twenty.entryId));
    expect([twenty.detail.id, twenty.detail.position, twenty.detail.tied, twenty.detail.displayPosition]).toEqual([twenty.entryId, boardRow.position, boardRow.tied, boardRow.displayPosition]);
  });

  it.each([
    ["pick'em entry in a settled week", (games: number) => seedPredictionContest(ContestType.PICK_EM, { entries: 2, weeks: 2, games })],
    ['team lineup in a live week', (games: number) => seedTeamRosterContest({ games })],
  ] as const)('GET the row of a %s: the same statements for a week of 2 games as for one of 20', async (_kind, seedContest) => {
    await expectConstantQueries({
      route: 'GET /api/v1/contests/{contestId}/leaderboard/entries/{entryId}',
      seed: async (games) => {
        const { contest, commissioner } = await seedContest(games);
        const entry = await getPrisma().contestEntry.findFirstOrThrow({ where: { contestId: contest.id } });
        return { contest, commissioner, entry, slotId: expectDefined((await slotsOf(contest.id))[0]) };
      },
      call: ({ contest, commissioner, entry, slotId }) => get(`/api/v1/contests/${contest.id}/leaderboard/entries/${entry.id}?contestSeasonSlotId=${slotId}`, commissioner),
      rowsShown: (response) => {
        const { picks } = openedRow(response);
        return picks.kind === 'PICK_EM' || picks.kind === 'ROSTER' ? picks.picks.length : 0;
      },
    });
  });

  it("shows a lineup's picks in a live event with their names, scores and tiers, and the entry's total", async () => {
    const { board, entryId, detail } = await openedOnKeptBoard(await seedTeamRosterContest({ games: 2 }), 'leaderboard', lineupLeaderboardSchema, -1);
    const row = expectDefined(board.entries.find((entry) => entry.id === entryId));

    // The contest's one event, so its result there is the contest's and is not said twice: a point for each of the two games' winners.
    expect([row.totalText, detail.totalText, detail.slotResult]).toEqual(['2', '2', null]);
    if (detail.picks.kind !== 'ROSTER') throw new Error('expected a lineup');
    const field = await getPrisma().sportEventParticipant.findMany({ where: { id: { in: detail.picks.picks.map((pick) => pick.sportEventParticipantId) } }, include: { participant: { select: { name: true } } } });
    const nameOf = new Map(field.map((participant) => [participant.id, participant.participant.name]));
    expect(detail.picks.picks.map((pick) => [pick.participantName, pick.isDropped])).toEqual(detail.picks.picks.map((pick) => [nameOf.get(pick.sportEventParticipantId), false]));
    expect(detail.picks.picks.map((pick) => pick.totalText)).toEqual(['1', '1', '0', '0']);
    expect(detail.picks.picks.filter((pick) => pick.tierNumber === 1)).toHaveLength(2);
    // Each team played one game, against the other team of its game, by name.
    for (const pick of detail.picks.picks) {
      const games = pick.knockout?.games ?? [];
      expect(games.map((game) => [game.roundNumber, game.outcome])).toEqual([[1, pick.knockout?.wins === 1 ? 'WON' : 'LOST']]);
      const opponentName = games[0]?.opponent?.name;
      expect([...nameOf.values()]).toContain(opponentName);
      expect(opponentName).not.toBe(pick.participantName);
    }
  });

  it("shows a bracket's picks round by round over the teams really playing, each with how it stands", async () => {
    const { detail } = await openedOnKeptBoard(await seedBracketContest(2), 'bracket-leaderboard', bracketLeaderboardSchema, -1);

    if (detail.picks.kind !== 'BRACKET') throw new Error('expected a bracket');
    expect(detail.slotResult).toBeNull();
    expect(detail.picks.games.map((game) => [game.roundNumber, game.isFinal, game.pick?.outcome, game.pick?.points])).toEqual([[1, false, 'CORRECT', 1], [1, false, 'CORRECT', 1], [2, true, 'PENDING', null]]);
    const final = expectDefined(detail.picks.games[2]);
    expect(final.sides.map((side) => side.predictedTeam?.sportEventParticipantId)).toEqual(final.sides.map((side) => side.team?.sportEventParticipantId));
  });

  it("shows another team's pick'em and survivor picks only from their games' kickoffs, and the entry's own team all of them", async () => {
    const seeded = await seedPredictionContest(ContestType.PICK_EM, { entries: 2, weeks: 1 });
    const { contest, season, entries, squads, commissioner } = seeded;
    const [kickedOff, ...later] = expectDefined(season[0]).games;
    await getPrisma().sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: { in: later.map((game) => game.id) } }, data: { locksAt: new Date(Date.now() + DAY) } });
    const url = `/api/v1/contests/${contest.id}/leaderboard/entries/${expectDefined(entries[0]).id}?contestSeasonSlotId=${expectDefined((await slotsOf(contest.id))[0])}`;
    const ownerId = expectDefined(squads[0]).createdBy;
    const own = await getApp().inject({ method: 'GET', url, headers: authHeaders(ownerId, `test-${ownerId}@integration.test`) });

    const picksOf = (response: Parameters<typeof okBody>[0]) => {
      const { picks } = openedRow(response);
      if (picks.kind !== 'PICK_EM') throw new Error("expected a pick'em week");
      return picks.picks.map((pick) => [pick.game.sportEventRoundMatchId, pick.outcome]);
    };
    expect(picksOf(await get(url, commissioner))).toEqual([[expectDefined(kickedOff).id, 'CORRECT']]);
    expect(picksOf(own)).toHaveLength(3);
  });

  it.each([
    ["pick'em", ContestType.PICK_EM],
    ['survivor', ContestType.SURVIVOR],
  ] as const)('says a %s week was missed once it locked on a draft, to any member, and not for a submitted week or before the lock (#4381)', async (_kind, contestType) => {
    const prisma = getPrisma();
    const { contest, entries, commissioner } = await seedPredictionContest(contestType, { entries: 2, weeks: 2 });
    const [settledWeek, liveWeek] = (await slotsOf(contest.id)).map((slotId) => expectDefined(slotId));
    const [draft, submitted] = entries.map((entry) => entry.id);
    await prisma.contestEntrySlot.updateMany({ where: { contestEntryId: draft, contestSeasonSlotId: liveWeek }, data: { status: ContestEntryStatus.DRAFT, submittedAt: null } });
    const missed = async (entryId: string | undefined, slotId: string | undefined) => (
      openedRow(await get(`/api/v1/contests/${contest.id}/leaderboard/entries/${expectDefined(entryId)}?contestSeasonSlotId=${expectDefined(slotId)}`, commissioner)).slotMissed);

    expect([await missed(draft, settledWeek), await missed(draft, liveWeek), await missed(submitted, liveWeek)]).toEqual([false, true, false]);

    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { contestSlots: { some: { id: liveWeek } } }, data: { locksAt: new Date(Date.now() + DAY) } });
    expect(await missed(draft, liveWeek)).toBe(false);
  });

  it.each<[string, (entries: number) => Promise<{ contest: { id: string } }>, 'REFUSED' | 'NO_PICKS']>([
    ['refuses the rest of a lineup', async (entries) => {
      const roster = await seedRosterContest({ entries, events: 2 });
      // Its first major is played and not settled: the fixture saves that settle's totals without its pick results.
      await getPrisma().contestEntrySlotStanding.deleteMany({ where: { contestId: roster.contest.id } });
      return roster;
    }, 'REFUSED'],
    ['refuses the rest of a bracket', seedBracketContest, 'REFUSED'],
    ["answers the rest of a pick'em entry with no picks", (entries) => seedPredictionContest(ContestType.PICK_EM, { entries, weeks: 2 }), 'NO_PICKS'],
  ])('answers with picks each slot the entry lists results for, and %s (#4153)', async (_state, seed, unlisted) => {
    const { contest } = await seed(2);
    const prisma = getPrisma();
    const slotIds = await slotsOf(contest.id);
    // The last slot, and its games, are still to lock.
    const last = expectDefined((await prisma.sportEventSlot.findMany({ where: { seasonSlot: { contestSlots: { some: { id: expectDefined(slotIds.at(-1)) } } } }, select: { sportEventId: true } }))[0]);
    const lock = { locksAt: new Date(Date.now() + DAY) };
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: last }, data: lock });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { ...last, locksAt: { not: null } }, data: lock });
    const [entry, other] = await prisma.contestEntry.findMany({ where: { contestId: contest.id }, orderBy: { id: 'asc' }, include: { squad: { select: { createdBy: true } } } });
    const readAs = async (userId: string) => {
      const viewer = { headers: authHeaders(userId, `test-${userId}@integration.test`) };
      const { entry: detail } = okBody(await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}/entries/${expectDefined(entry).id}`, ...viewer }), ContestEntryDetailResponseSchema);
      const answers = [];
      for (const slotId of slotIds) {
        const response = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}/leaderboard/entries/${expectDefined(entry).id}?contestSeasonSlotId=${slotId}`, ...viewer });
        if (response.statusCode !== 200) {
          expect(response.json()).toMatchObject({ error: { code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' } });
          answers.push('REFUSED');
        } else {
          const { picks } = openedRow(response);
          answers.push((picks.kind === 'BRACKET' ? picks.games : picks.kind === 'SURVIVOR' ? [picks.pick] : picks.picks).length > 0 ? 'PICKS' : 'NO_PICKS');
        }
      }
      return { listed: slotIds.map((slotId) => detail.resultSlotIds.includes(slotId)), answers };
    };

    const seen = await readAs(expectDefined(other).squad.createdBy);
    const own = await readAs(expectDefined(entry).squad.createdBy);

    expect(seen.listed.at(-1)).toBe(false);
    expect(seen.answers).toEqual(seen.listed.map((listed) => (listed ? 'PICKS' : unlisted)));
    // A lineup's and a bracket's own team waits as everyone does; a week's own team may read every week.
    expect(own.answers).toEqual(own.listed.map((listed) => (listed ? 'PICKS' : unlisted)));
    expect(own.listed.at(-1)).toBe(unlisted === 'NO_PICKS');
  });

  it('refuses a squares contest, a slot the contest does not cover, and an entry of another contest, each with its own code', async () => {
    const squares = await seedSquaresContest(2);
    const pool = await seedPredictionContest(ContestType.PICK_EM, { entries: 2, weeks: 1 });
    const other = await seedPredictionContest(ContestType.PICK_EM, { entries: 2, weeks: 1 });
    const entryOf = async (contestId: string) => (await getPrisma().contestEntry.findFirstOrThrow({ where: { contestId } })).id;
    const refused = async (contestId: string, entryId: string, slotId: string | undefined, viewer: typeof pool.commissioner) => {
      const response = await get(`/api/v1/contests/${contestId}/leaderboard/entries/${entryId}?contestSeasonSlotId=${expectDefined(slotId)}`, viewer);
      return [response.statusCode, response.json<{ error: { code: string } }>().error.code];
    };
    const [poolSlot] = await slotsOf(pool.contest.id);

    expect(await refused(squares.contest.id, await entryOf(squares.contest.id), (await slotsOf(squares.contest.id))[0], squares.commissioner)).toEqual([422, 'CONTEST_FORMAT_MISMATCH']);
    expect(await refused(pool.contest.id, await entryOf(pool.contest.id), (await slotsOf(other.contest.id))[0], pool.commissioner)).toEqual([404, 'CONTEST_SLOT_NOT_IN_CONTEST']);
    expect(await refused(pool.contest.id, await entryOf(other.contest.id), poolSlot, pool.commissioner)).toEqual([404, 'CONTEST_ENTRY_NOT_FOUND']);
  });
});

describe('What a league can set up is one event\'s, and its favorites read lists the sports (#3953, #3960)', () => {
  it('refuses a set up read with no event, or one that is not an id, with a 400, and one of an event that does not exist with a 404', async () => {
    const { league, commissioner } = await seedOfferings({ templates: 1, events: 1 });

    expect((await get(`/api/v1/leagues/${league.id}/contest-management/set-up`, commissioner)).statusCode).toBe(400);
    expect((await get(`/api/v1/leagues/${league.id}/contest-management/set-up?sportEventId=golf`, commissioner)).statusCode).toBe(400);
    const missing = await get(`/api/v1/leagues/${league.id}/contest-management/set-up?sportEventId=00000000-0000-4000-8000-000000000000`, commissioner);
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: 'SPORT_EVENT_NOT_FOUND' } });
  });

  it('answers only the asked event\'s starts, naming the event, and leaves out the rest of its Season\'s', async () => {
    const seeded = await seedOfferings({ templates: 1, events: 2 });
    await withGolferOnEach(seeded);
    const { league, commissioner, eventIds: [first, second] } = seeded;
    const read = async (sportEventId: string) => okBody(await get(`/api/v1/leagues/${league.id}/contest-management/set-up?sportEventId=${sportEventId}`, commissioner), CreateContestSetUpResponseSchema);

    const onFirst = await read(expectDefined(first));
    const onSecond = await read(expectDefined(second));

    expect([onFirst.event.sportEventId, onSecond.event.sportEventId]).toEqual([first, second]);
    const slotOf = async (sportEventId: string | undefined) => (await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId } })).sportLeagueSeasonCompetitionSlotId;
    expect(setUpStartsOf(onFirst).map((start) => start.startingSlotId)).toEqual([await slotOf(first)]);
    expect(setUpStartsOf(onSecond).map((start) => start.startingSlotId)).toEqual([await slotOf(second)]);
  });

  it('answers a commissioner\'s read of an event not released yet: its name, start and year, not started, and every contest type waiting for its release with no preset', async () => {
    const prisma = getPrisma();
    const { league, commissioner, eventIds: [draftId] } = await seedOfferings({ templates: 1, events: 1 });
    const draft = await prisma.sportEvent.update({ where: { id: expectDefined(draftId) }, data: { status: SportEventStatus.DRAFT } });

    const answer = okBody(await get(`/api/v1/leagues/${league.id}/contest-management/set-up?sportEventId=${draft.id}`, commissioner), CreateContestSetUpResponseSchema);

    expect(answer.event).toMatchObject({ sportEventId: draft.id, name: draft.name, sport: Sport.GOLF, startDate: draft.startDate.toISOString(), hasStarted: false });
    expect(answer.contestTypes.map((type) => [type.contestType, type.setUpRefusal, type.presets])).toEqual([[ContestType.TIERED, 'EVENT_NOT_RELEASED', []]]);
  });

  it('marks Create contest\'s menu with the sports leagues the league\'s contests use, puts them in "Your leagues" before its favorites, and counts as many as it marks', async () => {
    const prisma = getPrisma();
    const { league, viewer, sportLeagueIds: [used] } = await seedContestsInSportLeagues(1, { status: ContestStatus.OPEN, startsInDays: 30 });
    const favorite = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Favorite Tour ${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
    await prisma.leagueFavoriteSportLeague.create({ data: { leagueId: league.id, sportLeagueId: favorite.id } });

    const menu = okBody(await get(`/api/v1/leagues/${league.id}/contest-management/menu`, viewer), CreateContestMenuResponseSchema);

    expect(menu.yourLeagues.map((each) => [each.sportLeagueId, each.isUsed])).toEqual([[used, true], [favorite.id, false]]);
    expect(menu.openingSportLeagueId).toBe(used);
    const marked = menu.sports.flatMap((sport) => sport.leagues).filter((each) => each.isUsed).map((each) => each.sportLeagueId);
    expect(marked).toEqual([used]);
    expect(menu.years.flatMap((year) => year.sportLeagueIds)).toEqual(marked);
  });
});

/**
 * An event's games are read once for every offering checked on it (#3953), as their shape: the
 * bracket check, the knockout check, the week-by-week game count and whether a start's teams are known all read the
 * same matches, and none of them reads a score.
 */
describe("A league's offerings read their events' games once, without results (#3953)", () => {
  it('answers an open bracket, a knockout-scored and an open pick\'em offering on one event with one read of its match rows, three database counts of its games and no read of game results or period scores', async () => {
    const prisma = getPrisma();
    // Two semifinals advancing into a final, a month ahead: every setup on it opens.
    const { event, final } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 30 * DAY), status: SportEventStatus.SCHEDULED, rounds: 2, final: true });
    await makeSeasonCurrent(prisma, event.sportLeagueId, event.sportLeagueSeasonId);
    const definitionIds = (await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } }))
      .map((slot) => slot.seasonSlot.sportLeagueCompetitionSlotId);
    const setups = [
      { contestType: ContestType.BRACKET, coverageMode: 'ALL_LISTED' as const, rules: { contestType: ContestType.BRACKET }, scoring: { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } } },
      { contestType: ContestType.TIERED, coverageMode: 'ALL_LISTED' as const, rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }, scoring: { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } } },
      { contestType: ContestType.PICK_EM, coverageMode: 'ONE_SLOT' as const, rules: RULES_OF[ContestType.PICK_EM], scoring: PICK_EM_SCORING },
    ] as const;
    for (const [index, setup] of setups.entries()) {
      await prisma.contestConfigTemplate.create({
        data: {
          scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, setup.scoring),
          rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, setup.rules),
          sportLeagueId: event.sportLeagueId,
          coverageMode: setup.coverageMode,
          contestType: setup.contestType,
          templateKey: `${SCALING_TEMPLATE_KEY}-games-once-${String(index)}`,
          name: `Games Once ${String(index)}`,
          description: 'A games-read fixture.',
          sortOrder: index,
          slots: { create: definitionIds.map((sportLeagueCompetitionSlotId) => ({ sportLeagueCompetitionSlotId })) },
        },
      });
    }
    const { commissioner, league } = await seedLeagueWithTeams(0);

    const { result, statements } = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contest-management/set-up?sportEventId=${event.id}`, commissioner));

    const offered = setUpStartsOf(okBody(result, CreateContestSetUpResponseSchema));
    // Each check is asked: the bracket and the pick'em are open, and the knockout-scored setup is offered.
    expect([...new Set(offered.map((start) => start.contestType))].sort()).toEqual([ContestType.BRACKET, ContestType.PICK_EM, ContestType.TIERED]);
    const counts = new Map(statementCounts(statements));
    // The bracket counts the teams its games seat (#3453), and the names behind the count are theirs.
    const bracket = expectDefined(offered.find((start) => start.contestType === ContestType.BRACKET));
    const named = okBody(await get(`/api/v1/leagues/${league.id}/contest-management/offerings/participants?sportEventId=${event.id}&${bracket.seasonSlotIds.map((id) => `seasonSlotIds=${id}`).join('&')}`, commissioner), ContestOfferingParticipantListResponseSchema);
    const seated = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id, matchSides: { some: {} } }, select: { id: true, participantId: true } });
    expect(named.participants.map((participant) => participant.participantId).sort()).toEqual(seated.map((row) => row.participantId).sort());
    // Its one slot also holds the final, whose teams are still to come, so no count yet; the names say who is seated so far.
    expect([bracket.participantCount, named.participants.length]).toEqual([null, 4]);
    const finalId = expectDefined(final).id;
    await Promise.all(seated.slice(0, 2).map((row, index) => prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: finalId, sideNumber: index + 1 }, data: { sportEventParticipantId: row.id } })));
    const decided = setUpStartsOf(okBody(await get(`/api/v1/leagues/${league.id}/contest-management/set-up?sportEventId=${event.id}`, commissioner), CreateContestSetUpResponseSchema));
    // The final's two are counted once, with the semifinals' four.
    expect(decided.find((start) => start.templateId === bracket.templateId)?.participantCount).toBe(4);
    // One read of the match rows, for the bracket and knockout checks and whether the starts' teams are known; the pick'em's games are counted by the database (#3956), three grouped counts.
    const matchReads = statementsOn(statements, StatementVerb.SELECT, 'sport_event_round_matches');
    expect({
      rows: matchReads.filter((statement) => !statement.sql.startsWith('SELECT COUNT(*)')).length,
      counts: matchReads.filter((statement) => statement.sql.startsWith('SELECT COUNT(*)')).length,
      games: counts.get('SELECT sport_event_round_match_games'),
      sideResults: counts.get('SELECT sport_event_round_match_game_side_results'),
      periodScores: counts.get('SELECT sport_event_round_match_game_side_result_period_scores'),
    }).toEqual({ rows: 1, counts: 3, games: undefined, sideResults: undefined, periodScores: undefined });
  });
});

/**
 * Create contest's event list (#3960): a sport league's events a contest can be set up on now, and
 * those starting within the coming-soon window, each with its contest types, worked out once for
 * every league (cached by sport league) and marked with what the asking league already runs.
 */
describe("Create contest's event list (#3960)", () => {
  const eventsUrl = (leagueId: string, sportLeagueId: string) => `/api/v1/leagues/${leagueId}/contest-management/sport-leagues/${sportLeagueId}/events`;
  const listOf = async (leagueId: string, sportLeagueId: string, viewer: Parameters<typeof get>[1]) => {
    const response = await get(eventsUrl(leagueId, sportLeagueId), viewer);
    expect(response.headers['cache-control']).toBe('private, no-cache');
    return okBody(response, ContestEventListResponseSchema).groups;
  };

  it('lists an event a contest can open on as ready and one that cannot yet but starts within 4 weeks as coming soon, leaves out one starting later, and reads no game, side or result row', async () => {
    // Tomorrow's event gets a golfer, so it can open; the one in 3 days has no field yet; the one in 40 days is past the window.
    const seeded = await seedOfferings({ templates: 1, events: 3, startsInDays: 1, startsInDaysOf: (index) => (index === 1 ? 3 : 40) });
    const [ready, soon, later] = seeded.eventIds;
    const prisma = getPrisma();
    const golfer = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: seeded.sportLeagueId, name: `Ready Golfer ${seeded.league.id}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' } });
    await prisma.sportEventParticipant.create({ data: { sportEventId: expectDefined(ready), participantId: golfer.id } });

    const { result, statements } = await recordStatements(() => get(eventsUrl(seeded.league.id, seeded.sportLeagueId), seeded.commissioner));

    const { groups } = okBody(result, ContestEventListResponseSchema);
    expect(groups.map((group) => [group.group, group.events.map((event) => event.sportEventId)])).toEqual([[ContestEventGroup.READY, [ready]], [ContestEventGroup.COMING_SOON, [soon]]]);
    expect(groups.flatMap((group) => group.events).map((event) => event.sportEventId)).not.toContain(later);
    expect(groups.flatMap((group) => group.events).every((event) => event.contestTypes.length === 1 && event.contestTypes[0]?.contestType === ContestType.TIERED)).toBe(true);
    const counts = new Map(statementCounts(statements));
    expect({
      matches: counts.get('SELECT sport_event_round_matches'),
      games: counts.get('SELECT sport_event_round_match_games'),
      sideResults: counts.get('SELECT sport_event_round_match_game_side_results'),
      periodScores: counts.get('SELECT sport_event_round_match_game_side_result_period_scores'),
    }).toEqual({ matches: undefined, games: undefined, sideResults: undefined, periodScores: undefined });
  });

  it('works the list out once for two leagues reading the same sport league, and marks each league\'s own running contest only on its own list', async () => {
    const prisma = getPrisma();
    const seeded = await seedOtherPresetsRunning(1, { listed: true });
    const running = await prisma.contest.findFirstOrThrow({ where: { leagueId: seeded.league.id }, select: { id: true } });
    const other = await seedLeagueWithTeams(0);

    const first = await listOf(seeded.league.id, seeded.sportLeagueId, seeded.commissioner);
    const { result, statements } = await recordStatements(() => get(eventsUrl(other.league.id, seeded.sportLeagueId), other.commissioner));
    const second = okBody(result, ContestEventListResponseSchema).groups;

    // The second league's read reuses the first's list: it reads no setup and no event, only its own contests.
    const counts = new Map(statementCounts(statements));
    expect({ templates: counts.get('SELECT contest_config_templates'), events: counts.get('SELECT sport_events') }).toEqual({ templates: undefined, events: undefined });
    const marks = (groups: typeof first) => groups.flatMap((group) => group.events).flatMap((event) => event.contestTypes).map((type) => type.runningContestIds);
    expect(marks(first)).toEqual([[running.id]]);
    expect(marks(second)).toEqual([[]]);
    expect(second.map((group) => group.events.map((event) => event.sportEventId))).toEqual(first.map((group) => group.events.map((event) => event.sportEventId)));
  });

  it('shows a bracket setup on the tile of an event whose bracket is not set yet, and the event\'s Set up offers it as not yet, saying why', async () => {
    const prisma = getPrisma();
    // Two games in one round that advance to no final: not a bracket a contest can pick yet.
    const { event } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 2 * DAY), status: SportEventStatus.SCHEDULED });
    await makeSeasonCurrent(prisma, event.sportLeagueId, event.sportLeagueSeasonId);
    const definitionIds = (await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } }))
      .map((slot) => slot.seasonSlot.sportLeagueCompetitionSlotId);
    await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } }),
        rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, { contestType: ContestType.BRACKET }),
        sportLeagueId: event.sportLeagueId,
        coverageMode: 'ALL_LISTED',
        contestType: ContestType.BRACKET,
        templateKey: `${SCALING_TEMPLATE_KEY}-bracket-not-set`,
        name: 'Bracket Not Set',
        description: 'An event-list fixture.',
        sortOrder: 0,
        slots: { create: definitionIds.map((sportLeagueCompetitionSlotId) => ({ sportLeagueCompetitionSlotId })) },
      },
    });
    const { commissioner, league } = await seedLeagueWithTeams(0);

    const listed = (await listOf(league.id, event.sportLeagueId, commissioner)).flatMap((group) => group.events).find((listedEvent) => listedEvent.sportEventId === event.id);
    const { contestTypes } = okBody(await get(`/api/v1/leagues/${league.id}/contest-management/set-up?sportEventId=${event.id}`, commissioner), CreateContestSetUpResponseSchema);

    expect(expectDefined(listed).contestTypes.map((type) => type.contestType)).toContain(ContestType.BRACKET);
    const bracket = expectDefined(contestTypes.find((type) => type.contestType === ContestType.BRACKET));
    expect([bracket.setUpRefusal, bracket.presets]).toEqual(['BRACKET_NOT_SET', []]);
  });
});

/**
 * A cold board is the one read that waits on its computation (#3114): the first read on a task, or
 * the first after a structural change. Its statements are pinned above; here its time is, on the
 * largest shapes a board has, with a bound well under the request's budget: each took about 1
 * second on a developer container (12-23), and the bound leaves room for a slow CI runner.
 */
describe('a cold board of the largest shapes is computed well within a request (#3114)', () => {
  /** The milliseconds of one read of `url` by `viewer` on a task that keeps no board yet, and its answer. */
  async function timedColdRead(url: string, viewer: Parameters<typeof get>[1]) {
    const started = performance.now();
    const response = await get(url, viewer);
    const ms = performance.now() - started;
    return { response, ms };
  }

  it('computes a cold roster board on a full golf field of 144 with 100 entries, each holding every golfer, in under 5 seconds', async () => {
    const { contest, commissioner } = await seedRosterContest({ entries: 100, events: 1, golfers: 144, tiers: 6 });

    const { response, ms } = await timedColdRead(`/api/v1/contests/${contest.id}/leaderboard`, commissioner);

    expect(okBody(response, lineupLeaderboardSchema).entries).toHaveLength(100);
    expect(ms).toBeLessThan(5_000);
  }, 180_000);

  it('computes a cold pick\'em board over an 18-week season of 16 games a week with 20 entries picking every game, in under 5 seconds', async () => {
    const { contest, commissioner } = await seedPredictionContest(ContestType.PICK_EM, { entries: 20, weeks: 18, games: 16 });

    const { response, ms } = await timedColdRead(`/api/v1/contests/${contest.id}/pick-em-leaderboard`, commissioner);

    const board = okBody(response, pickEmLeaderboardSchema);
    expect([board.weeks.length, board.entries.length]).toEqual([18, 20]);
    expect(ms).toBeLessThan(5_000);
  }, 180_000);
});
