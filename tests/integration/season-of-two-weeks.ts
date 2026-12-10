/**
 * A season played as one event over two weeks (ONE_EVENT grouping), each week its own Season slot
 * with two games, for the tests of a week being its covered slot (18.A0) and settling when its slot
 * completes (18.A). An OPEN straight-up pick'em contest covers both weeks, with one entry.
 */
import { PrismaBracketSeatRepository } from '../../packages/core-api/src/adapters/prisma-bracket-seat-repository';
import { PrismaPollRankReader } from '../../packages/core-api/src/adapters/prisma-poll-rank-reader';
import { randomUUID } from 'node:crypto';
import {
  BackgroundJobStatus,
  BackgroundJobType,
  ContestStatus,
  ContestType,
  SeasonSlotStatus,
  PickEmMode,
  Sport,
  SportEventStatus,
  contestEntrySlotStatus,
  entrySlotIdsOf,
  matchPlaceOf,
} from '@poolmaster/shared/domain';
import {
  PrismaContestConfigurationRepository,
  PrismaContestEntryRepository,
  PrismaContestEntryRoundMatchPredictionRepository,
  PrismaContestRepository,
  PrismaParticipantRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSquadMembershipRepository,
} from '../../packages/core-api/src/adapters';
import { PredictionService } from '../../packages/core-api/src/modules/selections/prediction-service';
import { ResettleSlotContestsJobPayloadSchema } from '../../packages/core-api/src/modules/events/slot-resettle-job-requests';
import { expectDefined } from '../support/expect-defined';
import { expect } from '@jest/globals';
import { createTestUser, drainBackgroundJobs, getApp, getAppPrisma, getPrisma, integrationSyncFindings } from './helpers';
import { DAY, seedLeagueWithTeams } from './list-route-seeds';
import { testDomainEvents } from '../support/domain-events';
import { AWAY_SIDE, HOME_SIDE } from '../support/match-sides';
import { createMatchRow, rowSideTeam, singleGameResult } from '../support/match-rows';
import { createMatchResultService } from '../../packages/core-api/src/modules/events/wiring';
import { contestOnEvents, contestTemplateId } from '../support/contest-rows';
import { createEventOnRoundSlots, fixtureSeasonId } from '../support/event-edition';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { sportPlay } from '../support/sport-play';
import { sportRowKeys } from '../support/sport-rows';
import { applySlotTiebreakerRule } from './slot-tiebreakers';
import { templateScoringConfigurationId } from '../support/scoring-configuration';
import { newRulesConfigurationId } from '../support/rules-configuration';

const HOUR = 60 * 60 * 1000;
export const GAMES_PER_WEEK = 2;

export function predictionService() {
  const prisma = getPrisma();
  return new PredictionService({
    seats: new PrismaBracketSeatRepository(prisma),
    polls: new PrismaPollRankReader(prisma),
    domainEvents: testDomainEvents(),
    contests: new PrismaContestRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    entries: new PrismaContestEntryRepository(prisma),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    predictions: new PrismaContestEntryRoundMatchPredictionRepository(prisma),
  });
}

/**
 * An NFL regular season played as one event over two weeks, each its own Season slot with two
 * games, a week apart and both still to kick off; an OPEN straight-up pick'em contest covering
 * both weeks, and one entry with a row for each week.
 */
