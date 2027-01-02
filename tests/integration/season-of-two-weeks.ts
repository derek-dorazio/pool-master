/**
 * A season played as one event over two weeks (ONE_EVENT grouping), each week its own Season slot
 * with two games, for the tests of a week being its covered slot (18.A0) and settling when its slot
 * completes (18.A). An OPEN straight-up pick'em contest covers both weeks, with one entry.
 */
import { calledVia, viaMemberRequest } from '../support/in-memory-background-jobs';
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
  type MatchPlace,
} from '@poolmaster/shared/domain';
import { buildPredictionService } from '../../packages/core-api/src/composition/services';
import { automaticResettlesDueNow } from '../support/automatic-resettle';
import { expectDefined } from '../support/expect-defined';
import { expect } from '@jest/globals';
import { createTestUser, drainBackgroundJobs, holdingBackgroundJobs, getApp, getAppPrisma, getPrisma, integrationSyncFindings, integrationAdapters, integrationContestService, integrationEventDerivations, viaRootAdminWriteRoute, viaMemberWriteRoute, viaJobUnit } from './helpers';
import { DAY, seedLeagueWithTeams } from './list-route-seeds';
import { testDomainEvents } from '../support/domain-events';
import { AWAY_SIDE, HOME_SIDE } from '../support/match-sides';
import { createMatchRow, rowSideTeam, singleGameResult } from '../support/match-rows';
import { passSlotKickoffs } from '../support/clock-passes';
import { createMatchResultService } from '../../packages/core-api/src/modules/events/wiring';
import { contestOnEvents, contestTemplateId } from '../support/contest-rows';
import { createEventOnRoundSlots, fixtureSeasonId } from '../support/event-edition';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { sportPlay } from '../support/sport-play';
import { sportRowKeys } from '../support/sport-rows';
import { applySlotTiebreakerRule } from './slot-tiebreakers';
import { templateScoringConfigurationId } from '../support/scoring-configuration';
import { newRulesConfigurationId } from '../support/rules-configuration';
import { ADMIN_SOURCE } from '../support/fed-facts';

const HOUR = 60 * 60 * 1000;
export const GAMES_PER_WEEK = 2;

/** The pick routes' service, as a member's request calls it (#3414). */
export function predictionService() {
  return calledVia(buildPredictionService(integrationAdapters(), {
    entryDetails: integrationContestService(),
    now: () => new Date(),
    domainEvents: testDomainEvents(),
  }), viaMemberRequest, { saveGamePicks: viaMemberWriteRoute, submitGamePicks: viaMemberWriteRoute, voidUnplayedGamePicks: viaJobUnit, reopenVoidedEntryWeeks: viaJobUnit });
}

/**
 * An NFL regular season played as one event over two weeks, each its own Season slot with two
 * games, a week apart and both still to kick off; an OPEN straight-up pick'em contest covering
 * both weeks, and one entry with a row for each week. With two teams, `rivalOf` answers the second's week.
 */
export async function seedSeasonOfTwoWeeks({ teams = 1 }: { teams?: 1 | 2 } = {}) {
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
        const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `${side} ${suffix} ${String(index + 1)}-${String(matchNumber)}`, participantType: 'TEAM' } });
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

  const seeded = await seedLeagueWithTeams(teams);
  const squad = expectDefined(seeded.squads[0]);
  const created = await createPickEmContest({ leagueId: seeded.league.id, sportEventId: event.id, name: `Season weeks ${suffix}`, status: ContestStatus.OPEN });
  const contest = expectDefined(await integrationAdapters(getAppPrisma()).contests.findWithDrawById(created.id));
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: { create: entrySlotIdsOf(contest).map((contestSeasonSlotId) => ({ contestSeasonSlotId })) } },
  });
  const owner = await prisma.squadMembership.findFirstOrThrow({ where: { squadId: squad.id } });
  const [week1Slot, week2Slot] = contest.coveredSlots;
  // The second team's entry, when the test asks for one: each week as the first's, under its own owner.
  const rivalSquad = seeded.squads.at(1);
  const rivalOwner = rivalSquad === undefined ? null : await prisma.squadMembership.findFirstOrThrow({ where: { squadId: rivalSquad.id } });
  const rivalEntry = rivalSquad === undefined ? null : await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: rivalSquad.id, entryNumber: 1, name: rivalSquad.name, slots: { create: entrySlotIdsOf(contest).map((contestSeasonSlotId) => ({ contestSeasonSlotId })) } },
  });
  const rivalOf = (week: { contestId: string; contestSeasonSlotId: string }) => (rivalEntry === null || rivalOwner === null ? null : { ...week, entryId: rivalEntry.id, actorUserId: rivalOwner.userId });
  const weekInput = (slot: typeof week1Slot) => ({ contestId: contest.id, entryId: entry.id, contestSeasonSlotId: expectDefined(slot).contestSeasonSlotId, actorUserId: owner.userId });
  /** Each week's status on the entry's own row for it. */
  const statuses = async () => {
    const stored = expectDefined(await integrationAdapters(getAppPrisma()).entriesWithSquads.findByIdWithSquad(entry.id));
    return contest.coveredSlots.map((slot) => contestEntrySlotStatus(stored, slot.contestSeasonSlotId));
  };
  return { event, contest, entry, commissioner: seeded.commissioner, rivalOf, week1: { input: weekInput(week1Slot), ...expectDefined(weeks[0]) }, week2: { input: weekInput(week2Slot), ...expectDefined(weeks[1]) }, statuses };
}

