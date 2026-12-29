/**
 * #1315 — a cup's "if it ended now" projection costs the same SQL statements for 2 live contests
 * as for 20. It used to build each live contest's leaderboard on its own, about 20 statements a
 * contest, so a busy week multiplied the cup page's cost.
 *
 * Each case seeds one league whose open cup counts `rows` live contests of one contest type,
 * each on an event of its own under way, with both teams entered: each contest type builds its
 * leaderboard from reads of its own. A cup counts only tiered and budget contests (#2036), so
 * those are the cases here; the batched read of every contest type is checked below it. In every contest the first team is ahead and the second
 * behind, so the batched boards are checked against the places each contest gives.
 * `rules/testing-rules.md` §9B *Query Scaling Tests* says when a route needs one.
 */
// First, before the app is built: no leaderboard is kept, so each board below is computed afresh.
import { createEventRounds } from '../../support/slotted-events';
import { enterGolfRound } from '../golf-rounds';
import { ContestEntryStatus, ContestStatus, PickEmMode, ContestType, SportEventStatus, contestEntryStatusMoveTo } from '@poolmaster/shared/domain';
import { CupProjectionResponseSchema } from '@poolmaster/shared/dto';
import type { Response } from 'light-my-request';
import { PrismaContestEntryRoundMatchPredictionRepository } from '../../../packages/core-api/src/adapters';
import { createContestService } from '../../../packages/core-api/src/modules/contests/wiring';
import { expectDefined } from '../../support/expect-defined';
import { writePicks } from '../../support/prediction-writes';
import { cleanupTestData, ensureSeasonCupDefinition, getApp, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, integrationTiers } from '../helpers';
import { DAY, HOUR, get, okBody, seedEventWithField, seedFootballWeek, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { expectConstantQueries } from '../query-scaling';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { rowSideTeam, type MatchRowWithSides } from '../../support/match-rows';
import { contestOnEvents, contestTemplateId, entrySlotOfEventRow, entrySlotsCreate } from '../../support/contest-rows';
import { fixtureSeasonId } from '../../support/event-edition';
import { newScoringConfigurationId, templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { RosterPickPool } from '@poolmaster/shared/db';
import type { RandomDrawWrite } from '@poolmaster/shared/db';
import { adaptersOver, seedUnit } from '../../support/adapters-over';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The league a live cup's contests are seeded in. */
type CupLeague = Awaited<ReturnType<typeof seedLeagueWithTeams>>;

/** A live contest seeded in the cup's league, with its event's sports league and season. */
interface LiveContest {
  contestId: string;
  sportLeagueId: string;
  championshipYear: number;
}

/** Seeds one live contest in the league, its first team ahead of its second. */
type LiveContestSeed = (seeded: CupLeague, index: number) => Promise<LiveContest>;

/** A league of two teams whose open cup counts `contests` live contests, each seeded by `seedContest` on an event of its own. */
async function seedLiveCup(contests: number, seedContest: LiveContestSeed) {
  const seeded = await seedLeagueWithTeams(2);
  const live: LiveContest[] = [];
  for (let index = 0; index < contests; index += 1) live.push(await seedContest(seeded, index));
  const { sportLeagueId, championshipYear } = expectDefined(live[0]);
  const cup = await getPrisma().cup.create({ data: { leagueId: seeded.league.id, sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(getPrisma(), sportLeagueId, championshipYear), cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId) } });
  return { ...seeded, cup };
}

/** The season and sports league an event counts in: its own Season's year, never its start's. */
async function cupOf(event: { sportLeagueId: string; sportLeagueSeasonId: string }): Promise<Omit<LiveContest, 'contestId'>> {
  const { championshipYear } = await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: event.sportLeagueSeasonId }, select: { championshipYear: true } });
  return { sportLeagueId: event.sportLeagueId, championshipYear };
}

type RosterType = typeof ContestType.TIERED | typeof ContestType.BUDGET_PICK | typeof ContestType.RANDOM_DRAW;

/** Each roster type's rules: two golfers an entry, both counting. */
const ROSTER_RULES = {
  [ContestType.TIERED]: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 },
  [ContestType.BUDGET_PICK]: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, salaryCap: 100, countedScores: 2 },
  [ContestType.RANDOM_DRAW]: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 2 },
} as const;

/**
 * An ACTIVE golf roster contest of `contestType` on a major that started yesterday, its four
 * golfers each a stroke behind the last (with `tied`, all level), dealt into two tiers. Each team
 * has a lineup: the first team the leading two golfers, the second the trailing two, submitted or,
 * in a sweepstakes, dealt by its draw. Nothing has settled, so it scores live.
 */
/**
 * A roster contest's setup: one that counts in cups (#2036) where its contest type has one, as a
 * one-slot tiered or budget setup does, else the fixture's own.
 */
async function rosterTemplateId(contestId: string, contestType: RosterType): Promise<string> {
  const counting = await getPrisma().contestConfigTemplate.findFirst({ where: { contestType, countsInCups: true }, orderBy: { id: 'asc' }, select: { id: true } });
  return counting?.id ?? contestTemplateId(getPrisma(), contestId);
}

