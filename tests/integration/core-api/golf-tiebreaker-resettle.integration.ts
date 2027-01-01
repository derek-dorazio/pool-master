/**
 * A golf (roster) contest's tiebreaker and its Re-settle, against Postgres through the app's own
 * routes and jobs (#2682): members guess the winning score to par on their entries, the event's
 * slot completes and settles the contest, and entries level on points are placed by how close
 * their guess came (`tiebreakerDistance`), sharing a place at equal distance. A guess outside the
 * contest's range, or on a contest with no tiebreaker, is refused. A result corrected after
 * settlement is applied by a root admin's Re-settle: places move and the squads' finishes are
 * written again, so an open cup that counts the contest reads its teams' new points through the cup
 * routes. Only fixture rows (league, field, tiers, contest, picks) are inserted; the
 * guesses, the slot moves and the Re-settle go through the routes.
 */
import { expect } from '@jest/globals';
import { ContestEntryStatus, ContestStatus, ContestType, CupStatus, LeaguePlan, pointsOf, ProviderSyncFindingKind, ProviderSyncFindingStatus, SeasonSlotStatus, TiebreakerKind } from '@poolmaster/shared/domain';
import { STANDARD_PROFILE } from '../../support/points-profiles';
import { COVERING_TEMPLATE_KEY } from '../../support/sync-slots';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import { moveEventStart } from '../../support/clock-passes';
import { FIXTURE_TOUR_NAME } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { newRulesConfigurationId, newTemplateRulesConfigurationId } from '../../support/rules-configuration';
import { newScoringConfigurationId, newTemplateScoringConfigurationId, scoringConfigurationIdWithTiebreaker } from '../../support/scoring-configuration';
import {
  authHeaders,
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  ensureSeasonCupDefinition,
  getApp,
    getPrisma,
  integrationOwners,
  integrationAdminSlotStatuses,
  setupIntegrationTests,
  teardownIntegrationTests,
  eachCallAsWriteRoute,
} from '../helpers';
import { seedEventWithField, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** Golf's tiebreaker as the guidelines set it: the winning score to par, guessed from -40 to +10. */
const GOLF_TIEBREAKER = { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -40, max: 10 };

/** A copy of the fixture template whose contests count in cups (`countsInCups`), the shared one left as it is; the cleanup removes it. */
async function cupCountingTemplateId(fixtureTemplateId: string): Promise<string> {
  const prisma = getPrisma();
  const template = await prisma.contestConfigTemplate.findUniqueOrThrow({ where: { id: fixtureTemplateId } });
  const copy = await prisma.contestConfigTemplate.create({
    data: {
      sportLeagueId: template.sportLeagueId, contestType: template.contestType, templateKey: COVERING_TEMPLATE_KEY, name: 'Cup counting golf',
      description: 'A test golf setup that counts in cups.', sortOrder: template.sortOrder + 100, active: true, coverageMode: template.coverageMode, countsInCups: true,
      scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
      rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
    },
    select: { id: true },
  });
  return copy.id;
}

/**
 * An OPEN two-tier golf contest a week out, one golfer a tier with both counting, and three teams'
 * submitted entries. Golfers 0 and 2 are in tier 1, golfers 1 and 3 in tier 2; the first and third
 * entries hold golfers 0 and 3, the second golfers 2 and 1. With `tiebreaker` false the contest
 * takes no guess.
 */
async function golfContest({ tiebreaker = true, countsInCups = false }: { tiebreaker?: boolean; countsInCups?: boolean } = {}) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(3);
  const { event, field } = await seedEventWithField(4, { startsInDays: 7 });
  await seedTiers(event.id, field, 2);
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Golf ${seeded.suffix}`, status: ContestStatus.OPEN, contestType: ContestType.TIERED },
  });
  await prisma.contestConfiguration.create({
    data: {
      contestId: contest.id,
      templateId: countsInCups ? await cupCountingTemplateId(await contestTemplateId(prisma, contest.id)) : await contestTemplateId(prisma, contest.id),
      scoringConfigurationId: tiebreaker ? await scoringConfigurationIdWithTiebreaker(prisma, GOLF_TIEBREAKER) : await newScoringConfigurationId(prisma),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
    },
  });
  const golfer = (index: number) => expectDefined(field[index]).id;
  const lineups = [[golfer(0), golfer(3)], [golfer(2), golfer(1)], [golfer(0), golfer(3)]];
  const entries: { entry: { id: string }; squad: { id: string; name: string }; headers: Record<string, string> }[] = [];
  for (const [index, squad] of seeded.squads.entries()) {
    const entry = await prisma.contestEntry.create({
      data: {
        contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name,
        slots: await entrySlotsCreate(prisma, contest.id, { status: ContestEntryStatus.SUBMITTED, submittedAt: new Date() }),
      },
    });
    await prisma.contestEntryPick.createMany({ data: expectDefined(lineups[index]).map((sportEventParticipantId) => ({ entryId: entry.id, sportEventParticipantId })) });
    const member = await prisma.user.findUniqueOrThrow({ where: { id: squad.createdBy }, select: { id: true, email: true } });
    entries.push({ entry, squad, headers: authHeaders(member.id, member.email) });
  }
  // The league's year stays open while another of its contests, a later event's, still runs: a
  // year closed by its last contest going final takes no Re-settle (18.B).
  const later = await seedEventWithField(2, { startsInDays: 14, championshipYear: contest.championshipYear });
  await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [later.event.id])), name: `Later ${seeded.suffix}`, status: ContestStatus.OPEN, contestType: ContestType.TIERED },
  });
  const seasonSlotId = (await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId;
  const rootAdmin = await createTestUser({ displayName: 'Golf Root Admin', isRootAdmin: true });

  /** The member's guess, through the entry route. */
  const guess = (index: number, tiebreakerValue: number) => {
    const { entry, headers } = expectDefined(entries[index]);
    return getApp().inject({ method: 'PATCH', url: `/api/v1/contests/${contest.id}/entries/${entry.id}`, headers, payload: { tiebreakerValue } });
  };
  /** The field's final scores to par, by golfer index, as the feed leaves its standings. */
  const scoreField = async (scoresToPar: readonly number[]) => {
    await prisma.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipantId: { in: field.map((row) => row.id) } } });
    const ranked = [...scoresToPar].sort((left, right) => left - right);
    await prisma.sportEventParticipantStanding.createMany({
      data: scoresToPar.map((scoreToPar, index) => ({
        sportEventParticipantId: golfer(index), status: 'COMPLETE', asOf: new Date(), scoreToPar, total: 288 + scoreToPar, position: ranked.indexOf(scoreToPar) + 1,
      })),
    });
  };
  /**
   * The root admin moves the event's slot, as the slot actions do, and its jobs run. Play has begun
   * by then, so the slot's posted start, and its lock, have passed: its contest goes live by that
   * lock alone, never by its status (#3010, #3078).
   */
  const moveSlot = async (toStatus: SeasonSlotStatus) => {
    // The clock reaches the slot's posted start, as the feed reports a kickoff; its lock follows its
    // start, as the lock-time job the sync's move queues moves a lock ahead, and queues the
    // contest's go-live for that lock (#3078).
    await moveEventStart(prisma, event.id, new Date(Date.now() - 60_000));
    await integrationAdminSlotStatuses().setSlotStatus({ sportEventId: event.id, seasonSlotId, toStatus, actorUserId: rootAdmin.user.id });
    await drainBackgroundJobs();
  };
  /** Each entry's settled place, in entry order: [position, displayPosition]. */
  const places = async () => {
    const standings = await prisma.contestEntryStanding.findMany({ where: { contestId: contest.id }, select: { contestEntryId: true, totalScore: true, position: true, displayPosition: true } });
    return entries.map(({ entry }) => {
      const standing = expectDefined(standings.find((row) => row.contestEntryId === entry.id));
      return [Number(standing.totalScore), standing.position, standing.displayPosition];
    });
  };
  /** The root admin's Re-settle of the event's slot, and the jobs it queues run. */
  const resettle = async () => {
    const answer = await getApp().inject({ method: 'POST', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/resettle`, headers: rootAdmin.headers, payload: {} });
    expect([answer.statusCode, answer.statusCode === 200 ? '' : answer.body]).toEqual([200, '']);
    await drainBackgroundJobs();
  };
  return { contest, event, seasonSlotId, entries, rootAdmin, guess, scoreField, moveSlot, places, resettle };
}

