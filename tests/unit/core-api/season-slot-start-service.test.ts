import { jest } from '@jest/globals';
import type { SeasonSlotStartWrite } from '@poolmaster/shared/db';
import type { SeasonSlotStartTarget } from '../../../packages/core-api/src/modules/events/slot-start-targets-reader';
import type { EventLocks } from '../../../packages/core-api/src/modules/events/event-locks-reader';
import {
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  BackgroundJobType,
  SeasonSlotStatus,
  StartPrecision,
  type AdminOverrideKey,
  type AdminOverrideScope,
  type AdminOverrideStoredValue,
  type FactSource,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { AutoWriteDecision, AutoWriteFlag } from '../../../packages/core-api/src/modules/admin-overrides/decide-auto-write';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { fedSlotStarts, SeasonSlotStartService } from '../../../packages/core-api/src/modules/events/season-slot-start-service';
import { recordingDerivations } from '../../support/event-derivations';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { expectDefined } from '../../support/expect-defined';

// A root admin's start for a Season slot whose feed sent none, or a day only, and which has no Game
// to carry a kickoff (#3498): written through the slot's start writer, with an AdminOverride on the
// slot saying whose it is and why; its feed's first timed start replaces it.

const SLOT_ID = 'slot-masters';
const EVENT_ID = 'event-masters';
const NOW = new Date('2027-04-01T12:00:00.000Z');
const DAY = new Date('2027-04-08T00:00:00.000Z');
const TEE_TIME = new Date('2027-04-08T12:40:00.000Z');
/** Five minutes before the entered start, by the league's lock profile. */
const LOCKS_AT = new Date(TEE_TIME.getTime() - 5 * 60_000);
const ADMIN: Extract<FactSource, { kind: 'ADMIN' }> = { kind: 'ADMIN', userId: 'admin-1', note: 'The tournament published its first tee time.' };
const dayOnly = { at: DAY, precision: StartPrecision.DATE };
const timed = (at: Date) => ({ at, precision: StartPrecision.DATE_TIME });

function target(overrides: Partial<SeasonSlotStartTarget> = {}): SeasonSlotStartTarget {
  return {
    seasonSlotId: SLOT_ID, sportLeagueId: 'league-pga', sportLeagueSeasonId: 'season-2027', datedByHand: false, status: SeasonSlotStatus.SCHEDULED,
    start: dayOnly, end: { at: new Date('2027-04-11T00:00:00.000Z'), precision: StartPrecision.DATE }, sportEventId: EVENT_ID, hasPlacedGames: false, ...overrides,
  };
}

/** The slot's event's locks: its one slot, still day-only, locking by its league's profile, 5 minutes before a timed start. */
function eventLocks(): EventLocks {
  return {
    sportEventId: EVENT_ID,
    timeZone: 'America/New_York',
    profile: { leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 },
    slots: [{ seasonSlotId: SLOT_ID, status: SeasonSlotStatus.SCHEDULED, startsAt: DAY, startsAtPrecision: StartPrecision.DATE, windowStartsAt: null, lock: null, games: [] }],
  };
}

/** The entry over one slot, `standing` holding a root admin's start already. */
function entry({ slot = target(), standing = false, contests = 3 }: { slot?: SeasonSlotStartTarget | null; standing?: boolean; contests?: number } = {}) {
  const writes: Omit<SeasonSlotStartWrite, 'jobs'>[] = [];
  const writtenJobs: BackgroundJobType[][] = [];
  const domainEvents = new RecordingDomainEvents();
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; note: string }> = [];
  const closed: Array<{ id: string; reason: string; closedValue: AdminOverrideStoredValue | null }> = [];
  // Each lock taken, and how many slot reads came before it: the entry reads under the locks.
  const locked: Array<{ scope: AdminOverrideScope; readsBefore: number }> = [];
  let reads = 0;
  const fill = (): StandingAdminOverride => standingOverrideOn(SLOT_ID, { id: 'fill-1', kind: AdminOverrideKind.FILL, subjectId: SLOT_ID, ...factAt(AdminOverrideFact.SEASON_SLOT_START, { seasonSlotId: SLOT_ID }) });
  const overrides = {
    lockScope: async (scope: AdminOverrideScope) => { locked.push({ scope, readsBefore: reads }); },
    standingOverride: async (_subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => (standing ? fill() : null),
    open: async (opening: { subject: AdminOverrideKey; kind: AdminOverrideKind; note: string }) => { opened.push({ subject: opening.subject, kind: opening.kind, note: opening.note }); return { ...fill(), id: 'opened' }; },
    closeByAdmin: async (id: string, close: { reason: string; closedValue: AdminOverrideStoredValue | null }) => { closed.push({ id, reason: close.reason, closedValue: close.closedValue }); return true; },
    openMany: async () => { throw new Error('A slot start entry opens one override'); },
    closeManyByAdmin: async () => { throw new Error('A slot start entry closes no overrides together'); },
  };
  const derivations = recordingDerivations();
  const countContests = jest.fn(async (_sportEventId: string) => contests);
  const service = calledVia(new SeasonSlotStartService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    slotPlays: {
      findEventOnSlot: async () => {
        reads += 1;
        return slot === null || slot.sportEventId === null ? null : { id: slot.sportEventId, sportLeagueSeasonId: slot.sportLeagueSeasonId, isDraft: false };
      },
      findEventIdOnSlot: async () => slot?.sportEventId ?? null,
    },
    slotTargets: { findTarget: async () => { reads += 1; return slot; } },
    seasons: {
      writeSlotStart: async ({ jobs, ...write }) => { writes.push(write); writtenJobs.push(jobs.map((job) => job.type)); },
      findSlotStartFacts: async () => (slot === null ? [] : [{ ...slot, isTestData: false }]),
      // What the write's own lock refresh left the slot with.
      findSlotLockTimes: async (ids) => new Map(writes.length === 0 ? [] : ids.map((id) => [id, LOCKS_AT] as const)),
    },
    eventLocks: { findSlotLocks: async () => eventLocks() },
    eventContests: { countAllOnEvent: countContests },
    overrides,
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides }),
    eventRows: { lockForWrite: async ([sportEventId]) => overrides.lockScope({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: expectDefined(sportEventId) }) },
    derivations,
    domainEvents,
    now: () => NOW,
  }), viaAdmin());
  return { service, writes, writtenJobs, domainEvents, opened, closed, locked, derivations, countContests };
}

