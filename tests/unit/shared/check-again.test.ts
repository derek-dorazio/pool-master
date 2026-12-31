import { ContestStatus, SeasonSlotStatus, COMING_SOON_WITHIN_WEEKS, boardCheckTimesOf, contestEventListChangeAt, enteredContestCheckFactsOf, listCheckTimesOf, offeringsCheckTimesOf, picksCheckTimesOf, soonestAfter, squaresCheckTimesOf, type ContestCoveredSlot, type ListedCheckFacts, type PicksCheckFacts } from '@poolmaster/shared/domain';
import { buildCoveredSlot } from '../../factories';

const LOCK = new Date('2026-04-09T11:35:00.000Z');
const START = new Date('2026-04-09T11:40:00.000Z');
const MINUTE = 60_000;
const beforeLock = (minutes: number, seconds = 0) => new Date(LOCK.getTime() - minutes * MINUTE - seconds * 1000);

describe('soonestAfter', () => {
  const now = new Date('2026-11-08T18:00:00.000Z');
  const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

  it('is the soonest time still to come, skipping those already past and those with no date', () => {
    expect(soonestAfter(now, [at(-48), at(72), at(-1), null, at(5)]))
      .toEqual(at(5));
  });

  it('is null once every time is behind', () => {
    expect(soonestAfter(now, [at(-48), now])).toBeNull();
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

describe('squaresCheckTimesOf: when a squares board is read again', () => {
  const now = beforeLock(60);
  const soon = new Date(now.getTime() + 30_000);

  it.each([
    ['30 seconds on while its boxes can still be claimed', ContestStatus.OPEN, false, soon],
    ['its lock once the numbers are drawn', ContestStatus.OPEN, true, LOCK],
    ['its lock while the contest is still in Set up, where no one claims', ContestStatus.DRAFT, false, LOCK],
  ])('is %s', (_when, contestStatus, isDrawn, checkAgainAt) => {
    expect(squaresCheckTimesOf({ contestStatus, closesAt: LOCK, settled: false, isDrawn, kickoff: START }, now)).toEqual({ answeredAt: now, checkAgainAt });
  });
});

describe('listCheckTimesOf: when a list of contests is read again (#4401)', () => {
  const now = beforeLock(60);
  const halfMinuteOn = new Date(now.getTime() + 30_000);
  const row: ListedCheckFacts = { contestStatus: ContestStatus.OPEN, closesAt: LOCK, changeTimes: [START], changesUnseen: false };
  const nothingAhead: ListedCheckFacts = { contestStatus: ContestStatus.ACTIVE, closesAt: beforeLock(90), changeTimes: [beforeLock(85), null], changesUnseen: false };

  it.each<[string, ListedCheckFacts[], Date]>([
    ['one contest with its lock ahead', [row], LOCK],
    ['several contests, the soonest of them all wherever its row is', [row, nothingAhead, { ...row, closesAt: beforeLock(20), changeTimes: [beforeLock(15)] }], beforeLock(20)],
    ['a contest with no lock yet and a start ahead', [{ ...row, closesAt: null }], START],
    ['a live contest with a later slot\'s lock ahead', [{ ...nothingAhead, changeTimes: [beforeLock(85), beforeLock(10), LOCK] }], beforeLock(10)],
  ])('is the soonest time ahead for %s', (_rows, facts, soonest) => {
    expect(listCheckTimesOf(facts, now)).toEqual({ answeredAt: now, checkAgainAt: soonest });
  });

  it.each<[string, ListedCheckFacts]>([
    ['an open contest at its lock has still to go live', { ...row, closesAt: now }],
    ['a week under way takes picks on its later games', { ...nothingAhead, changesUnseen: true }],
  ])('is 30 seconds on while %s, or a time ahead that comes sooner', (_when, facts) => {
    const inTenSeconds = new Date(now.getTime() + 10_000);

    expect(listCheckTimesOf([facts, row], now).checkAgainAt).toEqual(halfMinuteOn);
    expect(listCheckTimesOf([facts, { ...row, closesAt: inTenSeconds }], now).checkAgainAt).toEqual(inTenSeconds);
  });

  it('is null for no rows, and for rows with nothing ahead: a live contest\'s results are its own pages\' to watch', () => {
    expect(listCheckTimesOf([], now)).toEqual({ answeredAt: now, checkAgainAt: null });
    expect(listCheckTimesOf([nothingAhead], now).checkAgainAt).toBeNull();
  });
});

describe('enteredContestCheckFactsOf: when the rows of an entered contest change (#4401)', () => {
  const now = beforeLock(0, -60);
  const slot = (id: string, playOrder: number, locksAt: Date | null, overrides: Partial<ContestCoveredSlot> = {}) =>
    buildCoveredSlot({ contestSeasonSlotId: id, sportEventId: `event-${id}`, playOrder, locksAt, startsAt: null, ...overrides });
  const facts = (slots: ContestCoveredSlot[], open: ContestCoveredSlot[] = []) => enteredContestCheckFactsOf({ status: ContestStatus.ACTIVE, coveredSlots: slots }, open, now);

  it('closes at the lock of the event it starts on, and changes at every slot\'s lock and start but a cancelled one\'s', () => {
    const slots = [
      slot('week-1', 1, LOCK, { startsAt: START }),
      slot('week-2', 2, beforeLock(-30)),
      slot('week-3', 3, beforeLock(-60), { status: SeasonSlotStatus.CANCELLED }),
    ];

    expect(facts(slots)).toEqual({ contestStatus: ContestStatus.ACTIVE, closesAt: LOCK, changeTimes: [LOCK, START, beforeLock(-30), null], changesUnseen: false });
  });

  it('changes at a time not read while one of its own slots takes picks past its first lock, and not for a slot still to lock or another contest\'s', () => {
    const [underWay, ahead, elsewhere] = [slot('week-1', 1, LOCK), slot('week-2', 2, beforeLock(-30)), slot('other', 1, LOCK)];

    expect([[underWay], [ahead], [elsewhere]].map((open) => facts([underWay, ahead], open).changesUnseen)).toEqual([true, false, false]);
  });
});

describe('contestEventListChangeAt: when Create contest\'s event list next changes (#4401)', () => {
  const now = beforeLock(60);
  const listing = (startDate: Date, ...starts: (Date | null)[]) => ({ event: { startDate }, contestTypes: [{ offerings: starts.map((startsAt) => ({ startsAt, closesAt: null })) }] });
  const closing = (closesAt: Date, startsAt: Date) => ({ event: { startDate: startsAt }, contestTypes: [{ offerings: [{ closesAt, startsAt }] }] });
  const weeksOn = (date: Date, weeks: number) => new Date(date.getTime() + weeks * 7 * 24 * 60 * 60 * 1000);

  it.each<[string, Parameters<typeof contestEventListChangeAt>[0], Date | null]>([
    ['the soonest event\'s start, wherever it is listed', { listings: [listing(START), listing(LOCK)], nextLaterStartDate: null }, LOCK],
    ['the start of what is still offered on an event under way', { listings: [listing(beforeLock(90), beforeLock(80), null, LOCK)], nextLaterStartDate: null }, LOCK],
    ['an offering\'s close when it locks before it starts', { listings: [closing(LOCK, START)], nextLaterStartDate: null }, LOCK],
    ['an offering\'s close when it locks after a start already past', { listings: [closing(LOCK, beforeLock(90))], nextLaterStartDate: null }, LOCK],
    ['when the next later event comes within the Coming soon window, not its start', { listings: [listing(START)], nextLaterStartDate: weeksOn(LOCK, COMING_SOON_WITHIN_WEEKS) }, LOCK],
    ['null with nothing listed and no later event', { listings: [], nextLaterStartDate: null }, null],
    ['null when every time on it has passed', { listings: [listing(now, beforeLock(90))], nextLaterStartDate: null }, null],
  ])('is %s', (_when, list, changeAt) => {
    expect(contestEventListChangeAt(list, now)).toEqual(changeAt);
  });
});

describe('offeringsCheckTimesOf: when what can be made on one event is read again (#4401)', () => {
  const now = beforeLock(60);
  const underWay = { startDate: beforeLock(90), nextSlotLocksAt: null };

  it.each<[string, { startDate: Date; nextSlotLocksAt: Date | null }, { closesAt: Date | null; startsAt: Date | null; endsAt: Date | null }[], Date | null]>([
    ['the event\'s start while it is ahead, though no offering is dated', { startDate: LOCK, nextSlotLocksAt: null }, [{ closesAt: null, startsAt: null, endsAt: null }], LOCK],
    ['the soonest offering still to start on an event under way', underWay, [{ closesAt: null, startsAt: START, endsAt: null }, { closesAt: null, startsAt: LOCK, endsAt: null }], LOCK],
    ['an offering\'s end once everything has started', underWay, [{ closesAt: beforeLock(95), startsAt: beforeLock(90), endsAt: START }], START],
    ['an offering\'s close when it locks before it starts', { startDate: START, nextSlotLocksAt: null }, [{ closesAt: LOCK, startsAt: START, endsAt: null }], LOCK],
    ['an offering\'s close when it locks after a start already past', underWay, [{ closesAt: LOCK, startsAt: beforeLock(90), endsAt: START }], LOCK],
    ['the lock of the next slot, though no offering covers it', { startDate: beforeLock(90), nextSlotLocksAt: LOCK }, [], LOCK],
    ['null once nothing is ahead', underWay, [], null],
  ])('is %s', (_when, event, offerings, checkAgainAt) => {
    expect(offeringsCheckTimesOf(event, offerings, now)).toEqual({ answeredAt: now, checkAgainAt });
  });
});