/**
 * A second contest on the season's event, of the same kind, in a league of its own: one entry with
 * home picks submitted for both weeks. What settling a slot with two contests needs.
 */
async function secondContestOn(season: Awaited<ReturnType<typeof seedSeasonOfTwoWeeks>>, name: string): Promise<{ id: string; name: string }> {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(1);
  const created = await createPickEmContest({ leagueId: seeded.league.id, sportEventId: season.event.id, name, status: ContestStatus.OPEN });
  const contest = expectDefined(await integrationAdapters(getAppPrisma()).contests.findWithDrawById(created.id));
  const squad = expectDefined(seeded.squads[0]);
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: { create: entrySlotIdsOf(contest).map((contestSeasonSlotId) => ({ contestSeasonSlotId })) } },
  });
  const { userId: actorUserId } = await prisma.squadMembership.findFirstOrThrow({ where: { squadId: squad.id } });
  for (const [index, week] of [season.week1, season.week2].entries()) {
    const input = { contestId: contest.id, entryId: entry.id, contestSeasonSlotId: expectDefined(contest.coveredSlots[index]).contestSeasonSlotId, actorUserId };
    await predictionService().saveGamePicks({ ...input, picks: homePicks(week.games), tiebreakerValue: 37 });
    await predictionService().submitGamePicks(input);
  }
  return { id: created.id, name };
}

/** A straight-up pick'em contest on the event's slots, with its configuration. */
async function createPickEmContest({ leagueId, sportEventId, name, status }: { leagueId: string; sportEventId: string; name: string; status: ContestStatus }) {
  const prisma = getPrisma();
  const created = await prisma.contest.create({
    data: {
      leagueId,
      ...(await contestOnEvents(prisma, [sportEventId])),
      name,
      status,
      contestType: ContestType.PICK_EM,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, created.id)),
      contestId: created.id,
      templateId: await contestTemplateId(prisma, created.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }),
    },
  });
  return created;
}

/** Home on every game of the week. */
export function homePicks(games: readonly Awaited<ReturnType<typeof createMatchRow>>[]) {
  return games.map((game) => ({ sportEventRoundMatchId: game.id, sportEventParticipantId: expectDefined(rowSideTeam(game, HOME_SIDE) ?? undefined), fedSeasonSeatId: null, confidence: null }));
}

/** Home on every game of the week but its first, which is picked away: one right pick fewer than `homePicks` while home wins them all, one more once the first is corrected to away. */
function withFirstGameAway(games: readonly Awaited<ReturnType<typeof createMatchRow>>[]) {
  return games.map((game, index) => ({ ...expectDefined(homePicks([game])[0]), ...(index === 0 && { sportEventParticipantId: expectDefined(rowSideTeam(game, AWAY_SIDE) ?? undefined) }) }));
}

/** Every game of `gameIds` played, the home team winning 20-17. */
export async function playGames(sportEventId: string, gameIds: readonly string[], completedAt = new Date()) {
  const matches = integrationAdapters(getAppPrisma()).sportEventRoundMatches;
  const games = (await matches.findResultsBySportEvent(sportEventId)).filter((game) => gameIds.includes(game.id));
  for (const game of games) {
    await matches.applyResults({ results: [singleGameResult(game, { winnerSideNumber: HOME_SIDE, scores: [17, 20], completedAt })], sideFills: [], standings: [] });
  }
}

/**
 * The season with the entry's home picks submitted for both weeks and every game played, home
 * winning each, each game final at `completedAt`. With two teams, the second picked week 1's first game
 * away and the rest home, so it finishes second until that game is corrected. With `secondContest`, a
 * contest of that name in another league covers the same weeks.
 */