describe('SeasonSlotStartService', () => {
  it('writes the entered start as a time of day over a day-only one, keeps the end, opens a FILL on the slot, and moves that slot\'s lock in the same write', async () => {
    const { service, writes, opened, derivations } = entry();

    const entered = await service.enter(SLOT_ID, TEE_TIME, ADMIN);

    expect(writes).toEqual([{ seasonSlotId: SLOT_ID, start: timed(TEE_TIME), end: target().end }]);
    expect(opened).toEqual([{ subject: { fact: AdminOverrideFact.SEASON_SLOT_START, subjectId: SLOT_ID }, kind: AdminOverrideKind.FILL, note: ADMIN.note }]);
    // The slot whose start moved, never the event's others (#4124).
    expect([derivations.startsEntered, derivations.calls]).toEqual([[{ sportEventId: EVENT_ID, seasonSlotId: SLOT_ID }], []]);
    expect([entered.start, entered.adminOverrideId]).toEqual([timed(TEE_TIME), 'opened']);
    // The lock the write left the slot with, not one worked out again.
    expect(entered.consequence).toEqual({ contestCount: 3, locksAt: LOCKS_AT, locksAtOnce: false });
  });

  it('says the slot\'s dates moved with the start it writes, which clears the event pages once it commits, and says nothing when a removal finds the start already that (#3884)', async () => {
    const entered = entry();
    await entered.service.enter(SLOT_ID, TEE_TIME, ADMIN);
    expect(entered.domainEvents.committed).toEqual([{ type: DomainEventType.SEASON_SLOT_DATES_MOVED, seasonSlotIds: [SLOT_ID] }]);
    expect(entered.writtenJobs).toEqual([[BackgroundJobType.CLEAR_EVENT_PAGES]]);

    const unfilled = entry({ slot: target({ start: null }) });
    const where = factAt(AdminOverrideFact.SEASON_SLOT_START, { seasonSlotId: SLOT_ID }).where;
    if (where.subject !== 'SEASON_SLOT') throw new Error('a slot location');
    await unfilled.service.writeByAdmin(where, null, ADMIN, NOW);
    expect(unfilled.domainEvents.collected).toEqual([]);
  });

  it('takes the Season\'s lock and then the slot\'s event\'s, both before it reads the slot it decides on, so the events sync and a Game\'s placing cannot come between', async () => {
    const { service, locked } = entry();

    await service.enter(SLOT_ID, TEE_TIME, ADMIN);

    // One read finds the slot's Season and event to lock; the decision reads again under both locks.
    expect(locked).toEqual([
      { scope: { kind: AdminOverrideLockScope.SEASON, sportLeagueSeasonId: 'season-2027' }, readsBefore: 1 },
      { scope: { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: EVENT_ID }, readsBefore: 1 },
    ]);
  });

  it('moves the end to the entered start when the end it holds is earlier, so the slot never ends before it starts', async () => {
    const { service, writes } = entry({ slot: target({ end: dayOnly }) });

    await service.enter(SLOT_ID, TEE_TIME, ADMIN);

    expect(writes[0]?.end).toEqual(timed(TEE_TIME));
  });

  it('previews what the entry will do, saving nothing: the contests on the slot\'s event and that they lock at once when the start has passed', async () => {
    const later = entry();
    const passed = entry();

    const [ahead, atOnce] = [await later.service.preview(SLOT_ID, TEE_TIME), await passed.service.preview(SLOT_ID, new Date('2027-03-30T12:00:00.000Z'))];

    expect([ahead.contestCount, ahead.locksAt, ahead.locksAtOnce, atOnce.locksAtOnce]).toEqual([3, LOCKS_AT, false, true]);
    expect([later.writes, later.opened, passed.writes]).toEqual([[], [], []]);
  });

  it('answers no contests and no lock for a slot no event plays yet, taking no event lock', async () => {
    const { service, locked, derivations, countContests } = entry({ slot: target({ sportEventId: null }) });

    const entered = await service.enter(SLOT_ID, TEE_TIME, ADMIN);

    expect(entered.consequence).toEqual({ contestCount: 0, locksAt: null, locksAtOnce: false });
    expect([locked.map(({ scope }) => scope.kind), derivations.startsEntered, countContests.mock.calls]).toEqual([[AdminOverrideLockScope.SEASON], [], []]);
  });

  it('replaces the admin\'s own standing start: the old override closes as superseded with the start it held, and a new one opens', async () => {
    const earlier = timed(new Date('2027-04-08T11:00:00.000Z'));
    const { service, opened, closed } = entry({ slot: target({ start: earlier }), standing: true });

    await service.enter(SLOT_ID, TEE_TIME, ADMIN);

    expect(closed).toEqual([{ id: 'fill-1', reason: 'SUPERSEDED_BY_ADMIN', closedValue: { at: earlier.at.toISOString(), precision: StartPrecision.DATE_TIME } }]);
    expect(opened.map((each) => each.kind)).toEqual([AdminOverrideKind.FILL]);
  });

  it('refuses by the one offer rule, writing nothing: a test slot, a slot with a Game placed, one under way, and one its feed timed, each with its own 409', async () => {
    const cases = [
      [target({ datedByHand: true }), 'SEASON_SLOT_START_TEST_SLOT'],
      [target({ hasPlacedGames: true }), 'SEASON_SLOT_START_GAMES_PLACED'],
      [target({ status: SeasonSlotStatus.IN_PROGRESS }), 'SEASON_SLOT_START_NOT_SCHEDULED'],
      [target({ start: timed(new Date('2027-04-08T11:00:00.000Z')) }), 'SEASON_SLOT_START_FED'],
    ] as const;

    for (const [slot, code] of cases) {
      const { service, writes, opened } = entry({ slot });
      await expect(service.enter(SLOT_ID, TEE_TIME, ADMIN)).rejects.toMatchObject({ code, statusCode: 409 });
      await expect(service.preview(SLOT_ID, TEE_TIME)).rejects.toMatchObject({ code, statusCode: 409 });
      expect([writes, opened]).toEqual([[], []]);
    }
  });

  it('refuses the start the slot already holds from the admin with 409 ADMIN_OVERRIDE_SAME_AS_FEED, and a slot not found with 404 SEASON_SLOT_NOT_FOUND', async () => {
    const same = entry({ slot: target({ start: timed(TEE_TIME) }), standing: true });
    const missing = entry({ slot: null });

    await expect(same.service.enter(SLOT_ID, TEE_TIME, ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });
    await expect(missing.service.enter(SLOT_ID, TEE_TIME, ADMIN)).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    expect([same.writes, same.opened]).toEqual([[], []]);
  });

  it('clears the start when the fill is removed, so the next events sync writes what the feed states, and writes nothing when the start is already that', async () => {
    const filled = entry({ slot: target({ start: timed(TEE_TIME), end: timed(TEE_TIME) }) });
    const where = factAt(AdminOverrideFact.SEASON_SLOT_START, { seasonSlotId: SLOT_ID }).where;
    if (where.subject !== 'SEASON_SLOT') throw new Error('a slot location');

    await filled.service.writeByAdmin(where, null, ADMIN, NOW);
    await filled.service.writeByAdmin(where, timed(TEE_TIME), ADMIN, NOW);

    expect(filled.writes).toEqual([{ seasonSlotId: SLOT_ID, start: null, end: timed(TEE_TIME) }]);
  });
});

