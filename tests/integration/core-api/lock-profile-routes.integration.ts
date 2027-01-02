/**
 * The root admin's lock profiles (#3077, #3080) and a sport league's pick of one, through the app
 * against real Postgres: the list parsed with its DTO, root admin only; a new profile answering
 * what it moves, then working out the locks of its league's unfinished events by job, by the one
 * lock rule (a hand-set lock stands unless the new profile makes its start's lock earlier).
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { BackgroundJobStatus, BackgroundJobType, ContestStatus, ContestType, LockSource, PickEmMode, SportEventStatus } from '@poolmaster/shared/domain';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { zPlatformLockProfileListResponse, zUpdateSportLeagueResponse } from '@poolmaster/contract/sdk/schemas';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getPrisma, holdingBackgroundJobs, runningEveryBackgroundJob, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { get, okBody, seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { refreshEventLocks } from '../event-locks';
import { whileTableRefuses } from '../refused-writes';
import { expectConstantQueries } from '../query-scaling';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A week far ahead, so no lock has passed: its first kickoff. */
const WEEK = new Date('2099-10-04T17:00:00.000Z');
/** The two-hour lead of the test's profile: its lock for the week's first kickoff. */
const TWO_HOUR_LOCK = new Date(WEEK.getTime() - 2 * HOUR);

const made = { platformLockProfileIds: new Set<string>() };
/** The NFL's lock profile before a test moved it, put back after each test. */
let nflProfileBefore: { sportLeagueId: string; platformLockProfileId: string } | null = null;

beforeAll(() => setupIntegrationTests());
afterEach(async () => {
  if (nflProfileBefore !== null) await getPrisma().sportLeague.update({ where: { id: nflProfileBefore.sportLeagueId }, data: { platformLockProfileId: nflProfileBefore.platformLockProfileId } });
  nflProfileBefore = null;
});
afterAll(async () => {
  await cleanupTestData();
  await getPrisma().platformLockProfile.deleteMany({ where: { id: { in: [...made.platformLockProfileIds] } } });
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** A test lock profile closing `leadMinutes` before a timed start, which the seeded reference data test leaves out by its TEST_ code. */
async function lockProfile(label: string, leadMinutes: number): Promise<string> {
  const profile = await getPrisma().platformLockProfile.create({
    data: { code: `TEST_${label.toUpperCase().replaceAll(/[^A-Z0-9]+/g, '_')}`, description: 'A profile for this test.', leadMinutes, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 },
  });
  made.platformLockProfileIds.add(profile.id);
  return profile.id;
}

/** A football week of the NFL with two games, locked as the job locks it, with an open pick'em pool on it so a lock move tells someone. */
async function lockedWeek() {
  const prisma = getPrisma();
  const week = await seedFootballWeek({ games: 2, startDate: WEEK, status: SportEventStatus.SCHEDULED });
  await refreshEventLocks([week.event.id], new Date());
  const seeded = await seedLeagueWithTeams(2);
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [week.event.id])), name: `Lock ${randomUUID().slice(0, 8)}`, status: ContestStatus.OPEN, contestType: ContestType.PICK_EM },
  });
  await prisma.contestConfiguration.create({
    data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }) },
  });
  const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id: week.event.id }, select: { sportLeagueId: true, sportLeague: { select: { platformLockProfileId: true } } } });
  nflProfileBefore = { sportLeagueId: event.sportLeagueId, platformLockProfileId: event.sportLeague.platformLockProfileId };
  const [slot] = await prisma.sportEventSlot.findMany({ where: { sportEventId: week.event.id, seasonSlot: { startsAt: { not: null } } }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  const admin = await createTestUser({ isRootAdmin: true });
  return { week, contest, admin, sportLeagueId: event.sportLeagueId, seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId };
}

const slotLock = (seasonSlotId: string) => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { locksAt: true, lockSource: true } });
const lockMovedJobs = (contestId: string) => getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, payload: { path: ['contestId'], equals: contestId } } });
const waitingRefreshes = (sportEventId: string) => getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.REFRESH_EVENT_DERIVATIONS, status: BackgroundJobStatus.QUEUED, payload: { path: ['sportEventId'], equals: sportEventId } } });

function patchLeague(sportLeagueId: string, viewer: TestUserResult, platformLockProfileId: string) {
  return getApp().inject({ method: 'PATCH', url: `/api/v1/sport-leagues/${sportLeagueId}`, headers: viewer.headers, payload: { platformLockProfileId } });
}