export async function seasonPlayed(completedAt = new Date(), { teams = 1, secondContest }: { teams?: 1 | 2; secondContest?: string } = {}) {
  const season = await seedSeasonOfTwoWeeks({ teams });
  const service = predictionService();
  for (const week of [season.week1, season.week2]) {
    await service.saveGamePicks({ ...week.input, picks: homePicks(week.games), tiebreakerValue: 37 });
    await service.submitGamePicks(week.input);
    const rival = season.rivalOf(week.input);
    if (rival === null) continue;
    await service.saveGamePicks({ ...rival, picks: week === season.week1 ? withFirstGameAway(week.games) : homePicks(week.games), tiebreakerValue: 37 });
    await service.submitGamePicks(rival);
  }
  const second = secondContest === undefined ? null : await secondContestOn(season, secondContest);
  // The clock passes both weeks' kickoffs before their games are played, so each week locks and its
  // contest goes live before it settles (#3078); a lock the clock has not reached never goes live.
  for (const slot of season.contest.coveredSlots) {
    await passSlotKickoffs(getPrisma(), season.event.id, slot.seasonSlotId);
  }
  await playGames(season.event.id, [...season.week1.games, ...season.week2.games].map((game) => game.id), completedAt);
  const admin = await createTestUser({ displayName: 'Settle By Slot Admin', isRootAdmin: true });
  /** A root admin completes one week's Season slot, and its follow-up jobs run, or wait queued when `runJobs` is false. */
  const completeWeek = async (week: typeof season.week1, { runJobs = true }: { runJobs?: boolean } = {}) => {
    const covered = expectDefined(season.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === week.input.contestSeasonSlotId));
    const complete = () => getApp().inject({
      method: 'POST',
      url: `/api/v1/events/${season.event.id}/slots/${covered.seasonSlotId}/status`,
      headers: admin.headers,
      payload: { toStatus: SeasonSlotStatus.COMPLETED },
    });
    const res = await (runJobs ? complete() : holdingBackgroundJobs(complete));
    expect(res.statusCode).toBe(200);
    if (runJobs) await drainBackgroundJobs();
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
  return { ...season, second, completeWeek, settled };
}


/** The app's Match result writer, as the sync's game scores and a root admin's test results reach it. */
export function matchResults() {
  // A result as the feed's sync job records it; the rest as a root admin's routes call them (#3414).
  return calledVia(createMatchResultService(integrationAdapters(), testDomainEvents(), integrationSyncFindings(), integrationEventDerivations(), () => new Date()), viaRootAdminWriteRoute, { recordResults: viaJobUnit });
}

/**
 * A correction of one game of the completed season (#3060). The season is a test event, which no
 * provider syncs, so its results are the root admin's test data (#3278: the feed's write takes
 * results only while an event takes scores, and a test event's completed slots have no correction
 * window); the correction goes through the same result writer and raises the same re-settle.
 */
export async function correctResult(sportEventId: string, place: MatchPlace, result: { winnerSideNumber: number; sides: ReadonlyArray<{ sideNumber: number; score: number }> }) {
  const { id: gameId } = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({
    where: { sportEventId, gameNumber: 1, match: { matchNumber: place.matchNumber, sportEventRound: { roundNumber: place.roundNumber } } },
    select: { id: true },
  });
  // Each side's final as the root admin saves its line, the winner's first.
  const inOrder = [...result.sides].sort((a, b) => Number(b.sideNumber === result.winnerSideNumber) - Number(a.sideNumber === result.winnerSideNumber));
  for (const side of inOrder) await matchResults().saveSideLine(sportEventId, gameId, side.sideNumber, { final: { score: side.score, shootoutScore: null } }, ADMIN_SOURCE);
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
 * Both weeks settled, then week 1's first game corrected so the away team won, and the slot
 * re-settled by itself (#3060): its jobs run, the close job's first look made due now too.
 */
export async function seasonResettled() {
  const season = await seasonSettled();
  const game = expectDefined((await integrationAdapters(getAppPrisma()).sportEventRoundMatches.findResultsBySportEvent(season.event.id)).find((match) => match.id === season.week1.games[0]?.id));
  await correctResult(season.event.id, matchPlaceOf(game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 24 }, { sideNumber: HOME_SIDE, score: 20 }] });
  await drainBackgroundJobs();
  await createTestUser({ displayName: 'Re-settle Twice Admin', isRootAdmin: true });
  await automaticResettlesDueNow(getPrisma(), { sportEventId: season.event.id });
  await drainBackgroundJobs();
  await getPrisma().backgroundJob.updateMany({ where: { type: BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS, status: BackgroundJobStatus.QUEUED }, data: { runAt: new Date() } });
  await drainBackgroundJobs();
  return { ...season, game };
}