export async function seedSeasonOfTwoWeeks() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const seasonStart = new Date(Date.now() + 30 * DAY);
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.upsert({
    where: { sportId_name: { sportId: sport.id, name: 'NFL' } },
    create: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: 'NFL' },
    update: {},
  });
  // The one event plays both weeks: a Season slot each, in play order, of the NFL's own seeded
  // week definitions, so the seed adds no definition to the league that outlives the test; its
  // dates and its round in each week are worked out from the weeks'.
  const weekStartOf = (index: number) => new Date(seasonStart.getTime() + index * 7 * DAY);
  const { event, eventSlotIds } = await createEventOnRoundSlots(prisma, {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, seasonStart.getUTCFullYear()),
    name: `Regular Season ${suffix}`,
    status: SportEventStatus.SCHEDULED,
  }, [
    { slotKind: 'WEEK', weekNumber: 1, key: 'WEEK_1', name: 'Week 1', startsAt: weekStartOf(0) },
    { slotKind: 'WEEK', weekNumber: 2, key: 'WEEK_2', name: 'Week 2', startsAt: weekStartOf(1) },
  ]);
  const weeks = [];
  for (const [index, sportEventSlotId] of eventSlotIds.entries()) {
    const weekStart = weekStartOf(index);
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, sportEventSlotId } });
    const games = [];
    for (let matchNumber = 1; matchNumber <= GAMES_PER_WEEK; matchNumber += 1) {
      const team = async (side: string) => {
        const participant = await prisma.participant.create({ data: { sportLeagueId: sportLeague.id, name: `${side} ${suffix} ${String(index + 1)}-${String(matchNumber)}`, participantType: 'TEAM' } });
        return prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } });
      };
      const [home, away] = await Promise.all([team('Home'), team('Away')]);
      games.push(await createMatchRow(prisma, {
        sportEventId: event.id,
        sportEventRoundId: round.id,
        sportEventSlotId,
        matchNumber,
        // The away team on side 1 and the home team on side 2, as the sync writes them.
        teams: [away.id, home.id],
        isNeutralSite: false,
        scheduledDate: new Date(weekStart.getTime() + (matchNumber - 1) * HOUR),
      }));
    }
    weeks.push({ games });
  }
  // Each week's last kickoff is its tiebreaker game, as the rule names it (#2048).
  await applySlotTiebreakerRule(event.id);

  const seeded = await seedLeagueWithTeams(1);
  const squad = expectDefined(seeded.squads[0]);
  const created = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [event.id])),
      name: `Season weeks ${suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.PICK_EM,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, created.id)),
      contestId: created.id,
      templateId: await contestTemplateId(prisma, created.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP }),
    },
  });
  const contest = expectDefined(await new PrismaContestRepository(prisma).findById(created.id));
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: { create: entrySlotIdsOf(contest).map((contestSeasonSlotId) => ({ contestSeasonSlotId })) } },
  });
  const owner = await prisma.squadMembership.findFirstOrThrow({ where: { squadId: squad.id } });
  const [week1Slot, week2Slot] = contest.coveredSlots;
  const weekInput = (slot: typeof week1Slot) => ({ contestId: contest.id, entryId: entry.id, contestSeasonSlotId: expectDefined(slot).contestSeasonSlotId, actorUserId: owner.userId });
  /** Each week's status on the entry's own row for it. */
  const statuses = async () => {
    const stored = expectDefined(await new PrismaContestEntryRepository(prisma).findByIdWithSquad(entry.id));
    return contest.coveredSlots.map((slot) => contestEntrySlotStatus(stored, slot.contestSeasonSlotId));
  };
  return { event, contest, entry, commissioner: seeded.commissioner, week1: { input: weekInput(week1Slot), ...expectDefined(weeks[0]) }, week2: { input: weekInput(week2Slot), ...expectDefined(weeks[1]) }, statuses };
}

/** Home on every game of the week. */
export function homePicks(games: readonly Awaited<ReturnType<typeof createMatchRow>>[]) {
  return games.map((game) => ({ sportEventRoundMatchId: game.id, sportEventParticipantId: expectDefined(rowSideTeam(game, HOME_SIDE) ?? undefined), fedSeasonSeatId: null, confidence: null }));
}

/** Every game of `gameIds` played, the home team winning 20-17. */
export async function playGames(sportEventId: string, gameIds: readonly string[], completedAt = new Date()) {
  const matches = new PrismaSportEventRoundMatchRepository(getAppPrisma());
  const games = (await matches.findBySportEvent(sportEventId)).filter((game) => gameIds.includes(game.id));
  for (const game of games) {
    // poolmaster-allow-query-in-loop: a test week's two games
    await matches.applyResult({ result: singleGameResult(game, { winnerSideNumber: HOME_SIDE, scores: [17, 20], completedAt }), sideFills: [], standings: [] });
  }
}

/**
 * The season with the entry's home picks submitted for both weeks and every game played, home
 * winning each, each game final at `completedAt`.
 */
export async function seasonPlayed(completedAt = new Date()) {
  const season = await seedSeasonOfTwoWeeks();
  const service = predictionService();
  for (const week of [season.week1, season.week2]) {
    // poolmaster-allow-query-in-loop: two weeks
    await service.saveGamePicks({ ...week.input, picks: homePicks(week.games), tiebreakerValue: 37 });
    // poolmaster-allow-query-in-loop: two weeks
    await service.submitGamePicks(week.input);
  }
  await playGames(season.event.id, [...season.week1.games, ...season.week2.games].map((game) => game.id), completedAt);
  const admin = await createTestUser({ displayName: 'Settle By Slot Admin', isRootAdmin: true });
  /** A root admin completes one week's Season slot, and its follow-up jobs run. */
  const completeWeek = async (week: typeof season.week1) => {
    const covered = expectDefined(season.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === week.input.contestSeasonSlotId));
    const res = await getApp().inject({
      method: 'POST',
      url: `/api/v1/events/${season.event.id}/slots/${covered.seasonSlotId}/status`,
      headers: admin.headers,
      payload: { toStatus: SeasonSlotStatus.COMPLETED },
    });
    expect(res.statusCode).toBe(200);
    await drainBackgroundJobs();
  };
  const settled = async () => {
    const prisma = getPrisma();
    const [slotStandings, totals, contest, event] = await Promise.all([
      prisma.contestEntrySlotStanding.findMany({ where: { contestId: season.contest.id }, select: { contestSeasonSlotId: true, totalScore: true, position: true } }),
      prisma.contestEntryStanding.findMany({ where: { contestId: season.contest.id }, select: { totalScore: true, position: true } }),
      prisma.contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { status: true } }),
      prisma.sportEvent.findUniqueOrThrow({ where: { id: season.event.id }, select: { status: true } }),
    ]);
    return { slotStandings, totals, contestStatus: contest.status, eventStatus: event.status };
  };
  return { ...season, completeWeek, settled };
}


/** The app's Match result writer, as the sync's game scores and a root admin's test results reach it. */
export function matchResults() {
  return createMatchResultService(getAppPrisma(), testDomainEvents(), integrationSyncFindings());
}

/** Both weeks of the season completed through the root admin's slot status, and every job that followed run. */
export async function seasonSettled() {
  const season = await seasonPlayed();
  await season.completeWeek(season.week1);
  await season.completeWeek(season.week2);
  expect((await season.settled()).contestStatus).toBe(ContestStatus.COMPLETED);
  return season;
}

/**
 * The settled season with week 1's first game corrected and re-settled by a root admin, every job
 * run, the close job's first look, ten minutes on, included.
 */
/**
 * The correction's automatic Re-settle (#3060) half an hour on, as the clock would have it: its
 * waiting job made due now and asked for as of now, so the contests it settles count as since.
 */
export async function automaticResettleDueNow(): Promise<void> {
  const prisma = getPrisma();
  const dueNow = new Date();
  const job = await prisma.backgroundJob.findFirstOrThrow({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED }, select: { id: true, payload: true } });
  await prisma.backgroundJob.update({ where: { id: job.id }, data: { runAt: dueNow, payload: { ...ResettleSlotContestsJobPayloadSchema.parse(job.payload), requestedAt: dueNow.toISOString() } } });
}

/**
 * Both weeks settled, then week 1's first game corrected so the away team won, and the slot
 * re-settled by itself (#3060): its jobs run, the close job's first look made due now too.
 */
export async function seasonResettled() {
  const season = await seasonSettled();
  const game = expectDefined((await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(season.event.id)).find((match) => match.id === season.week1.games[0]?.id));
  await matchResults().recordResult(season.event.id, matchPlaceOf(game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 24 }, { sideNumber: HOME_SIDE, score: 20 }] });
  await drainBackgroundJobs();
  await createTestUser({ displayName: 'Re-settle Twice Admin', isRootAdmin: true });
  await automaticResettleDueNow();
  await drainBackgroundJobs();
  await getPrisma().backgroundJob.updateMany({ where: { type: BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS, status: BackgroundJobStatus.QUEUED }, data: { runAt: new Date() } });
  await drainBackgroundJobs();
  return season;
}
