/**
 * #1242 — the list routes the 2026-10-28 audit fixed cost the same SQL statements for 2 rows as
 * for 20, which keeps those fixes fixed (#1205, #1207, #1210, #1211, #1213, #1214, #1216).
 *
 * Each case seeds one fresh league (or event) holding `rows` child rows and reads it through the
 * real route. `rules/testing-rules.md` §9B *Query Scaling Tests* says when a route needs one.
 */
import { zEventBracketTeamListResponse, zEventFieldTeamListResponse } from '@poolmaster/contract/sdk/schemas';
import { randomUUID } from 'crypto';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { ContestStatus, RecordType, ContestType, Sport, SportEventStatus, SeasonSlotStatus } from '@poolmaster/shared/domain';
import { integrationAdapters, cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, ensureSeasonCupDefinition, withoutJsonBodyHeaders } from '../helpers';
import {
  ChampionshipProfilesResponseSchema,
  ChampionshipResponseSchema,
  ContestListResponseSchema,
  ContestFinishedYearsResponseSchema,
  ContestResultListResponseSchema,
  FinishedContestListResponseSchema,
  SquadLatestContestsResponseSchema,
  CupListResponseSchema,
  CupSquadPointsResponseSchema,
  HistorySummaryResponseSchema,
  LeagueListResponseSchema,
  LeagueMembersResponseSchema,
  PerpetualTrophyListResponseSchema,
  RecordListResponseSchema,
  SportEventParticipantListResponseSchema,
  SquadAllTimeHistoryResponseSchema,
  SquadListResponseSchema,
  SquadNameListResponseSchema,
  SquadYearHistoryResponseSchema,
  type ReleaseEventResponse,
  SportLeagueSeasonListResponseSchema,
} from '@poolmaster/shared/dto';
import { expectConstantQueries, expectFixedQueries, expectSameStatementCount, expectSameStatementCountBesidePerRowWrite, SMALL_SEED } from '../query-scaling';
import { leagueHomeContestsSchema } from '../../support/registered-schema';
import { recordStatements, type RecordedStatement, statementShape, statementsOn, StatementVerb } from '../statement-log';
import { competitionFor } from '../../support/competitions';
import { crownAndCloseYears } from '../closed-league-years';
import { get, okBody, seedEventWithField, seedFootballWeek, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';
import { tierSetSlotRoute } from '../../support/event-tier-sets';
import { contestOnEvents, createContestRow } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { fixtureSeasonId, freshEventEdition, keyedSlotDefinitionId, seasonSlotOfDefinition } from '../../support/event-edition';
import { SYNCED_SLOT_KEY_PREFIX, uniqueTestSlotLabel } from '../../support/test-slots';
import { expectDefined } from '../../support/expect-defined';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { templateRulesConfigurationId } from '../../support/rules-configuration';
import { createSlottedEvent } from '../../support/slotted-events';
import { crownSeasonCompetition } from '../../support/season-champions';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { createEventOnSlots } from '../../support/slotted-events';
import { type SettledPlace, writeSettledStandings, writeSquadFinishes } from '../../support/settled-standings';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** `contests` open roster contests in one league, each on an upcoming event of its own, so a read per event scales too. */
async function seedLeagueWithContests(contests: number, status: ContestStatus = ContestStatus.OPEN) {
  const seeded = await seedLeagueWithTeams(1);
  const contestRows = integrationAdapters().contests;
  for (let index = 0; index < contests; index += 1) {
    const { event } = await seedEventWithField(2);
    await createContestRow(getPrisma(), contestRows, {
      leagueId: seeded.league.id,
      sportEventIds: [event.id],
      name: `Contest ${seeded.suffix} ${index}`,
      status,
      contestType: ContestType.TIERED,
    });
  }
  return seeded;
}

const HOUR = 60 * 60 * 1000;

/**
 * A league with `contests` live one-week pick'em contests, each on its own NFL week of three games
 * with one played, so the list reads every week's games for its progress (#1782).
 */
async function seedLeagueWithLivePickEms(contests: number) {
  const seeded = await seedLeagueWithTeams(1);
  const contestRows = integrationAdapters().contests;
  for (let index = 0; index < contests; index += 1) {
    const { event } = await seedFootballWeek({ games: 3, startDate: new Date(Date.now() - HOUR), status: SportEventStatus.IN_PROGRESS, played: 1 });
    await createContestRow(getPrisma(), contestRows, {
      leagueId: seeded.league.id,
      sportEventIds: [event.id],
      name: `Pick'em ${seeded.suffix} ${index}`,
      status: ContestStatus.ACTIVE,
      contestType: ContestType.PICK_EM,
    });
  }
  return seeded;
}

/**
 * `contests` live contests of two slots each, the first slot COMPLETED and the second under way,
 * as slot status leaves them, while both events still read IN_PROGRESS: progress counts slots (#2515).
 */
async function seedLeagueWithLiveTwoSlotContests(contests: number) {
  const seeded = await seedLeagueWithTeams(1);
  const contestRows = integrationAdapters().contests;
  const prisma = getPrisma();
  const rootAdminId = (await createTestUser({ isRootAdmin: true })).user.id;
  for (let index = 0; index < contests; index += 1) {
    // Its event still reads IN_PROGRESS: progress counts the slot's own status, not the event's.
    const { event: done } = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() - 2 * HOUR), status: SportEventStatus.IN_PROGRESS, played: 1 });
    const { event: playing } = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() - HOUR), status: SportEventStatus.IN_PROGRESS });
    const doneSlot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: done.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await setSlotStatusByHand(prisma, [doneSlot.sportLeagueSeasonCompetitionSlotId], SeasonSlotStatus.COMPLETED, rootAdminId);
    await createContestRow(prisma, contestRows, {
      leagueId: seeded.league.id,
      sportEventIds: [done.id, playing.id],
      name: `Two slots ${seeded.suffix} ${index}`,
      status: ContestStatus.ACTIVE,
      contestType: ContestType.TIERED,
    });
  }
  return seeded;
}