function liveRosterContest(contestType: RosterType, { tied = false }: { tied?: boolean } = {}): LiveContestSeed {
  return async (seeded, index) => {
    const prisma = getPrisma();
    const { event, field } = await seedEventWithField(4, { startsInDays: -1, status: SportEventStatus.IN_PROGRESS });
    await seedTiers(event.id, field, 2);
    // Each golfer's standing, worked out by the stroke-play upload from a round at a set score.
    await createEventRounds(prisma, event.id, 1);
    await enterGolfRound(event.id, 1, field.map((row, index) => {
      const scoreToPar = tied ? 0 : index;
      return { participantId: row.participantId, strokes: 72 + scoreToPar, scoreToPar };
    }));
    const contest = await prisma.contest.create({
      data: {
        leagueId: seeded.league.id,
        ...(await contestOnEvents(prisma, [event.id])),
        name: `Live Major ${seeded.suffix} ${String(index)}`,
        status: ContestStatus.ACTIVE,
        contestType,
      },
    });
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
        contestId: contest.id,
        templateId: await rosterTemplateId(contest.id, contestType),
        rulesConfigurationId: await newRulesConfigurationId(prisma, ROSTER_RULES[contestType]),
      },
    });
    const entryIds: string[] = [];
    const dealt: RandomDrawWrite['picks'][number][] = [];
    for (const [team, squad] of seeded.squads.entries()) {
      const entry = await prisma.contestEntry.create({
        data: {
          contestId: contest.id,
          squadId: squad.id,
          entryNumber: 1,
          name: squad.name,
          slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date(event.startDate.getTime() - DAY) }),
        },
      });
      entryIds.push(entry.id);
      const held = field.slice(2 * team, 2 * team + 2);
      if (contestType === ContestType.RANDOM_DRAW) {
        dealt.push(...held.map((row, round) => ({ entryId: entry.id, dealtId: row.id, lineupSlot: round + 1, pickSequence: round * seeded.squads.length + team + 1 })));
        continue;
      }
      await prisma.contestEntryPick.createMany({
        data: held.map((row) => ({ entryId: entry.id, sportEventParticipantId: row.id, pickedAt: new Date() })),
      });
    }
    if (contestType === ContestType.RANDOM_DRAW) {
      // A deal in field order, so each team holds the golfers the read expects, recorded through
      // the draw's own writer; the deal itself shuffles.
      await seedUnit(prisma, async () => adaptersOver(prisma).contestEntryPickWriter.recordDraw({
        contestId: contest.id, seed: `scaling-${seeded.suffix}`, fieldOrder: field.map((row) => row.id), entryOrder: entryIds,
        drawnByUserId: null, receiptsPendingContestSeasonSlotId: null, pool: RosterPickPool.EVENT_FIELD, picks: dealt,
      }));
    }
    return { contestId: contest.id, ...(await cupOf(event)) };
  };
}

const PREDICTION_RULES = {
  [ContestType.PICK_EM]: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
  [ContestType.SURVIVOR]: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true },
} as const;

/**
 * An ACTIVE pick'em or survivor contest on an NFL week under way, its first game played with the
 * home team winning. Each team submitted the week: the first team the home team in every game
 * (in a survivor pool, the first game's), the second the away team.
 */
function livePredictionContest(contestType: typeof ContestType.PICK_EM | typeof ContestType.SURVIVOR): LiveContestSeed {
  return async (seeded, index) => {
    const prisma = getPrisma();
    const week = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() - 3 * HOUR), status: SportEventStatus.IN_PROGRESS, played: 1 });
    const contest = await prisma.contest.create({
      data: {
        leagueId: seeded.league.id,
        ...(await contestOnEvents(prisma, [week.event.id])),
        name: `Live Week ${seeded.suffix} ${String(index)}`,
        status: ContestStatus.ACTIVE,
        contestType,
      },
    });
    await prisma.contestConfiguration.create({ data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, PREDICTION_RULES[contestType])} });
    const games = contestType === ContestType.SURVIVOR ? week.games.slice(0, 1) : week.games;
    for (const [team, squad] of seeded.squads.entries()) {
      const entry = await prisma.contestEntry.create({
        data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id) },
      });
      await savePicks(entry.id, week.event, games.map((game) => ({ game, sideNumber: team === 0 ? HOME_SIDE : AWAY_SIDE })));
    }
    return { contestId: contest.id, ...(await cupOf(week.event)) };
  };
}

/**
 * An ACTIVE bracket contest on a four-team knockout under way, its semifinals played (the home
 * teams winning) and its final to come. The first team picked the home team of every game, the
 * second the away team of each semifinal.
 */