describe('fedSlotStarts', () => {
  const fill = standingOverrideOn(SLOT_ID, { id: 'fill-1', kind: AdminOverrideKind.FILL, subjectId: SLOT_ID, ...factAt(AdminOverrideFact.SEASON_SLOT_START, { seasonSlotId: SLOT_ID }) });
  const entered = timed(TEE_TIME);
  const play = (start: { at: Date; precision: StartPrecision }) => ({ startsAt: start.at, startsAtPrecision: start.precision, endsAt: new Date('2027-04-11T00:00:00.000Z'), endsAtPrecision: StartPrecision.DATE });

  it('keeps the entered start against a fed day only, with the feed\'s end, closing nothing', () => {
    const decided = fedSlotStarts([fill], [{ seasonSlotId: SLOT_ID, stored: entered, play: play(dayOnly) }]);

    expect(decided.met.map(({ decision, play: kept }) => [decision, kept.startsAt, kept.startsAtPrecision, kept.endsAt])).toEqual([[AutoWriteDecision.KEEP_ENTRY, TEE_TIME, StartPrecision.DATE_TIME, new Date('2027-04-11T00:00:00.000Z')]]);
    expect([decided.effects, decided.flags, decided.closedOverrideIds]).toEqual([[], [], []]);
  });

  it('closes the fill on a fed timed start, flagging it replaced where it differs and quietly where it agrees', () => {
    const replaced = fedSlotStarts([fill], [{ seasonSlotId: SLOT_ID, stored: entered, play: play(timed(new Date('2027-04-08T11:00:00.000Z'))) }]);
    const agreed = fedSlotStarts([fill], [{ seasonSlotId: SLOT_ID, stored: entered, play: play(entered) }]);

    expect([replaced.met[0]?.decision, replaced.flags, replaced.closedOverrideIds]).toEqual([AutoWriteDecision.CLOSE_ENTRY_AND_WRITE, [{ overrideId: 'fill-1', flag: AutoWriteFlag.FILL_REPLACED }], ['fill-1']]);
    expect([agreed.met[0]?.decision, agreed.flags, agreed.closedOverrideIds]).toEqual([AutoWriteDecision.CLOSE_ENTRY_AGREED, [], ['fill-1']]);
  });

  it('meets no slot no fill stands on, which writes its play as it came', () => {
    expect(fedSlotStarts([fill], [{ seasonSlotId: 'other-slot', stored: null, play: play(dayOnly) }])).toEqual({ effects: [], flags: [], closedOverrideIds: [], met: [] });
  });
});
