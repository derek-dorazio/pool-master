/**
 * A day-only start that moves a timed Game to another day (#3694, epic #3074 §2c): the lock job
 * (`refreshEventLocks`) gives the Game, its slot and the contest on it the day-only lock, whether
 * the start moved earlier or later, since a timed lock outside the new day belongs to a start that
 * no longer holds. A day-only start on the same day only drops the time, so the timed lock stays.
 * The feed's write is made as the sync makes it (the Match's and Game 1's kickoff and precision),
 * and the job then runs as the write would queue it.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { ContestStatus, ContestType, LockSource, lockOf, lockStartOf, lockTimeOf, PickEmMode, SportEventStatus, StartPrecision, type LockTime } from '@poolmaster/shared/domain';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { cleanupTestData, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { refreshEventLocks } from '../event-locks';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A Sunday week far ahead, so no lock has passed: its first kickoff, and the five-minute lead's lock before it. */
const WEEK = new Date('2099-10-04T17:00:00.000Z');
const WEEK_LOCK = new Date(WEEK.getTime() - 5 * MINUTE);

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** A football week of two timed games, locked by the job, with an open pick'em pool on it. */
async function timedWeek() {
  const prisma = getPrisma();
  const week = await seedFootballWeek({ games: 2, startDate: WEEK, status: SportEventStatus.SCHEDULED });
  await refreshEventLocks([week.event.id], new Date());
  const seeded = await seedLeagueWithTeams(2);
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [week.event.id])), name: `Day only ${randomUUID().slice(0, 8)}`, status: ContestStatus.OPEN, contestType: ContestType.PICK_EM },
  });
  await prisma.contestConfiguration.create({
    data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }) },
  });
  const [slot] = await prisma.sportEventSlot.findMany({ where: { sportEventId: week.event.id, seasonSlot: { startsAt: { not: null } } }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  const [first] = await prisma.sportEventRoundMatchGame.findMany({ where: { sportEventId: week.event.id, scheduledDate: { not: null } }, select: { id: true, sportEventRoundMatchId: true }, orderBy: { scheduledDate: 'asc' } });
  const league = await prisma.sportLeague.findUniqueOrThrow({ where: { id: week.event.sportLeagueId }, select: { timeZone: true, platformLockProfile: { select: { leadMinutes: true, fallbackDaysBefore: true, fallbackMinuteOfDay: true } } } });
  /** The lock a start stated as this day only gives under the league's profile, as the rule works it out. */
  const dayOnlyLock = (day: Date): LockTime => lockOf(lockTimeOf(lockStartOf({ at: day, precision: StartPrecision.DATE }), league.platformLockProfile, league.timeZone));
  /** The feed stating the first game's start as a day only: its Match and Game 1, as the sync writes them; then the job the write queues. */
  const feedStatesDayOnly = async (day: Date) => {
    await prisma.sportEventRoundMatch.update({ where: { id: first.sportEventRoundMatchId }, data: { scheduledDate: day, scheduledDatePrecision: StartPrecision.DATE } });
    await prisma.sportEventRoundMatchGame.update({ where: { id: first.id }, data: { scheduledDate: day, scheduledDatePrecision: StartPrecision.DATE } });
    await refreshEventLocks([week.event.id], new Date());
  };
  const contestLocksAt = async () => {
    const read = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}`, headers: seeded.commissioner.headers });
    expect(read.statusCode).toBe(200);
    return read.json<{ contest: { locksAt: string | null } }>().contest.locksAt;
  };
  return { seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId, gameId: first.id, dayOnlyLock, feedStatesDayOnly, contestLocksAt };
}

const slotLock = (seasonSlotId: string) => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { locksAt: true, lockSource: true } });
const gameLock = (gameId: string) => getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { locksAt: true, lockSource: true } });

describe('a day-only start that moves a timed Game to another day (#3694)', () => {
  it('moves the Game\'s, its slot\'s and the contest\'s lock to the earlier day\'s lock, so no pick stays open once play can begin', async () => {
    const week = await timedWeek();
    expect(await slotLock(week.seasonSlotId)).toEqual({ locksAt: WEEK_LOCK, lockSource: LockSource.START_TIME });

    const friday = new Date(WEEK.getTime() - 2 * DAY);
    friday.setUTCHours(0, 0, 0, 0);
    await week.feedStatesDayOnly(friday);

    const fridayLock = week.dayOnlyLock(friday);
    expect(fridayLock.locksAt.getTime()).toBeLessThan(WEEK_LOCK.getTime());
    expect(await gameLock(week.gameId)).toEqual(fridayLock);
    expect(await slotLock(week.seasonSlotId)).toEqual(fridayLock);
    expect(await week.contestLocksAt()).toBe(fridayLock.locksAt.toISOString());
  });

  it('moves the Game\'s lock to the later day\'s lock, and its slot and the contest follow the earliest Game, now the other timed one', async () => {
    const week = await timedWeek();
    const tuesday = new Date(WEEK.getTime() + 2 * DAY);
    tuesday.setUTCHours(0, 0, 0, 0);
    await week.feedStatesDayOnly(tuesday);

    const tuesdayLock = week.dayOnlyLock(tuesday);
    expect(await gameLock(week.gameId)).toEqual(tuesdayLock);
    // The week's second game still kicks off an hour after the first's old time, and is now the earliest.
    const secondLock = new Date(WEEK_LOCK.getTime() + 60 * MINUTE);
    expect(await slotLock(week.seasonSlotId)).toEqual({ locksAt: secondLock, lockSource: LockSource.START_TIME });
    expect(await week.contestLocksAt()).toBe(secondLock.toISOString());
  });

  it('keeps the timed lock when the feed states the same day only, dropping the time: the time is missing, not moved', async () => {
    const week = await timedWeek();
    const sunday = new Date(WEEK);
    sunday.setUTCHours(0, 0, 0, 0);
    await week.feedStatesDayOnly(sunday);

    expect(await gameLock(week.gameId)).toEqual({ locksAt: WEEK_LOCK, lockSource: LockSource.START_TIME });
    expect(await slotLock(week.seasonSlotId)).toEqual({ locksAt: WEEK_LOCK, lockSource: LockSource.START_TIME });
    expect(await week.contestLocksAt()).toBe(WEEK_LOCK.toISOString());
  });
});