const liveBracketContest: LiveContestSeed = async (seeded, index) => {
  const prisma = getPrisma();
  // A knockout loaded as a bracket: each semifinal advances into the final, so its result fills
  // the final's side (the first's winner side 2, the second's side 1).
  const { event, games: semifinals, final: loadedFinal } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() - DAY), status: SportEventStatus.IN_PROGRESS, played: 2, rounds: 2, final: true });
  const [first, second] = semifinals.map((game) => expectDefined(game));
  const final = expectDefined(loadedFinal, 'the final');
  await Promise.all([first, second].map((game, seed) => prisma.sportEventParticipant.update({
    where: { id: expectDefined(rowSideTeam(game, HOME_SIDE)) }, data: { seedNumber: seed + 1 },
  })));
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [event.id])),
      name: `Live Bracket ${seeded.suffix} ${String(index)}`,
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
  const picksOf = [
    [first, second, final].map((game) => ({ game, sideNumber: HOME_SIDE })),
    [first, second].map((game) => ({ game, sideNumber: AWAY_SIDE })),
  ];
  for (const [team, squad] of seeded.squads.entries()) {
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id) },
    });
    await savePicks(entry.id, event, expectDefined(picksOf[team]));
  }
  return { contestId: contest.id, ...(await cupOf(event)) };
};

/** The entry's submitted picks: the team on side `sideNumber` of each `game` to win it. */
async function savePicks(contestEntryId: string, event: { id: string; startDate: Date }, picks: readonly { game: MatchRowWithSides; sideNumber: number }[]) {
  const { contestId } = await getPrisma().contestEntry.findUniqueOrThrow({ where: { id: contestEntryId }, select: { contestId: true } });
  await writePicks(new PrismaContestEntryRoundMatchPredictionRepository(getAppPrisma()), {
    contestEntryId,
    sportEventId: event.id,
    contestSeasonSlotId: await entrySlotOfEventRow(getPrisma(), contestId, event.id),
    saves: picks.map(({ game, sideNumber }) => ({
      sportEventRoundMatchId: game.id,
      sportEventParticipantId: expectDefined(rowSideTeam(game, sideNumber) ?? undefined),
      fedSeasonSeatId: null,
      sideNumber,
      confidence: null,
    })),
    clearedMatchIds: [],
    slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED),
    at: new Date(event.startDate.getTime() - HOUR),
  });
}

/** The projection's scaling case for a cup of live contests seeded by `seedContest`. */
function projectionCase(seedContest: LiveContestSeed) {
  return {
    route: 'GET /api/v1/leagues/{id}/cups/{cupId}/projection' as const,
    seed: (contests: number) => seedLiveCup(contests, seedContest),
    call: ({ league, cup, commissioner }: Awaited<ReturnType<typeof seedLiveCup>>) => get(`/api/v1/leagues/${league.id}/cups/${cup.id}/projection`, commissioner),
    rowsShown: (response: Response) => {
      const { projection } = okBody(response, CupProjectionResponseSchema);
      // The first team leads every live contest, so each one reached its leaderboard read.
      expect(expectDefined(projection.standings[0]).points).toBeGreaterThan(expectDefined(projection.standings[1]).points);
      return projection.contests.length;
    },
  };
}

describe("a cup's projection costs the same statements for 2 live contests as for 20", () => {
  it('GET a cup projection over live tiered roster contests: the same statements for 2 contests as for 20 (#1315)', async () => {
    await expectConstantQueries(projectionCase(liveRosterContest(ContestType.TIERED)));
  });

  it('GET a cup projection over live budget roster contests: the same statements for 2 contests as for 20 (#1315)', async () => {
    await expectConstantQueries(projectionCase(liveRosterContest(ContestType.BUDGET_PICK)));
  });



});

describe('live positions read together (#1315)', () => {
  it("gives each contest of a mixed cup the places its own leaderboard gives, a tie included", async () => {
    const seeds = [
      liveRosterContest(ContestType.TIERED),
      liveRosterContest(ContestType.TIERED, { tied: true }),
      liveRosterContest(ContestType.BUDGET_PICK),
      liveRosterContest(ContestType.RANDOM_DRAW),
      livePredictionContest(ContestType.PICK_EM),
      livePredictionContest(ContestType.PICK_EM),
      livePredictionContest(ContestType.SURVIVOR),
      liveBracketContest,
      liveBracketContest,
    ];
    const seeded = await seedLeagueWithTeams(2);
    const contestIds: string[] = [];
    for (const [index, seed] of seeds.entries()) contestIds.push((await seed(seeded, index)).contestId);
    const [leader, trailer] = seeded.squads.map((squad) => squad.id);
    const contests = createContestService(integrationAdapters(getAppPrisma()), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() });

    const rows = await integrationAdapters().contests.findRowsByIds(contestIds);
    const batched = await contests.livePositionsOfMany(rows);
    const each = [];
    for (const contestId of contestIds) each.push((await contests.livePositionsOfMany(rows.filter((row) => row.id === contestId))).get(contestId));

    expect(contestIds.map((contestId) => batched.get(contestId))).toEqual(each);
    // Not vacuous: the tied contest has both teams 1st, every other the first team 1st and the second 2nd.
    expect(each).toEqual(contestIds.map((_, index) => [
      { squadId: leader, position: 1 },
      { squadId: trailer, position: index === 1 ? 1 : 2 },
    ]));
  });
});