/** The year the trophy room's seeds end in: last year, so every seeded year is over. */
const LAST_SEEDED_YEAR = new Date().getUTCFullYear() - 1;

/**
 * A league's trophy room: `teams` teams (two by default), and `years` years each with
 * `contestsPerYear` final contests, the teams placing in order in each, and each year's cups. The
 * contests share the fixture tour and the year's one cup, or with `cupPerContest` each has a
 * sports league and a cup of its own. With `recurring` the year's Nth contest is on the same
 * slot definition every year, one that awards a trophy, from a template, so each earns a perpetual trophy. Finishes are written as settlement
 * leaves them. With `squares` each contest is a squares contest, which settlement leaves with no
 * finishes, only its entries. With `closed` every year's cups are crowned and the year is closed,
 * so its pages read the saved rows.
 */
async function seedTrophyRoom({ years, contestsPerYear, cupPerContest = false, recurring = false, squares = false, closed = false, teams = 2 }: {
  years: number;
  contestsPerYear: number;
  cupPerContest?: boolean;
  recurring?: boolean;
  squares?: boolean;
  closed?: boolean;
  teams?: number;
}) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(teams);
  // A recurring contest is run each year on the same slot definition (#2010), which keeps its trophy.
  const slotByIndex = new Map<number, { sportLeagueId: string; definitionId: string }>();
  for (let offset = 0; offset < years; offset += 1) {
    const year = LAST_SEEDED_YEAR - offset;
    const endsAt = new Date(`${String(year)}-06-15T12:00:00.000Z`);
    for (let index = 0; index < contestsPerYear; index += 1) {
      const recurringSlot = recurring ? slotByIndex.get(index) : undefined;
      // A cup per contest puts each new contest on a sport league of its own.
      const ownTour = cupPerContest && recurringSlot === undefined
        ? await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: (await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } })).id, name: `Scaling Tour ${seeded.suffix} ${String(year)} ${String(index)}` } })
        : undefined;
      const edition = await freshEventEdition(prisma, { championshipYear: year, sportLeagueId: recurringSlot?.sportLeagueId ?? ownTour?.id });
      const name = `Scaling Final ${seeded.suffix} ${String(year)} ${String(index)}`;
      const startsAt = new Date(`${String(year)}-06-11T12:00:00.000Z`);
      let event: { id: string };
      if (recurring) {
        const slot = recurringSlot ?? { sportLeagueId: edition.sportLeagueId, definitionId: await keyedSlotDefinitionId(prisma, edition.sportLeagueId, `${SYNCED_SLOT_KEY_PREFIX}SCALING_${seeded.suffix}_${String(index)}`.toUpperCase()) };
        // A trophy is kept for a slot that awards one (#2024), as a tournament's does.
        if (recurringSlot === undefined) await prisma.sportLeagueCompetitionSlot.update({ where: { id: slot.definitionId }, data: { awardsTrophy: true } });
        slotByIndex.set(index, slot);
        const seasonSlotId = await seasonSlotOfDefinition(prisma, edition, slot.definitionId, { isTestData: true, label: uniqueTestSlotLabel(), dates: { startsAt, endsAt: null } });
        event = await createEventOnSlots(prisma, { ...edition, name, seasonSlotIds: [seasonSlotId] });
      } else {
        event = await createSlottedEvent(prisma, { ...edition, name, slots: [{ startsAt }] });
      }
      const contest = await prisma.contest.create({
        data: {
          leagueId: seeded.league.id,
          ...(await contestOnEvents(prisma, [event.id])),
          name: `Final ${String(year)} ${String(index)}`,
          status: ContestStatus.COMPLETED,
          contestType: squares ? ContestType.SQUARES : ContestType.TIERED,
          endsAt,
          settledAt: endsAt,
        },
      });
      if (recurring || !squares) {
        // A trophy is a template's run (#2024): a recurring contest is made from a one-slot
        // template, so each slot keeps a trophy of its own. The same setup counts in its Season's
        // cup (#2036), which a cup shows only once it counts a contest.
        const { id: templateId } = await prisma.contestConfigTemplate.findFirstOrThrow({
          where: { contestType: ContestType.TIERED, coverageMode: 'ONE_SLOT', countsInCups: true },
          orderBy: { id: 'asc' },
          select: { id: true },
        });
        await prisma.contestConfiguration.create({ data: { contestId: contest.id, templateId, scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId), rulesConfigurationId: await templateRulesConfigurationId(prisma, templateId) } });
      }
      // Settled places and finishes are the list read's input, not its subject.
      const places: SettledPlace[] = [];
      for (const [position, squad] of seeded.squads.entries()) {
        const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, name: squad.name } });
        places.push({ contestEntryId: entry.id, position: position + 1, displayPosition: null, scoredPickCount: 4, settledAt: endsAt });
      }
      await writeSettledStandings(prisma, contest.id, places);
      if (!squares) {
        await writeSquadFinishes(prisma, contest.id, seeded.squads.map((squad, position) => ({ leagueId: seeded.league.id, championshipYear: year, squadId: squad.id, contestId: contest.id, place: position + 1, tiedCount: 1, rankedEntryCount: seeded.squads.length })));
      }
      if (cupPerContest || index === 0) {
        const { sportLeagueId } = edition;
        await prisma.cup.create({ data: { leagueId: seeded.league.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, year), sportLeagueId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma) } });
      }
    }
  }
  if (closed) await crownAndCloseYears(seeded.league.id, Array.from({ length: years }, (_unused, offset) => LAST_SEEDED_YEAR - offset));
  return seeded;
}

