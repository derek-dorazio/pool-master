/**
 * A root admin moving a Season slot's or a Game's lock by hand (#3080, epic #3074 §2d), over the
 * real routes and Postgres: the read answers what each move would do by the rule the move takes,
 * the move writes the lock and queues its lock-moved email, a clear goes back to the computed lock,
 * and the refresh and a hand move take turns behind the event's row lock.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { BackgroundJobType, ContestStatus, ContestType, LockSource, MatchStatus, PickEmMode, SportEventStatus, StartPrecision } from '@poolmaster/shared/domain';
import type { AdminLockOptionsResponse, LockMoveResponse } from '@poolmaster/shared/dto';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { cleanupTestData, createTestUser, getApp, getPrisma, holdingBackgroundJobs, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { linkUndatedSyncedSlot } from '../../support/test-slots';
import { refreshEventLocks } from '../event-locks';
import { holdSportEventLock, waitsBehind } from '../contest-lock';
import { recordStatements, statementCounts, expectCountsWithin } from '../statement-log';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A week far ahead, so no lock has passed: its first kickoff, and the five-minute lead's lock before it. */
const WEEK = new Date('2099-10-04T17:00:00.000Z');
const WEEK_LOCK = new Date(WEEK.getTime() - 5 * MINUTE);

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** A pick'em pool on the event, in a league of its own. */
async function poolOn(sportEventId: string, status: ContestStatus = ContestStatus.OPEN) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(2);
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [sportEventId])), name: `Lock ${randomUUID().slice(0, 8)}`, status, contestType: ContestType.PICK_EM },
  });
  await prisma.contestConfiguration.create({
    data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }) },
  });
  return contest;
}

/** A football week with two games, locked as the job locks it, with an open pick'em pool on it so a lock move tells someone. */
async function lockedWeek(startDate: Date = WEEK, options: { undatedRound?: boolean } = {}) {
  const prisma = getPrisma();
  const week = await seedFootballWeek({ games: 2, startDate, status: SportEventStatus.SCHEDULED, undatedRound: options.undatedRound });
  await refreshEventLocks([week.event.id], new Date());
  const contest = await poolOn(week.event.id);
  const [slot] = await prisma.sportEventSlot.findMany({ where: { sportEventId: week.event.id, seasonSlot: { startsAt: { not: null } } }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  const games = await prisma.sportEventRoundMatchGame.findMany({ where: { sportEventId: week.event.id, scheduledDate: { not: null } }, select: { id: true }, orderBy: { scheduledDate: 'asc' } });
  const admin = await createTestUser({ isRootAdmin: true });
  const seasonSlotId = slot.sportLeagueSeasonCompetitionSlotId;
  return { week, contest, admin, seasonSlotId, games: games.map(({ id }) => id), slotUrl: `/api/v1/events/${week.event.id}/slots/${seasonSlotId}/lock`, gameUrl: (gameId: string) => `/api/v1/events/${week.event.id}/games/${gameId}/lock` };
}

const slotLock = (seasonSlotId: string) => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { locksAt: true, lockSource: true } });
const gameLock = (gameId: string) => getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { locksAt: true, lockSource: true } });
/** An error answer's body. */
type ApiError = { error: { code: string } };
/** A request's headers with no JSON body to declare: a DELETE sends none. */
const noBody = ({ authorization }: Record<string, string>) => ({ authorization });
const lockMovedJobs = (contestId: string) => getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, payload: { path: ['contestId'], equals: contestId } } });
/** Whom the queued lock-moved emails of these contests tell: the contests a job was queued for, and their leagues, counted. */
async function toldByQueuedEmails(contestIds: string[]) {
  const prisma = getPrisma();
  const jobs = await prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, OR: contestIds.map((contestId) => ({ payload: { path: ['contestId'], equals: contestId } })) }, select: { payload: true } });
  const told = new Set(jobs.map(({ payload }) => (payload as { contestId: string }).contestId));
  const leagues = await prisma.contest.findMany({ where: { id: { in: [...told] } }, select: { leagueId: true }, distinct: ['leagueId'] });
  return { contests: told.size, leagues: leagues.length };
}