/** A root admin sets the slot's lock by hand, as Upcoming starts' Adjust lock does. */
async function setSlotLockByHand(eventId: string, seasonSlotId: string, admin: TestUserResult, locksAt: Date) {
  const set = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${eventId}/slots/${seasonSlotId}/lock`, headers: admin.headers, payload: { locksAt: locksAt.toISOString() } });
  expect(set.statusCode).toBe(200);
}

describe('Contract verification (lock profiles)', () => {
  it('lists every lock profile by code with its numbers and league count, matching its DTO', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Lock Profile Lister', isRootAdmin: true });

    const body = okBody(await get('/api/v1/lock-profiles/', rootAdmin), zPlatformLockProfileListResponse);

    expect(body.platformLockProfiles.find((profile) => profile.code === 'STANDARD')).toMatchObject({ leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 720 });
    expect(body.platformLockProfiles.map((profile) => profile.code)).toEqual(body.platformLockProfiles.map((profile) => profile.code).sort());
    const counted = await getPrisma().sportLeague.count({ where: { platformLockProfile: { code: 'STANDARD' } } });
    expect(body.platformLockProfiles.find((profile) => profile.code === 'STANDARD')?.sportLeagueCount).toBe(counted);
  });

  it('refuses the lock profile list to a member who is not a root admin with 403', async () => {
    const member = await createTestUser({ displayName: 'Lock Profile Non Admin' });
    const listed = await get('/api/v1/lock-profiles/', member);

    expect([listed.statusCode, listed.json<ErrorEnvelope>().error.code]).toEqual([403, 'ROOT_ADMIN_ACCESS_REQUIRED']);
  });
});

describe('a sport league\'s new lock profile (#3080)', () => {
  it('refuses a lock profile that does not exist with 404 PLATFORM_LOCK_PROFILE_NOT_FOUND, keeping the one it had and queuing nothing', async () => {
    const { week, admin, sportLeagueId } = await lockedWeek();

    const unknown = await patchLeague(sportLeagueId, admin, randomUUID());

    expect([unknown.statusCode, unknown.json<ErrorEnvelope>().error.code]).toEqual([404, 'PLATFORM_LOCK_PROFILE_NOT_FOUND']);
    expect((await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { platformLockProfileId: true } })).platformLockProfileId).toBe(nflProfileBefore?.platformLockProfileId);
    expect(await waitingRefreshes(week.event.id)).toBe(0);
  });

  it('keeps neither the new lock profile nor its lock jobs when the league\'s switch, the save\'s second write, is refused, so one save of both lands whole or not at all (#3005)', async () => {
    const { week, admin, sportLeagueId } = await lockedWeek();
    const profile = await lockProfile('second write refused', 120);
    const before = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { platformLockProfileId: true, isActive: true } });

    // The save writes the league's details, then its switch: the database refuses the switch.
    const response = await whileTableRefuses(getPrisma(), 'sport_leagues', 'UPDATE', () => getApp().inject({
      method: 'PATCH', url: `/api/v1/sport-leagues/${sportLeagueId}`, headers: admin.headers, payload: { platformLockProfileId: profile, isActive: !before.isActive },
    }), 'NEW.is_active IS DISTINCT FROM OLD.is_active');

    expect(response.statusCode).toBe(500);
    await expect(getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { platformLockProfileId: true, isActive: true } })).resolves.toEqual(before);
    expect(await waitingRefreshes(week.event.id)).toBe(0);
  });

  it('leaves a hand-set lock that the new profile\'s start lock is still later than: the answer counts the event and no hand-set lock, its job moves the Games\' locks and the admin\'s slot lock stands', async () => {
    const { week, admin, sportLeagueId, seasonSlotId } = await lockedWeek();
    const handSet = new Date(WEEK.getTime() - 3 * HOUR);
    await setSlotLockByHand(week.event.id, seasonSlotId, admin, handSet);
    const twoHours = await lockProfile(`Two hours ${randomUUID().slice(0, 8)}`, 120);
    // The jobs the set-up queued run first, so no runner is still at work when the save's job is queued.
    await drainBackgroundJobs();

    // The save, then its jobs, with no runner free to claim them in between.
    const { changed, waiting } = await runningEveryBackgroundJob(async () => {
      const saved = await patchLeague(sportLeagueId, admin, twoHours);
      return { changed: saved, waiting: await waitingRefreshes(week.event.id) };
    });

    const body = okBody(changed, zUpdateSportLeagueResponse);
    expect((await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { platformLockProfileId: true } })).platformLockProfileId).toBe(twoHours);
    expect(body.lockProfileChange).toEqual({ events: 1, adminLocksMovedEarlier: 0 });
    expect(waiting).toBe(1);
    expect(await slotLock(seasonSlotId)).toEqual({ locksAt: handSet, lockSource: LockSource.ADMIN });
    const games = await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId: week.event.id, scheduledDate: { not: null } }, select: { locksAt: true }, orderBy: { scheduledDate: 'asc' } });
    expect(games[0].locksAt).toEqual(TWO_HOUR_LOCK);
  });

  it('[late-data] lets the new profile\'s earlier start lock take over a hand-set lock: the answer counts it, its job writes the start\'s lock as a fed lock, and members are told of the new close once', async () => {
    const { week, contest, admin, sportLeagueId, seasonSlotId } = await lockedWeek();
    await setSlotLockByHand(week.event.id, seasonSlotId, admin, new Date(WEEK.getTime() - HOUR));
    const toldByHand = await lockMovedJobs(contest.id);
    const twoHours = await lockProfile(`Earlier ${randomUUID().slice(0, 8)}`, 120);
    await drainBackgroundJobs();

    const changed = await runningEveryBackgroundJob(() => patchLeague(sportLeagueId, admin, twoHours));

    expect(okBody(changed, zUpdateSportLeagueResponse).lockProfileChange).toEqual({ events: 1, adminLocksMovedEarlier: 1 });
    expect(await slotLock(seasonSlotId)).toEqual({ locksAt: TWO_HOUR_LOCK, lockSource: LockSource.START_TIME });
    // The hand move was told when it was made; the profile's move of that close is told once more, by one job.
    expect(toldByHand).toBe(1);
    expect(await lockMovedJobs(contest.id)).toBe(toldByHand + 1);
  });

  it('[run-twice] a second save of a new profile while the first one\'s jobs wait queues nothing new, and a save naming the profile the league has answers no change', async () => {
    const { week, admin, sportLeagueId } = await lockedWeek();
    const twoHours = await lockProfile(`Twice ${randomUUID().slice(0, 8)}`, 120);
    const oneHour = await lockProfile(`Once more ${randomUUID().slice(0, 8)}`, 60);

    const { again, same } = await holdingBackgroundJobs(async () => {
      expect((await patchLeague(sportLeagueId, admin, twoHours)).statusCode).toBe(200);
      // Another new profile while the first change's job waits: the same event's job is joined.
      const again = okBody(await patchLeague(sportLeagueId, admin, oneHour), zUpdateSportLeagueResponse);
      const same = okBody(await patchLeague(sportLeagueId, admin, oneHour), zUpdateSportLeagueResponse);
      return { again, same };
    });

    expect(again.lockProfileChange).toEqual({ events: 1, adminLocksMovedEarlier: 0 });
    expect(same.lockProfileChange).toBeNull();
    expect(await waitingRefreshes(week.event.id)).toBe(1);
  });
});

/** The profiles the last scaling seed made, removed before the next seeds its own. */
const lastSeed = { platformLockProfileIds: [] as string[] };

/** `rows` test lock profiles, and a root admin to list them. */
async function seedLockProfiles(rows: number) {
  const prisma = getPrisma();
  await prisma.platformLockProfile.deleteMany({ where: { id: { in: lastSeed.platformLockProfileIds } } });
  lastSeed.platformLockProfileIds = [];
  const prefix = `Scaling ${randomUUID().slice(0, 8)}`;
  for (let index = 0; index < rows; index++) lastSeed.platformLockProfileIds.push(await lockProfile(`${prefix} ${index}`, 5 + index));
  return { rootAdmin: await createTestUser({ displayName: `Scaling Lock ${prefix}`, isRootAdmin: true }) };
}

describe('the lock profile list costs the same statements for 2 profiles as for 20', () => {
  it('GET the lock profiles, each with its league count: the same statements for 2 as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/lock-profiles/',
      seed: (rows) => seedLockProfiles(rows),
      call: ({ rootAdmin }) => get('/api/v1/lock-profiles/', rootAdmin),
      rowsShown: (response) => okBody(response, zPlatformLockProfileListResponse).platformLockProfiles.filter((profile) => profile.code.startsWith('TEST_SCALING_')).length,
    });
  });
});