/**
 * A sport league of its own with `years` past Seasons, each with one released golf event and a
 * completed competition naming its champion, whose name the page reads (#2158).
 */
async function seedSportLeagueWithSeasons(years: number) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  // A league whose championship ends in a final two teams play, so the final's winner is crowned.
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Scaling Seasons League ${suffix}` } });
  await competitionFor(prisma, { sportLeagueId: sportLeague.id, phase: 'POSTSEASON', code: 'CHAMPIONSHIP' });
  // The championship's final, each Season's played and decided, crowns that Season's champion.
  const finalDefinitionId = await keyedSlotDefinitionId(prisma, sportLeague.id, `${SYNCED_SLOT_KEY_PREFIX}FINAL_${suffix}`.toUpperCase(), { phase: 'POSTSEASON', slotKind: 'FINAL' });
  const { user: rootAdmin } = await createTestUser({ isRootAdmin: true });
  for (let offset = 0; offset < years; offset += 1) {
    const year = LAST_SEEDED_YEAR - offset;
    const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, year);
    const [champion, runnerUp] = await Promise.all(['Champion', 'Runner-up'].map((role) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `${role} ${suffix} ${String(year)}`, participantType: 'TEAM' } })));
    const competitionId = await crownSeasonCompetition(prisma, {
      sportLeagueId: sportLeague.id, sportLeagueSeasonId, finalDefinitionId, startsAt: new Date(`${String(year)}-06-11T12:00:00.000Z`),
      eventName: `Scaling Seasons Open ${suffix} ${String(year)}`, champion: expectDefined(champion).id, runnerUp: expectDefined(runnerUp).id, actorUserId: rootAdmin.id,
    });
    // An open finding about the final and its event, which the Season list counts on both (#3409).
    const final = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionId: competitionId }, select: { id: true, eventSlot: { select: { sportEventId: true } } } });
    await prisma.providerSyncFinding.create({
      data: {
        kind: 'EVENT_ROUND_NOT_SCORED', severity: 'WARNING', status: 'OPEN', sportLeagueId: sportLeague.id, seasonSlotId: final.id, sportEventId: expectDefined(final.eventSlot).sportEventId,
        providerId: BALLDONTLIE_TEST_PROVIDER_ID, providerValue: randomUUID(), firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date(),
      },
    });
  }
  return sportLeague;
}

/** The league's one cup of the last seeded year: the trophy room's cup when its contests share one. */
async function onlyCup(leagueId: string) {
  return getPrisma().cup.findFirstOrThrow({ where: { leagueId, sportLeagueSeason: { championshipYear: LAST_SEEDED_YEAR } }, include: { sportLeagueSeason: { select: { championshipYear: true } } } });
}

describe('list routes cost the same statements for 2 rows as for 20', () => {
  it("GET a viewer's leagues: the same statements for 2 leagues as for 20 (#1205, #1216)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/',
      seed: async (leagues) => {
        const viewer = await createTestUser();
        for (let index = 0; index < leagues; index += 1) {
          const { league } = await seedLeagueWithTeams(1);
          await getPrisma().leagueMembership.create({ data: { leagueId: league.id, userId: viewer.user.id, role: 'MEMBER', status: 'ACTIVE' } });
        }
        return viewer;
      },
      call: (viewer) => get('/api/v1/leagues/', viewer),
      rowsShown: (response) => okBody(response, LeagueListResponseSchema).leagues.length,
    });
  });

  it("GET a league's teams with their owners: the same statements for 2 teams as for 20 (#1207)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/squads/',
      seed: seedLeagueWithTeams,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/squads/`, commissioner),
      rowsShown: (response) => okBody(response, SquadListResponseSchema).squads.length,
    });
  });

  it("GET a league's teams by name, for the team picker: the same statements for 2 teams as for 20 (#4122)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/squads/names',
      seed: seedLeagueWithTeams,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/squads/names`, commissioner),
      rowsShown: (response) => okBody(response, SquadNameListResponseSchema).squads.length,
    });
  });

  it("GET a league's members: the same statements for 2 members as for 20 (#1216)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/members',
      seed: seedLeagueWithTeams,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/members`, commissioner),
      rowsShown: (response) => okBody(response, LeagueMembersResponseSchema).members.length,
    });
  });

  it("GET a league's current contests: the same statements for 2 contests as for 20 (#1210, #1211)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/',
      seed: seedLeagueWithContests,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/contests/`, commissioner),
      rowsShown: (response) => okBody(response, ContestListResponseSchema).contests.length,
    });
  });

  it("GET League Home's contests: the same statements for 2 contests as for 20, and the same as their list (#4267)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/home',
      seed: seedLeagueWithContests,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/contests/home`, commissioner),
      rowsShown: (response) => {
        const { leading, others } = okBody(response, leagueHomeContestsSchema);
        return leading.length + others.length;
      },
    });
    const { league, commissioner } = await seedLeagueWithContests(SMALL_SEED);
    // The viewer's first request also reads their membership for the access check, which is then kept.
    await get(`/api/v1/leagues/${league.id}/contests/`, commissioner);
    const list = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/`, commissioner));
    const home = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/home`, commissioner));
    expect(home.statements.map(({ sql }) => statementShape(sql))).toEqual(list.statements.map(({ sql }) => statementShape(sql)));
  });

  it("GET a league's current contests: a row saying it takes entries costs no statement a row saying it does not is read without (#3980)", async () => {
    const statementsFor = async (status: ContestStatus) => {
      const { league, commissioner } = await seedLeagueWithContests(SMALL_SEED, status);
      const { result, statements } = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/`, commissioner));
      return {
        entriesOpen: okBody(result, ContestListResponseSchema).contests.map((contest) => contest.entriesOpen),
        shapes: statements.map((statement) => statementShape(statement.sql)),
      };
    };

    const open = await statementsFor(ContestStatus.OPEN);
    const setUp = await statementsFor(ContestStatus.DRAFT);

    expect(open.entriesOpen).toEqual([true, true]);
    expect(setUp.entriesOpen).toEqual([false, false]);
    expect(open.shapes).toEqual(setUp.shapes);
  });

  it("GET a league's current contests: with one listed the read never asks whether the league has any, and with none listed it asks once (#4246)", async () => {
    // The list itself is one read of the contests; the exists question is the second.
    const contestReads = (statements: readonly RecordedStatement[]) => statementsOn(statements, StatementVerb.SELECT, 'contests').length;
    const read = async ({ league, commissioner }: Awaited<ReturnType<typeof seedLeagueWithTeams>>) => {
      const { result, statements } = await recordStatements(() => get(`/api/v1/leagues/${league.id}/contests/`, commissioner));
      const { contests, noneInAnyView } = okBody(result, ContestListResponseSchema);
      return { rows: contests.length, noneInAnyView, contestReads: contestReads(statements) };
    };

    expect(await read(await seedLeagueWithContests(1))).toEqual({ rows: 1, noneInAnyView: false, contestReads: 1 });
    expect(await read(await seedLeagueWithContests(1, ContestStatus.COMPLETED))).toEqual({ rows: 0, noneInAnyView: false, contestReads: 2 });
    expect(await read(await seedLeagueWithTeams(1))).toEqual({ rows: 0, noneInAnyView: true, contestReads: 2 });
  });

  it("GET a league's live one-week pick'ems: the same statements for 2 as for 20, counting no games played for a row (#1782, #3980)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/',
      seed: seedLeagueWithLivePickEms,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/contests/`, commissioner),
      rowsShown: (response) => okBody(response, ContestListResponseSchema).contests.length,
    });
  });

  it("GET a league's live contests of two slots: the same statements for 2 as for 20 (#2515)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/contests/',
      seed: seedLeagueWithLiveTwoSlotContests,
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/contests/`, commissioner),
      rowsShown: (response) => okBody(response, ContestListResponseSchema).contests.length,
    });
  });

  it("GET an event's field: the same statements for 2 players as for 20 (#1214)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/participants',
      seed: async (golfers) => ({ ...(await seedEventWithField(golfers)), viewer: await createTestUser({ isRootAdmin: true }) }),
      call: ({ event, viewer }) => get(`/api/v1/events/${event.id}/participants`, viewer),
      rowsShown: (response) => okBody(response, SportEventParticipantListResponseSchema).participants.length,
    });
  });

  it("GET who is on an event's field: the same statements for 2 players as for 20 (#3985)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/field-teams',
      seed: async (golfers) => ({ ...(await seedEventWithField(golfers)), viewer: await createTestUser() }),
      call: ({ event, viewer }) => get(`/api/v1/events/${event.id}/field-teams`, viewer),
      rowsShown: (response) => okBody(response, zEventFieldTeamListResponse).teams.length,
    });
  });

  it("GET the teams of an event's matches: the same statements for 2 teams as for 20 (#3985)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/bracket-teams',
      seed: async (teams) => ({ ...(await seedEventWithField(teams)), viewer: await createTestUser({ isRootAdmin: true }) }),
      call: ({ event, viewer }) => get(`/api/v1/events/${event.id}/bracket-teams`, viewer),
      rowsShown: (response) => okBody(response, zEventBracketTeamListResponse).teams.length,
    });
  });

  it("GET a sport league's Seasons, each competition's champion named and each final's covering event with its findings: the same statements for 2 Seasons as for 20 (#3409)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/seasons',
      seed: async (years) => ({ sportLeague: await seedSportLeagueWithSeasons(years), viewer: await createTestUser() }),
      call: ({ sportLeague, viewer }) => get(`/api/v1/sport-leagues/${sportLeague.id}/seasons`, viewer),
      rowsShown: (response) => okBody(response, SportLeagueSeasonListResponseSchema).seasons
        .filter((season) => season.phases.some((phase) => phase.competitions.some((each) => each.championName !== null
          && each.slots.some((slot) => slot.event !== null && slot.event.id === slot.sportEventId && slot.event.openFindingCount === 1 && slot.openFindingCount === 1)))).length,
    });
  });

  it("GET a league's All years summary: the same statements for 2 years as for 20 (#1213)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/summary',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1 }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/summary`, commissioner),
      rowsShown: (response) => okBody(response, HistorySummaryResponseSchema).summary.years.length,
    });
  });

  it("GET a team's history: the same statements for 2 years as for 20 (#1213)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/all-time',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1 }),
      call: ({ league, squads, commissioner }) => get(`/api/v1/leagues/${league.id}/history/squads/${squads[0].id}/all-time`, commissioner),
      rowsShown: (response) => okBody(response, SquadAllTimeHistoryResponseSchema).squadAllTimeHistory.years.placed.length,
    });
  });

  it("GET a league's All years summary of closed years: the same statements for 2 years as for 20 (#3971)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/summary',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1, closed: true }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/summary`, commissioner),
      rowsShown: (response) => okBody(response, HistorySummaryResponseSchema).summary.years.filter((year) => year.isOver && year.champions.length > 0 && year.cups.length > 0).length,
    });
  });

  it("GET a team's history of closed years: the same statements for 2 years as for 20 (#3971)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/all-time',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1, closed: true }),
      call: ({ league, squads, commissioner }) => get(`/api/v1/leagues/${league.id}/history/squads/${squads[0].id}/all-time`, commissioner),
      rowsShown: (response) => okBody(response, SquadAllTimeHistoryResponseSchema).squadAllTimeHistory.years.placed.filter((year) => year.isOver && year.championship !== null && year.cups.length > 0).length,
    });
  });

  it("GET a year's final contests: the same statements for 2 contests as for 20 (#1213)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/contests',
      seed: (contestsPerYear) => seedTrophyRoom({ years: 1, contestsPerYear }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/contests?year=${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => okBody(response, ContestResultListResponseSchema).contests.length,
    });
  });

  it.each([['an open', false], ['a closed', true]] as const)("GET %s year's finished contests without their winners: the same statements for 2 contests as for 20 (#4066)", async (_name, closed) => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/finished-contests',
      seed: (contestsPerYear) => seedTrophyRoom({ years: 1, contestsPerYear, closed }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/finished-contests?year=${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => okBody(response, FinishedContestListResponseSchema).contests.filter((contest) => contest.rankedEntryCount > 0).length,
    });
  });

  it("GET a team's counted contests of a year: the same statements for 2 contests as for 20 (#1570)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/counted-contests',
      seed: (contestsPerYear) => seedTrophyRoom({ years: 1, contestsPerYear }),
      call: ({ league, commissioner, squads }) => get(
        `/api/v1/leagues/${league.id}/history/squads/${expectDefined(squads[0]).id}/counted-contests?year=${String(LAST_SEEDED_YEAR)}`,
        commissioner,
      ),
      rowsShown: (response) => okBody(response, ContestResultListResponseSchema).contests.filter((contest) => contest.squadFinish !== null).length,
    });
  });

  it('GET the recently final contests with one team\'s finish on each: the same statements for 2 contests as for 20 (#3135)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/recently-final',
      seed: async (contests) => {
        const room = await seedTrophyRoom({ years: 1, contestsPerYear: contests });
        // Each went final yesterday, inside League Home's window.
        const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
        await getPrisma().contest.updateMany({ where: { leagueId: room.league.id }, data: { endsAt: yesterday, settledAt: yesterday } });
        return room;
      },
      call: ({ league, commissioner, squads }) => get(
        `/api/v1/leagues/${league.id}/history/recently-final?finishOf=${expectDefined(squads[0]).id}`,
        commissioner,
      ),
      rowsShown: (response) => okBody(response, ContestResultListResponseSchema).contests.filter((contest) => contest.squadFinish !== null).length,
    });
  });

  it('GET a team\'s latest past contests, across two years: a fixed few, read with a pinned count of statements (#3135)', async () => {
    // Two contests a year, two years: the newest year holds too few, so the read runs back into the
    // year before, its costliest path.
    const { league, commissioner, squads } = await seedTrophyRoom({ years: 2, contestsPerYear: 2 });
    await expectFixedQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/latest-contests',
      fixedBy: 'the three latest past contests a team page shows',
      call: () => get(`/api/v1/leagues/${league.id}/history/squads/${expectDefined(squads[0]).id}/latest-contests`, commissioner),
      rowsShown: (response) => okBody(response, SquadLatestContestsResponseSchema).contests.length,
      statements: 45,
    });
  });

  it("GET a team's entered contests of a year, squares it takes no place in: the same statements for 2 contests as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/entered-contests',
      seed: (contestsPerYear) => seedTrophyRoom({ years: 1, contestsPerYear, squares: true }),
      call: ({ league, commissioner, squads }) => get(
        `/api/v1/leagues/${league.id}/history/squads/${expectDefined(squads[0]).id}/entered-contests?year=${String(LAST_SEEDED_YEAR)}`,
        commissioner,
      ),
      rowsShown: (response) => okBody(response, ContestResultListResponseSchema).contests.filter((contest) => contest.squadFinish === null && contest.rankedEntryCount > 0).length,
    });
  });

  it.each([
    ["a year's final contests", 'contests', 'GET /api/v1/leagues/{id}/history/contests'],
    ["a team's counted contests of a year", 'counted-contests', 'GET /api/v1/leagues/{id}/history/squads/{squadId}/counted-contests'],
    ["a team's entered contests of a year", 'entered-contests', 'GET /api/v1/leagues/{id}/history/squads/{squadId}/entered-contests'],
  ] as const)('GET %s of a closed year: the same statements for 2 contests as for 20 (#3971)', async (_name, list, route) => {
    await expectConstantQueries({
      route,
      seed: (contestsPerYear) => seedTrophyRoom({ years: 1, contestsPerYear, closed: true }),
      call: ({ league, commissioner, squads }) => get(
        `/api/v1/leagues/${league.id}/history/${list === 'contests' ? list : `squads/${expectDefined(squads[0]).id}/${list}`}?year=${String(LAST_SEEDED_YEAR)}`,
        commissioner,
      ),
      rowsShown: (response) => okBody(response, ContestResultListResponseSchema).contests.filter((contest) => contest.winners.length > 0).length,
    });
  });

  it('GET the years a league has finished contests in, each closed: the same statements for 2 years as for 20 (#4066)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/contest-years',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1, closed: true }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/contest-years`, commissioner),
      rowsShown: (response) => okBody(response, ContestFinishedYearsResponseSchema).years.length,
    });
  });

  it("GET a season's cups: the same statements for 2 cups as for 20 (#1213)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/cups/',
      seed: (cups) => seedTrophyRoom({ years: 1, contestsPerYear: cups, cupPerContest: true }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/cups/?championshipYear=${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => okBody(response, CupListResponseSchema).cups.length,
    });
  });

  it("GET a season's cups: the same statements for 2 contests in the one cup as for 20 (#1213)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/cups/',
      seed: (contestsPerYear) => seedTrophyRoom({ years: 1, contestsPerYear }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/cups/?championshipYear=${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => okBody(response, CupListResponseSchema).cups.reduce((total, cup) => total + cup.contests.length, 0),
    });
  });

  it("GET a season's cups states whether each offers a projection from the contests the read already loads, adding no statement (#4112)", async () => {
    const twoCups = await seedTrophyRoom({ years: 1, contestsPerYear: 2, cupPerContest: true });
    await expectFixedQueries({
      route: 'GET /api/v1/leagues/{id}/cups/',
      fixedBy: 'the two cups seeded',
      call: () => get(`/api/v1/leagues/${twoCups.league.id}/cups/?championshipYear=${String(LAST_SEEDED_YEAR)}`, twoCups.commissioner),
      rowsShown: (response) => okBody(response, CupListResponseSchema).cups.filter((cup) => !cup.isProjectionOffered).length,
      statements: 28,
    });
  });

  it("GET a season's crowned cups: the same statements for 2 cups as for 20 (#3971)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/cups/',
      seed: (cups) => seedTrophyRoom({ years: 1, contestsPerYear: cups, cupPerContest: true, closed: true }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/cups/?championshipYear=${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => okBody(response, CupListResponseSchema).cups.filter((cup) => cup.crownedAt !== null && cup.contests.length > 0).length,
    });
  });

  it("GET a team's points in a cup: the same statements for 2 counted contests as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/cups/{cupId}/squads/{squadId}',
      seed: async (contestsPerYear) => {
        const seeded = await seedTrophyRoom({ years: 1, contestsPerYear });
        return { ...seeded, cup: await onlyCup(seeded.league.id) };
      },
      call: ({ league, squads, cup, commissioner }) => get(
        `/api/v1/leagues/${league.id}/cups/${cup.id}/squads/${expectDefined(squads[0]).id}`,
        commissioner,
      ),
      rowsShown: (response) => okBody(response, CupSquadPointsResponseSchema).squadPoints.contests.length,
    });
  });

  it("GET a season's cups: the same statements for 2 teams in the standings as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/cups/',
      seed: (teams) => seedTrophyRoom({ years: 1, contestsPerYear: 2, teams }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/cups/?championshipYear=${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => okBody(response, CupListResponseSchema).cups.reduce((total, cup) => total + cup.standings.length, 0),
    });
  });

  it("GET a league's championship profiles: the same statements for 2 final contests counted as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/championship/profiles',
      seed: (contestsPerYear) => seedTrophyRoom({ years: 1, contestsPerYear }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/championship/profiles?year=${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => okBody(response, ChampionshipProfilesResponseSchema).finalContestCount,
    });
  });

  it("GET a championship year: the same statements for 2 counted contests as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/championship/{year}',
      seed: (contestsPerYear) => seedTrophyRoom({ years: 1, contestsPerYear }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/championship/${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => expectDefined(okBody(response, ChampionshipResponseSchema).championship.standings[0]).played,
    });
  });

  it('GET a championship year: the same statements for 2 teams as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/championship/{year}',
      seed: (teams) => seedTrophyRoom({ years: 1, contestsPerYear: 2, teams }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/championship/${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => okBody(response, ChampionshipResponseSchema).championship.standings.length,
    });
  });

  it('GET a closed championship year: the same statements for 2 teams as for 20 (#3971)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/championship/{year}',
      seed: (teams) => seedTrophyRoom({ years: 1, contestsPerYear: 2, teams, closed: true }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/championship/${String(LAST_SEEDED_YEAR)}`, commissioner),
      rowsShown: (response) => {
        const { championship } = okBody(response, ChampionshipResponseSchema);
        return championship.isOver ? championship.standings.length : 0;
      },
    });
  });

  it("GET a league's perpetual trophies: the same statements for 2 trophies as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/trophies',
      seed: (contestsPerYear) => seedTrophyRoom({ years: 2, contestsPerYear, cupPerContest: true, recurring: true }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/trophies`, commissioner),
      rowsShown: (response) => okBody(response, PerpetualTrophyListResponseSchema).trophies.length,
    });
  });

  it("GET a league's perpetual trophies: the same statements for 2 years' plates as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/trophies',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1, recurring: true }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/trophies`, commissioner),
      rowsShown: (response) => okBody(response, PerpetualTrophyListResponseSchema).trophies.reduce((total, trophy) => total + trophy.plates.length, 0),
    });
  });

  it("GET a team's recurring contests: the same statements for 2 Seasons' rows as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/all-time',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1, recurring: true }),
      call: ({ league, squads, commissioner }) => get(`/api/v1/leagues/${league.id}/history/squads/${squads[0].id}/all-time`, commissioner),
      rowsShown: (response) => okBody(response, SquadAllTimeHistoryResponseSchema).squadAllTimeHistory.recurringContests.sportLeagues
        .reduce((total, sportLeague) => total + sportLeague.recurringContests.reduce((sum, recurring) => sum + recurring.seasons.length, 0), 0),
    });
  });

  it("GET a team's recurring contests: the same statements for 2 recurring contests as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/all-time',
      seed: (contestsPerYear) => seedTrophyRoom({ years: 2, contestsPerYear, recurring: true }),
      call: ({ league, squads, commissioner }) => get(`/api/v1/leagues/${league.id}/history/squads/${squads[0].id}/all-time`, commissioner),
      rowsShown: (response) => okBody(response, SquadAllTimeHistoryResponseSchema).squadAllTimeHistory.recurringContests.sportLeagues
        .reduce((total, sportLeague) => total + sportLeague.recurringContests.length, 0),
    });
  });

  it("GET a league's perpetual trophies of closed years: the same statements for 2 years' plates as for 20 (#3971)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/trophies',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1, recurring: true, closed: true }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/trophies`, commissioner),
      rowsShown: (response) => okBody(response, PerpetualTrophyListResponseSchema).trophies.reduce((total, trophy) => total + trophy.plates.filter((plate) => plate.winners.length > 0).length, 0),
    });
  });

  it("GET a team's recurring contests of closed years: the same statements for 2 Seasons' rows as for 20 (#3971)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/all-time',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1, recurring: true, closed: true }),
      call: ({ league, squads, commissioner }) => get(`/api/v1/leagues/${league.id}/history/squads/${squads[0].id}/all-time`, commissioner),
      rowsShown: (response) => okBody(response, SquadAllTimeHistoryResponseSchema).squadAllTimeHistory.recurringContests.sportLeagues
        .flatMap((sportLeague) => sportLeague.recurringContests.flatMap((recurring) => recurring.seasons.flatMap((season) => season.finishes))).length,
    });
  });

  it("GET a league's record book: the same statements for 2 years' wins as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/records',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1 }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/records`, commissioner),
      rowsShown: (response) => expectDefined(
        okBody(response, RecordListResponseSchema).records.find((record) => record.type === RecordType.MOST_WINS_ALL_TIME),
      ).best.value,
    });
  });

  it("GET a league's record book of closed years: the same statements for 2 years' wins as for 20 (#3971)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/records',
      seed: (years) => seedTrophyRoom({ years, contestsPerYear: 1, closed: true }),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/history/records`, commissioner),
      rowsShown: (response) => expectDefined(
        okBody(response, RecordListResponseSchema).records.find((record) => record.type === RecordType.MOST_WINS_ALL_TIME),
      ).best.value,
    });
  });

  it("GET a team's year: the same statements for 2 cups as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/year',
      seed: (cups) => seedTrophyRoom({ years: 1, contestsPerYear: cups, cupPerContest: true }),
      call: ({ league, squads, commissioner }) => get(
        `/api/v1/leagues/${league.id}/history/squads/${expectDefined(squads[0]).id}/year?year=${String(LAST_SEEDED_YEAR)}`,
        commissioner,
      ),
      rowsShown: (response) => okBody(response, SquadYearHistoryResponseSchema).squadYearHistory.cups.places.length,
    });
  });

  it("GET a team's closed year: the same statements for 2 crowned cups as for 20 (#3971)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/history/squads/{squadId}/year',
      seed: (cups) => seedTrophyRoom({ years: 1, contestsPerYear: cups, cupPerContest: true, closed: true }),
      call: ({ league, squads, commissioner }) => get(
        `/api/v1/leagues/${league.id}/history/squads/${expectDefined(squads[0]).id}/year?year=${String(LAST_SEEDED_YEAR)}`,
        commissioner,
      ),
      rowsShown: (response) => {
        const { squadYearHistory } = okBody(response, SquadYearHistoryResponseSchema);
        return squadYearHistory.isOver ? squadYearHistory.cups.places.length : 0;
      },
    });
  });
});

// A write route that declares a query ceiling over the per-request budget shows its cost is fixed
// apart from its named per-row write (#3830, testing-rules §9B). It caught one override write per row.
describe('write routes with a query ceiling cost the same statements for 2 rows as for 20, beside their per-row write', () => {
  it("PATCH an event's field grid: one update per saved row, and the same statements besides for 2 rows as for 20 (#1308)", async () => {
    await expectSameStatementCountBesidePerRowWrite({
      route: 'PATCH /api/v1/events/{eventId}/participants',
      seed: async (golfers) => ({ ...(await seedEventWithField(golfers, { status: SportEventStatus.DRAFT })), rootAdmin: await createTestUser({ isRootAdmin: true }) }),
      call: ({ event, field, rootAdmin }) => getApp().inject({
        method: 'PATCH',
        url: `/api/v1/events/${event.id}/participants`,
        headers: rootAdmin.headers,
        payload: { note: 'The tour published its rankings.', participants: field.map((row, index) => ({ sportEventParticipantId: row.id, ranking: index + 1 })) },
      }),
      rowsShown: (response) => okBody(response, SportEventParticipantListResponseSchema).participants.filter((row) => row.ranking !== null).length,
      perRowWrite: { table: 'sport_event_participants', perRow: 1, waitsOn: '#1308' },
    });
  });

  it('POST a release of a draft event with its tiers and prices: the same statements for a field of 2 as of 20', async () => {
    await expectSameStatementCount({
      route: 'POST /api/v1/events/{eventId}/release',
      seed: async (golfers) => {
        const { event, field } = await seedEventWithField(golfers, { status: SportEventStatus.DRAFT, onPgaTour: true });
        const rootAdmin = await createTestUser({ isRootAdmin: true });
        // A rank gives the field the order its prices are worked out in.
        await getPrisma().$transaction(field.map((row, index) => getPrisma().sportEventParticipant.update({ where: { id: row.id }, data: { ranking: index + 1 } })));
        await seedTiers(event.id, field, 2);
        const priced = await getApp().inject({ method: 'POST', url: await tierSetSlotRoute(getPrisma(), event.id, 'prices/auto-assign'), headers: withoutJsonBodyHeaders(rootAdmin.headers) });
        return { event, rootAdmin, pricedGolfers: okBody(priced, SportEventParticipantListResponseSchema).participants.length };
      },
      call: async ({ event, rootAdmin, pricedGolfers }) => ({
        released: await getApp().inject({ method: 'POST', url: `/api/v1/events/${event.id}/release`, headers: withoutJsonBodyHeaders(rootAdmin.headers) }),
        pricedGolfers,
      }),
      rowsShown: ({ released, pricedGolfers }) => {
        expect([released.statusCode, released.json<ReleaseEventResponse>().consequence.eventBecomes]).toEqual([200, SportEventStatus.SCHEDULED]);
        return pricedGolfers;
      },
    });
  });
});
