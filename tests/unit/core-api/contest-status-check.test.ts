import { ContestStatus, ContestType, SeasonSlotStatus, type ContestStatusSource } from '@poolmaster/shared/domain';
import { boardCheckTimesOf, contestStatusCheckOf, contestStatusFactsOf, picksCheckTimesOf, readContestStatusCacheTtlMs, type PicksCheckFacts } from '../../../packages/core-api/src/modules/contests/contest-status-check';

const LOCK = new Date('2026-04-09T11:35:00.000Z');
const START = new Date('2026-04-09T11:40:00.000Z');
const MINUTE = 60_000;
const beforeLock = (minutes: number, seconds = 0) => new Date(LOCK.getTime() - minutes * MINUTE - seconds * 1000);

/** When a contest of that status and lock, asked at `now`, says to be asked again. */
function contestCheckAgainAt({ status, locksAt }: { status: ContestStatus; locksAt: Date | null }, now: Date): Date | null {
  return contestStatusCheckOf({ id: 'contest-1', status, updatedAt: beforeLock(60) }, { locksAt, startsAt: START, drawnAt: null }, now).checkAgainAt;
}

describe('contestStatusCheckOf: when a page should check a contest again', () => {
  const open = { status: ContestStatus.OPEN, locksAt: LOCK };

  it.each([
    ['a day before the lock', beforeLock(24 * 60)],
    ['a second before the watched half hour', beforeLock(30, 1)],
  ])('asks for the next check half an hour before the lock, read %s', (_when, now) => {
    expect(contestCheckAgainAt(open, now)).toEqual(beforeLock(30));
  });

  it.each([
    ['as the watched half hour begins', beforeLock(30)],
    ['a minute before the lock', beforeLock(1)],
    ['past the lock while it has still to go live', beforeLock(-5)],
  ])('asks for the next check in 30 seconds, read %s', (_when, now) => {
    expect(contestCheckAgainAt(open, now)).toEqual(new Date(now.getTime() + 30_000));
  });

  it.each([ContestStatus.ACTIVE, ContestStatus.COMPLETED])('asks for none once the contest is %s, even before its lock', (status) => {
    expect(contestCheckAgainAt({ status, locksAt: LOCK }, beforeLock(1))).toBeNull();
  });

  it('asks for none while the contest has no lock', () => {
    expect(contestCheckAgainAt({ status: ContestStatus.OPEN, locksAt: null }, beforeLock(1))).toBeNull();
  });

  it('watches a contest in Set up until its lock, and not past it, since nothing takes a draft live', () => {
    const draft = { status: ContestStatus.DRAFT, locksAt: LOCK };

    expect(contestCheckAgainAt(draft, beforeLock(1))).toEqual(beforeLock(0, 30));
    expect(contestCheckAgainAt(draft, LOCK)).toBeNull();
  });

  it('moves with a lock moved earlier: a page told to wait is told to check in 30 seconds', () => {
    const now = beforeLock(60);

    expect(contestCheckAgainAt(open, now)).toEqual(beforeLock(30));
    expect(contestCheckAgainAt({ ...open, locksAt: beforeLock(40) }, now)).toEqual(new Date(now.getTime() + 30_000));
  });
});

describe('boardCheckTimesOf: when a leaderboard or an opened entry is read again', () => {
  it('is 30 seconds on while the contest is live, and not on a timer in any other status', () => {
    expect(boardCheckTimesOf(ContestStatus.ACTIVE, LOCK)).toEqual({ answeredAt: LOCK, checkAgainAt: beforeLock(0, -30) });
    for (const status of [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.COMPLETED]) expect(boardCheckTimesOf(status, LOCK).checkAgainAt).toBeNull();
  });
});

describe('picksCheckTimesOf: when an answer about picks is read again', () => {
  const now = beforeLock(60);
  const soon = new Date(now.getTime() + 30_000);
  const facts: PicksCheckFacts = { contestStatus: ContestStatus.OPEN, closesAt: LOCK, settled: false, othersChangeIt: false, shownTimes: [START, null, beforeLock(90)] };

  it('is the soonest time shown that is still ahead while nothing else changes the answer, whichever time that is', () => {
    expect(picksCheckTimesOf(facts, now)).toEqual({ answeredAt: now, checkAgainAt: LOCK });
    expect(picksCheckTimesOf({ ...facts, shownTimes: [START, beforeLock(20)] }, now).checkAgainAt).toEqual(beforeLock(20));
  });

  it.each<[string, Partial<PicksCheckFacts>]>([
    ['its contest is live', { contestStatus: ContestStatus.ACTIVE }],
    ['other members change it', { othersChangeIt: true }],
    ['its open contest is past the lock and has still to go live', { closesAt: now }],
  ])('is 30 seconds on while %s', (_when, changed) => {
    expect(picksCheckTimesOf({ ...facts, ...changed }, now).checkAgainAt).toEqual(soon);
  });

  it('is a time shown that comes before the 30 seconds, so no answer outlives a time it shows', () => {
    const inTenSeconds = new Date(now.getTime() + 10_000);

    expect(picksCheckTimesOf({ ...facts, contestStatus: ContestStatus.ACTIVE, shownTimes: [inTenSeconds] }, now).checkAgainAt).toEqual(inTenSeconds);
  });

  it.each<[string, Partial<PicksCheckFacts>]>([
    ['its results are saved, though its contest is live', { contestStatus: ContestStatus.ACTIVE, settled: true }],
    ['its contest is final', { contestStatus: ContestStatus.COMPLETED }],
    ['it shows no time still ahead', { closesAt: null, shownTimes: [null] }],
    ['its contest is still in Set up past every time it shows', { contestStatus: ContestStatus.DRAFT, closesAt: beforeLock(90), shownTimes: [] }],
  ])('is null once %s', (_when, changed) => {
    expect(picksCheckTimesOf({ ...facts, ...changed }, now).checkAgainAt).toBeNull();
  });
});

describe('contestStatusFactsOf: what the check says of a contest', () => {
  const slot = (seasonSlotId: string, sportEventId: string, locksAt: Date, startsAt: Date, playOrder: number) => ({ seasonSlotId, sportEventId, locksAt, startsAt, status: SeasonSlotStatus.SCHEDULED, playOrder });
  const source: ContestStatusSource = {
    contestType: ContestType.PICK_EM,
    drawnAt: undefined,
    squaresGame: undefined,
    // Listed latest first: where the contest starts is said by the play order, not the list's.
    coveredSlots: [slot('s2', 'week-2', beforeLock(-7 * 24 * 60), beforeLock(-7 * 24 * 60), 1), slot('s1', 'week-1', LOCK, START, 0)],
  };

  it('answers the lock and start of the event it starts on, whatever order its slots are listed in, and no draw as null', () => {
    expect(contestStatusFactsOf(source, [])).toEqual({ locksAt: LOCK, startsAt: START, drawnAt: null });
  });

  it('answers when it was drawn, and neither lock nor start for a contest covering no slot', () => {
    const drawnAt = new Date('2026-04-08T00:00:00.000Z');

    expect(contestStatusFactsOf({ ...source, drawnAt, coveredSlots: [] }, [])).toMatchObject({ locksAt: null, startsAt: null, drawnAt });
  });
});

describe('readContestStatusCacheTtlMs', () => {
  it('keeps the facts 30 seconds unless CONTEST_STATUS_CACHE_TTL_MS says otherwise', () => {
    expect([readContestStatusCacheTtlMs({}), readContestStatusCacheTtlMs({ CONTEST_STATUS_CACHE_TTL_MS: '0' })]).toEqual([30_000, 0]);
  });
});