describe('root admin lock routes (#3080)', () => {
  it('answers how late a set may go, then sets the slot\'s lock earlier as ADMIN and answers exactly whom its queued lock-moved emails tell, two open pools and not a draft one; a clear\'s consequence read first is what the clear answers', async () => {
    const { week, contest, admin, seasonSlotId, slotUrl } = await lockedWeek();
    const second = await poolOn(week.event.id);
    const draft = await poolOn(week.event.id, ContestStatus.DRAFT);
    const earlier = new Date(WEEK_LOCK.getTime() - 24 * HOUR);
    const options = async () => {
      const asked = await getApp().inject({ method: 'GET', url: slotUrl, headers: noBody(admin.headers) });
      expect(asked.statusCode).toBe(200);
      return asked.json<AdminLockOptionsResponse>();
    };

    expect(await options()).toEqual({ lock: { locksAt: WEEK_LOCK.toISOString(), lockSource: LockSource.START_TIME }, adjustRefusal: null, latestLocksAt: WEEK_LOCK.toISOString(), clear: { refusal: 'LOCK_NOT_SET_BY_ADMIN', consequence: null } });

    const set = await getApp().inject({ method: 'PUT', url: slotUrl, headers: admin.headers, payload: { locksAt: earlier.toISOString() } });

    expect(set.statusCode).toBe(200);
    // The set's answer and the notice it queues come from one rule (`lockMovedWindows`): equal, case by case.
    expect(set.json<LockMoveResponse>().consequence).toEqual({ toldOfMove: { contests: 2, leagues: 2 } });
    expect(await toldByQueuedEmails([contest.id, second.id, draft.id])).toEqual(set.json<LockMoveResponse>().consequence.toldOfMove);
    expect(await lockMovedJobs(draft.id)).toBe(0);
    expect(await slotLock(seasonSlotId)).toEqual({ locksAt: earlier, lockSource: LockSource.ADMIN });
    const { clear } = await options();
    const cleared = await getApp().inject({ method: 'DELETE', url: slotUrl, headers: noBody(admin.headers) });
    expect(cleared.json<LockMoveResponse>().consequence).toEqual(clear.consequence);
    expect(clear.consequence).toEqual({ toldOfMove: { contests: 2, leagues: 2 } });
  });

  it('keeps a hand-set lock through a refresh, and clears it back to the lock its Games give, then refuses a second clear with 409 LOCK_NOT_SET_BY_ADMIN', async () => {
    const { week, admin, seasonSlotId, slotUrl } = await lockedWeek();
    const earlier = new Date(WEEK_LOCK.getTime() - 24 * HOUR);
    expect((await getApp().inject({ method: 'PUT', url: slotUrl, headers: admin.headers, payload: { locksAt: earlier.toISOString() } })).statusCode).toBe(200);

    await refreshEventLocks([week.event.id], new Date());
    expect(await slotLock(seasonSlotId)).toEqual({ locksAt: earlier, lockSource: LockSource.ADMIN });

    expect((await getApp().inject({ method: 'DELETE', url: slotUrl, headers: noBody(admin.headers) })).statusCode).toBe(200);
    expect(await slotLock(seasonSlotId)).toEqual({ locksAt: WEEK_LOCK, lockSource: LockSource.START_TIME });
    const again = await getApp().inject({ method: 'DELETE', url: slotUrl, headers: noBody(admin.headers) });
    expect({ status: again.statusCode, code: again.json<ApiError>().error.code }).toEqual({ status: 409, code: 'LOCK_NOT_SET_BY_ADMIN' });
  });

  it('sets a Game\'s lock earlier and moves its slot\'s with it as a fed lock, so the slot goes on following its Games', async () => {
    const { admin, seasonSlotId, games, gameUrl } = await lockedWeek();
    const earlier = new Date(WEEK_LOCK.getTime() - HOUR);

    expect((await getApp().inject({ method: 'PUT', url: gameUrl(games[0]), headers: admin.headers, payload: { locksAt: earlier.toISOString() } })).statusCode).toBe(200);

    expect(await gameLock(games[0])).toEqual({ locksAt: earlier, lockSource: LockSource.ADMIN });
    expect(await slotLock(seasonSlotId)).toEqual({ locksAt: earlier, lockSource: LockSource.START_TIME });
  });

  it('[leaves-others] sets and clears one slot\'s lock, and one Game\'s, leaving the event\'s other slot as it was, though it is dated and has no lock yet (#4124)', async () => {
    const { week, admin, games, slotUrl, gameUrl } = await lockedWeek();
    const event = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: week.event.id }, select: { id: true, sportLeagueSeasonId: true } });
    const otherSlotId = await linkUndatedSyncedSlot(getPrisma(), event);
    // Dated since: working the whole event out would lock it.
    await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: otherSlotId }, data: { startsAt: new Date(WEEK.getTime() + 7 * 24 * HOUR), startsAtPrecision: StartPrecision.DATE_TIME } });
    const otherSlot = () => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: otherSlotId } });
    const before = await otherSlot();

    for (const url of [slotUrl, gameUrl(games[0])]) {
      const set = await getApp().inject({ method: 'PUT', url, headers: admin.headers, payload: { locksAt: new Date(WEEK_LOCK.getTime() - HOUR).toISOString() } });
      const cleared = await getApp().inject({ method: 'DELETE', url, headers: noBody(admin.headers) });
      expect([set.statusCode, cleared.statusCode]).toEqual([200, 200]);
    }

    expect(before).toMatchObject({ locksAt: null, lockSource: null });
    await expect(otherSlot()).resolves.toEqual(before);
  });

  it('refuses a time not ahead or after the start\'s lock with 422, a slot or Game the event does not have with 404, and anyone but a root admin with 403, writing nothing', async () => {
    const { week, seasonSlotId, admin, slotUrl, gameUrl, games } = await lockedWeek();
    const member = await createTestUser();
    const code = async (method: 'PUT' | 'DELETE' | 'GET', url: string, locksAt?: Date, headers = admin.headers) => {
      const response = await getApp().inject({ method, url, headers: locksAt === undefined ? noBody(headers) : headers, ...(locksAt === undefined ? {} : { payload: { locksAt: locksAt.toISOString() } }) });
      return { status: response.statusCode, code: response.json<Partial<ApiError>>().error?.code };
    };

    expect(await code('PUT', slotUrl, new Date(Date.now() - MINUTE))).toEqual({ status: 422, code: 'LOCK_NOT_AHEAD' });
    expect(await code('PUT', gameUrl(games[0]), new Date(WEEK_LOCK.getTime() + MINUTE))).toEqual({ status: 422, code: 'LOCK_AFTER_START' });
    expect(await code('PUT', `/api/v1/events/${week.event.id}/slots/${randomUUID()}/lock`, new Date(WEEK_LOCK.getTime() - HOUR))).toEqual({ status: 404, code: 'LOCK_SLOT_NOT_FOUND' });
    expect(await code('GET', `/api/v1/events/${week.event.id}/games/${randomUUID()}/lock`)).toEqual({ status: 404, code: 'LOCK_GAME_NOT_FOUND' });
    expect((await code('PUT', slotUrl, new Date(WEEK_LOCK.getTime() - HOUR), member.headers)).status).toBe(403);
    expect(await slotLock(seasonSlotId)).toEqual({ locksAt: WEEK_LOCK, lockSource: LockSource.START_TIME });
  });

  it('refuses a cancelled Game with 409 LOCK_NOT_TAKEN and a slot whose lock has passed with 409 LOCK_PASSED', async () => {
    const soon = await lockedWeek(new Date(Date.now() + 2 * MINUTE));
    const ahead = await lockedWeek();
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: ahead.games[1] }, data: { status: MatchStatus.CANCELLED } });

    const passed = await getApp().inject({ method: 'PUT', url: soon.slotUrl, headers: soon.admin.headers, payload: { locksAt: new Date(Date.now() + MINUTE).toISOString() } });
    const cancelled = await getApp().inject({ method: 'PUT', url: ahead.gameUrl(ahead.games[1]), headers: ahead.admin.headers, payload: { locksAt: new Date(WEEK_LOCK.getTime() - HOUR).toISOString() } });

    expect({ status: passed.statusCode, code: passed.json<ApiError>().error.code }).toEqual({ status: 409, code: 'LOCK_PASSED' });
    expect({ status: cancelled.statusCode, code: cancelled.json<ApiError>().error.code }).toEqual({ status: 409, code: 'LOCK_NOT_TAKEN' });
  });

  it('sets a lock on a slot nothing dates yet, and refuses its clear with 409 LOCK_NOT_COMPUTED, since nothing gives a lock to go back to', async () => {
    const { week, admin } = await lockedWeek(WEEK, { undatedRound: true });
    const [undated] = await getPrisma().sportEventSlot.findMany({ where: { sportEventId: week.event.id, seasonSlot: { startsAt: null } }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const url = `/api/v1/events/${week.event.id}/slots/${undated.sportLeagueSeasonCompetitionSlotId}/lock`;

    expect((await getApp().inject({ method: 'PUT', url, headers: admin.headers, payload: { locksAt: new Date(WEEK.getTime() + 7 * 24 * HOUR).toISOString() } })).statusCode).toBe(200);
    const clear = await getApp().inject({ method: 'DELETE', url, headers: noBody(admin.headers) });

    expect({ status: clear.statusCode, code: clear.json<ApiError>().error.code }).toEqual({ status: 409, code: 'LOCK_NOT_COMPUTED' });
  });

  it('waits behind the event\'s row lock, as the refresh does, so neither writes over a lock the other set since its read', async () => {
    const { week, admin, seasonSlotId, slotUrl } = await lockedWeek();
    const earlier = new Date(WEEK_LOCK.getTime() - 24 * HOUR);

    const set = await waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), week.event.id), () => getApp().inject({ method: 'PUT', url: slotUrl, headers: admin.headers, payload: { locksAt: earlier.toISOString() } }));
    expect(set.statusCode).toBe(200);
    await waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), week.event.id), () => refreshEventLocks([week.event.id], new Date()));

    expect(await slotLock(seasonSlotId)).toEqual({ locksAt: earlier, lockSource: LockSource.ADMIN });
  });

  it('[late-data] lets the feed moving a Game earlier than a hand-set slot lock win at the next refresh, joining the lock-moved email already waiting, so members are told once of the lock as it then stands', async () => {
    const { week, contest, admin, seasonSlotId, games, slotUrl } = await lockedWeek();
    const handSet = new Date(WEEK_LOCK.getTime() - 24 * HOUR);
    expect((await getApp().inject({ method: 'PUT', url: slotUrl, headers: admin.headers, payload: { locksAt: handSet.toISOString() } })).statusCode).toBe(200);
    const queuedByHand = await lockMovedJobs(contest.id);

    // The feed now has the week's first game two days earlier, before the hand-set lock.
    const kickoff = new Date(WEEK.getTime() - 48 * HOUR);
    const moved = await getPrisma().sportEventRoundMatchGame.update({ where: { id: games[0] }, data: { scheduledDate: kickoff }, select: { sportEventRoundMatchId: true } });
    await getPrisma().sportEventRoundMatch.update({ where: { id: moved.sportEventRoundMatchId }, data: { scheduledDate: kickoff } });
    await refreshEventLocks([week.event.id], new Date(), 'queued');

    expect(await slotLock(seasonSlotId)).toEqual({ locksAt: new Date(kickoff.getTime() - 5 * MINUTE), lockSource: LockSource.START_TIME });
    // The hand move's email job still waits, and reads the lock when it runs: no second email.
    expect(await lockMovedJobs(contest.id)).toBe(queuedByHand);
    expect(queuedByHand).toBe(1);
  });

  it('reads and moves a lock in a fixed number of statements', async () => {
    const { admin, slotUrl } = await lockedWeek();
    const earlier = new Date(WEEK_LOCK.getTime() - 24 * HOUR);

    // The jobs a move queues are held, so each count is the request's own statements alone.
    const { read, set, clear } = await holdingBackgroundJobs(async () => ({
      read: await recordStatements(() => getApp().inject({ method: 'GET', url: slotUrl, headers: noBody(admin.headers) })),
      set: await recordStatements(() => getApp().inject({ method: 'PUT', url: slotUrl, headers: admin.headers, payload: { locksAt: earlier.toISOString() } })),
      clear: await recordStatements(() => getApp().inject({ method: 'DELETE', url: slotUrl, headers: noBody(admin.headers) })),
    }));

    // Pinned: the read is the slot's locks in one read per level (championship year, slot, event,
    // league and its lock profile, Games), however many Games it has, and takes no lock.
    expectCountsWithin(statementCounts(read.statements), [
      // Whether the event's championship year still takes a change (#4017), read from the year itself (#3998).
      ['SELECT championship_years', 1],
      ['SELECT platform_lock_profiles', 1],
      ['SELECT sport_event_round_match_games', 1],
      ['SELECT sport_event_round_matches', 1],
      ['SELECT sport_event_slots', 1],
      ['SELECT sport_events', 1],
      ['SELECT sport_league_season_competition_slots', 1],
      ['SELECT sport_leagues', 1],
    ]);
    // Pinned: the actor's row, the event's row lock and the same locks read, then who the
    // lock-moved email tells, by the notice's one rule run twice (once for the answer, once for the
    // job the write queues: the event and its contests, their rules and draws each), one
    // update of the slot, one of the event's schedule version (#3114) and its job. A clear moves the lock back in the very same steps.
    const moveCounts = [
      ['INSERT background_jobs', 1],
      // Whether the event's championship year still takes a change (#4017), read from the year itself (#3998).
      ['SELECT championship_years', 1],
      ['SELECT contest_configurations', 2],
      ['SELECT contest_draws', 2],
      ['SELECT contest_season_slots', 2],
      ['SELECT contest_squares_draws', 2],
      ['SELECT contest_squares_games', 2],
      ['SELECT contests', 2],
      ['SELECT leagues', 2],
      ['SELECT platform_lock_profiles', 1],
      ['SELECT sport_event_round_match_games', 1],
      ['SELECT sport_event_round_matches', 1],
      ['SELECT sport_event_slots', 3],
      ['SELECT sport_events', 3],
      ['SELECT sport_league_competition_slots', 2],
      ['SELECT sport_league_competitions', 2],
      ['SELECT sport_league_phases', 2],
      ['SELECT sport_league_season_competition_slots', 3],
      ['SELECT sport_leagues', 1],
      ['SELECT users', 1],
      ['UPDATE sport_events', 1],
      ['UPDATE sport_league_season_competition_slots', 1],
    ];
    expect(statementCounts(set.statements)).toEqual(moveCounts);
    expect(statementCounts(clear.statements)).toEqual(moveCounts);
  });
});