/** What settlement saved on the contest's covered slots (#3969): the tiebreaker actual and the games counted. */
const savedSlot = (contestId: string) => getPrisma().contestSeasonSlot.findMany({ where: { contestId }, select: { tiebreakerActual: true, countedGameCount: true } });

describe('a golf contest\'s tiebreaker through the API (#2682)', () => {
  it('places entries level on points by how close each guessed the winning score to par, and shares the place at equal distance', async () => {
    const golf = await golfContest();
    // The winner finishes -10. Guesses: -10 (exact), -6 and -14 (each 4 away).
    for (const [index, value] of [-10, -6, -14].entries()) {
      const saved = await golf.guess(index, value);
      expect([saved.statusCode, saved.statusCode === 200 ? '' : saved.body]).toEqual([200, '']);
    }
    await golf.moveSlot(SeasonSlotStatus.IN_PROGRESS);
    // Every entry totals -8: golfers 0 and 3 (-10, +2), golfers 2 and 1 (-4, -4).
    await golf.scoreField([-10, -4, -4, 2]);

    await golf.moveSlot(SeasonSlotStatus.COMPLETED);

    const contest = await getPrisma().contest.findUniqueOrThrow({ where: { id: golf.contest.id }, select: { status: true } });
    expect(contest.status).toBe(ContestStatus.COMPLETED);
    expect(await golf.places()).toEqual([[-8, 1, '1'], [-8, 2, 'T2'], [-8, 2, 'T2']]);
    // Settlement saved the winning score the guesses were ranked against, on the event's slot; a
    // field contest counts no games (#3969).
    expect(await savedSlot(golf.contest.id)).toEqual([{ tiebreakerActual: -10, countedGameCount: null }]);
  });

  it('refuses a guess outside the contest\'s range with 422 CONTEST_TIEBREAKER_OUT_OF_RANGE, keeping none', async () => {
    const golf = await golfContest();

    const refused = await golf.guess(0, GOLF_TIEBREAKER.min - 1);

    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([422, 'CONTEST_TIEBREAKER_OUT_OF_RANGE']);
    const rows = await getPrisma().contestEntrySlot.findMany({ where: { contestEntryId: expectDefined(golf.entries[0]).entry.id }, select: { tiebreakerValue: true } });
    expect(rows).toEqual([{ tiebreakerValue: null }]);
  });

  it('refuses a guess on a contest with no tiebreaker with 409 CONTEST_TIEBREAKER_NOT_TAKEN', async () => {
    const golf = await golfContest({ tiebreaker: false });

    const refused = await golf.guess(0, -10);

    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([409, 'CONTEST_TIEBREAKER_NOT_TAKEN']);
  });
});

describe('a root admin re-settles a golf contest whose result changed (#2682, 18.B)', () => {
  it('places the entries again on the corrected scores and writes the squads\' finishes again', async () => {
    const golf = await golfContest();
    await golf.moveSlot(SeasonSlotStatus.IN_PROGRESS);
    // Golfers 0 and 3 total -9; golfers 2 and 1 total -6. The first and third entries share first.
    await golf.scoreField([-10, -4, -2, 1]);
    await golf.moveSlot(SeasonSlotStatus.COMPLETED);
    expect(await golf.places()).toEqual([[-9, 1, 'T1'], [-6, 3, '3'], [-9, 1, 'T1']]);
    const finishes = () => getPrisma().contestSquadFinish.findMany({ where: { contestId: golf.contest.id }, select: { squadId: true, place: true, tiedCount: true } });
    const squadOf = (index: number) => expectDefined(golf.entries[index]).squad.id;
    expect(await finishes()).toEqual(expect.arrayContaining([
      { squadId: squadOf(0), place: 1, tiedCount: 2 }, { squadId: squadOf(2), place: 1, tiedCount: 2 }, { squadId: squadOf(1), place: 3, tiedCount: 1 },
    ]));

    expect(await savedSlot(golf.contest.id)).toEqual([{ tiebreakerActual: -10, countedGameCount: null }]);

    // The feed corrects golfer 3 to +9 and golfer 0, the winner, to -11 after settlement: golfers 0
    // and 3 now total -2. The saved winning score waits for the Re-settle, which saves -11.
    await golf.scoreField([-11, -4, -2, 9]);
    expect(await savedSlot(golf.contest.id)).toEqual([{ tiebreakerActual: -10, countedGameCount: null }]);
    await golf.resettle();

    expect(await golf.places()).toEqual([[-2, 2, 'T2'], [-6, 1, '1'], [-2, 2, 'T2']]);
    expect(await savedSlot(golf.contest.id)).toEqual([{ tiebreakerActual: -11, countedGameCount: null }]);
    expect(await finishes()).toHaveLength(3);
    expect(await finishes()).toEqual(expect.arrayContaining([
      { squadId: squadOf(1), place: 1, tiedCount: 1 }, { squadId: squadOf(0), place: 2, tiedCount: 2 }, { squadId: squadOf(2), place: 2, tiedCount: 2 },
    ]));
    const contest = await getPrisma().contest.findUniqueOrThrow({ where: { id: golf.contest.id }, select: { status: true, resettledAt: true } });
    expect(contest.status).toBe(ContestStatus.COMPLETED);
    expect(contest.resettledAt).toBeInstanceOf(Date);
  });

  it('moves the open cup\'s points for each team with the replaced finishes, read through the cup routes', async () => {
    const golf = await golfContest({ countsInCups: true });
    const prisma = getPrisma();
    // A plan with cup standings, so the league's members can read the cup.
    await prisma.league.update({ where: { id: golf.contest.leagueId }, data: { plan: LeaguePlan.PREMIUM } });
    await golf.moveSlot(SeasonSlotStatus.IN_PROGRESS);
    // Golfers 0 and 3 total -9; golfers 2 and 1 total -6. The first and third teams share first.
    await golf.scoreField([-10, -4, -2, 1]);
    await golf.moveSlot(SeasonSlotStatus.COMPLETED);
    const { sportLeagueId } = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: golf.contest.sportLeagueSeasonId }, select: { sportLeagueId: true } });
    const cup = await eachCallAsWriteRoute(integrationOwners().cups.cups, ['ensure']).ensure({
      leagueId: golf.contest.leagueId, sportLeagueId, sportLeagueSeasonId: golf.contest.sportLeagueSeasonId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma),
    });
    /** Each team's place in the contest and points in the open cup, from the squad points route, in entry order. */
    const cupPoints = async () => Promise.all(golf.entries.map(async ({ squad, headers }) => {
      const answer = await getApp().inject({ method: 'GET', url: `/api/v1/leagues/${golf.contest.leagueId}/cups/${cup.id}/squads/${squad.id}`, headers });
      expect([answer.statusCode, answer.statusCode === 200 ? '' : answer.body]).toEqual([200, '']);
      const { squadPoints } = answer.json<{ squadPoints: { points: number; contests: { contestId: string; displayPlace: string | null; points: number }[] } }>();
      const counted = expectDefined(squadPoints.contests.find((row) => row.contestId === golf.contest.id));
      expect(squadPoints.points).toBe(counted.points);
      return { displayPlace: counted.displayPlace, points: counted.points };
    }));
    const before = await cupPoints();
    expect(before.map((row) => row.displayPlace)).toEqual(['T1', '3', 'T1']);
    expect(expectDefined(before[0]).points).toBeGreaterThan(expectDefined(before[1]).points);

    // The feed corrects golfer 3 to +9 after settlement: the second team now wins alone.
    await golf.scoreField([-10, -4, -2, 9]);
    await golf.resettle();

    const after = await cupPoints();
    expect(after.map((row) => row.displayPlace)).toEqual(['T2', '1', 'T2']);
    expect(expectDefined(after[1]).points).toBeGreaterThan(expectDefined(before[1]).points);
    expect(expectDefined(after[0]).points).toBeLessThan(expectDefined(before[0]).points);
    expect(expectDefined(after[1]).points).toBeGreaterThan(expectDefined(after[0]).points);
    await expect(prisma.cup.findUniqueOrThrow({ where: { id: cup.id }, select: { status: true } })).resolves.toEqual({ status: CupStatus.OPEN });
  });

  it('leaves a crowned cup that counts the contest as crowned, and raises one CUP_CHANGED_AFTER_CROWNING warning for the cup', async () => {
    const golf = await golfContest({ countsInCups: true });
    await golf.moveSlot(SeasonSlotStatus.IN_PROGRESS);
    await golf.scoreField([-10, -4, -2, 1]);
    await golf.moveSlot(SeasonSlotStatus.COMPLETED);
    // The league's Season Cup counted the contest and was crowned on its first settlement.
    const prisma = getPrisma();
    const { sportLeagueId } = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: golf.contest.sportLeagueSeasonId }, select: { sportLeagueId: true } });
    const cups = eachCallAsWriteRoute(integrationOwners().cups.cups, ['ensure']);
    const cup = await cups.ensure({ leagueId: golf.contest.leagueId, sportLeagueId, sportLeagueSeasonId: golf.contest.sportLeagueSeasonId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma) });
    const winner = expectDefined(golf.entries[0]).squad.id;
    // The places it settled on, which a crowning saves with the cup.
    const finishes = await prisma.contestSquadFinish.findMany({ where: { contestId: golf.contest.id }, select: { squadId: true, place: true, tiedCount: true, rankedEntryCount: true } });
    expect(finishes.map((finish) => finish.place).sort((left, right) => left - right)).toEqual([1, 1, 3]);
    const crownedContest = {
      contestId: golf.contest.id, contestName: golf.contest.name, contestType: ContestType.TIERED, firstEventStartsAt: new Date(), endedAt: new Date(),
      rankedEntryCount: expectDefined(finishes[0]).rankedEntryCount, finishes: finishes.map((finish) => ({ squadId: finish.squadId, place: finish.place, tiedCount: finish.tiedCount, points: pointsOf(STANDARD_PROFILE, finish) })),
    };
    await cups.crown(cup.id, {
      crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, championshipYear: golf.contest.championshipYear, sportLeagueName: FIXTURE_TOUR_NAME, contests: [crownedContest],
      standings: golf.entries.map(({ squad }) => ({ cupId: cup.id, squadId: squad.id, position: squad.id === winner ? 1 : 2, displayPosition: squad.id === winner ? '1' : '2', points: 10, wins: 1, podiums: 1, contestsCounted: 1, trophy: null })),
    });
    const crownedStandings = () => prisma.cupStanding.findMany({ where: { cupId: cup.id }, select: { squadId: true, position: true, points: true } });
    const before = await crownedStandings();

    await golf.scoreField([-10, -4, -2, 9]);
    await golf.resettle();

    expect(await crownedStandings()).toEqual(before);
    await expect(prisma.cup.findUniqueOrThrow({ where: { id: cup.id }, select: { status: true } })).resolves.toEqual({ status: CupStatus.CROWNED });
    await expect(prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING, cupId: cup.id },
      select: { status: true },
    })).resolves.toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);
  });
});
