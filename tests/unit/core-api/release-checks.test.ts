import { expect } from '@jest/globals';
import {
  autoReleaseHorizon,
  CompetitionFormat,
  autoReleaseWindowOpensAt,
  AUTO_RELEASE_DAYS_RANGE,
  hasSeasonSlotStarted,
  hasSlotLeftToStart,
  isWithinAutoReleaseWindow,
  isSeasonSlotDue,
  isSlotDatedByHand,
  ProviderSyncKind,
  nextSlotToStart,
  seasonSlotDueAt,
  pairingNeedsSeeds,
  ReleaseCheckHold,
  ReleaseCheckKey,
  SeasonSlotStatus,
  SlotPairing,
  SportEventStatus,
  StartPrecision,
  type ReleaseCheck,
} from '@poolmaster/shared/domain';
import { describeFailedReleaseCheck, evaluateReleaseChecks, failedReleaseChecks, manualReleaseBlockers } from '../../../packages/core-api/src/modules/events/release-checks';

const GOLFER = { one: 'golfer', many: 'golfers' };
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-01-15T12:00:00.000Z');
/** An event no provider feeds: a real one's league syncs nothing, a test one was made by hand. */
const NO_FEED: readonly { syncKind: ProviderSyncKind }[] = [];
/** An event whose start the events sync feeds: a real one's league syncs events, a test one was loaded as documents (#3290). */
const EVENTS_FED: readonly { syncKind: ProviderSyncKind }[] = [{ syncKind: ProviderSyncKind.EVENTS }];
const UTC = 'UTC';
const READY = {
  now: NOW,
  nextSlotStart: new Date(NOW.getTime() + 3 * DAY),
  autoReleaseDays: 7,
  scheduledRoundCount: 4,
  participantCount: 120,
  untieredParticipantCount: 0,
  emptyTierNumbers: [],
  isPriced: true,
  unpricedParticipantCount: 0,
  bracketBlockers: null,
  contestSetupCount: 2,
  rosterSetupCount: 1,
  pairsBySeed: false,
  unseededParticipantCount: 0,
  emptySeatCount: null,
  unnamedSeedGroups: [],
  format: null,
};

describe('evaluateReleaseChecks (#1823, #2049)', () => {
  it('passes every check of a ready event, leaving out the bracket and seeds checks it has none of, and has no start check', () => {
    const checks = evaluateReleaseChecks(READY);

    expect(checks.every((check) => check.passed)).toBe(true);
    expect(checks.map((check) => check.key)).toEqual(['ROUNDS_SCHEDULED', 'FIELD_LOADED', 'TIERS_ASSIGNED', 'TIERS_FILLED', 'PRICES_ASSIGNED', 'CONTEST_SETUPS_ON']);
  });

  it('passes an event whose next slot is days away even though an earlier slot already started: a late release is allowed', () => {
    const checks = evaluateReleaseChecks({ ...READY, nextSlotStart: new Date(NOW.getTime() + DAY) });

    expect(failedReleaseChecks(checks)).toEqual([]);
  });

  it('leaves out the tier and price checks of an event no tiered or budget setup covers, such as a bowl slate, so its unseeded, unpriced field does not hold its release', () => {
    const checks = evaluateReleaseChecks({ ...READY, rosterSetupCount: 0, untieredParticipantCount: 80, emptyTierNumbers: [2, 3], isPriced: false });

    expect(checks.every((check) => check.passed)).toBe(true);
    expect(checks.map((check) => check.key)).toEqual(['ROUNDS_SCHEDULED', 'FIELD_LOADED', 'CONTEST_SETUPS_ON']);
  });

  it('fails each check on its own value with the releases it holds: an unpriced field and an incomplete bracket hold every release', () => {
    const checks = evaluateReleaseChecks({ ...READY, isPriced: false, bracketBlockers: ['its bracket is not loaded'] });

    expect(checks.filter((check) => !check.passed)).toEqual([
      { key: 'PRICES_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: null },
      { key: 'BRACKET_COMPLETE', passed: false, holds: 'EVERY_RELEASE', value: ['its bracket is not loaded'] },
    ]);
  });

  it('marks the rounds and contest-setup checks as holding only the automatic release, so a root admin may release past them', () => {
    const checks = evaluateReleaseChecks({ ...READY, scheduledRoundCount: 0, contestSetupCount: 0 });

    expect(failedReleaseChecks(checks).map((check) => [check.key, check.holds])).toEqual([
      ['ROUNDS_SCHEDULED', 'AUTOMATIC_RELEASE'],
      ['CONTEST_SETUPS_ON', 'AUTOMATIC_RELEASE'],
    ]);
    expect(manualReleaseBlockers(checks)).toEqual([]);
  });
});

describe('the seeds check (#2049)', () => {
  const seeded = { ...READY, pairsBySeed: true };

  it('passes an event that pairs by seed when every active participant has a seed', () => {
    expect(evaluateReleaseChecks(seeded).find((check) => check.key === ReleaseCheckKey.SEEDS_PRESENT))
      .toEqual({ key: 'SEEDS_PRESENT', passed: true, holds: 'EVERY_RELEASE', value: 0 });
  });

  it('holds every release when seeds are missing inside the league\'s automatic release window', () => {
    const checks = evaluateReleaseChecks({ ...seeded, unseededParticipantCount: 2 });

    expect(manualReleaseBlockers(checks)).toEqual([{ key: 'SEEDS_PRESENT', passed: false, holds: 'EVERY_RELEASE', value: 2 }]);
  });

  it('only warns about missing seeds before the window opens, holding no release', () => {
    const checks = evaluateReleaseChecks({ ...seeded, unseededParticipantCount: 2, nextSlotStart: new Date(NOW.getTime() + 10 * DAY) });

    expect(checks.find((check) => check.key === ReleaseCheckKey.SEEDS_PRESENT)).toEqual({ key: 'SEEDS_PRESENT', passed: false, holds: 'NOTHING', value: 2 });
    expect(failedReleaseChecks(checks)).toEqual([]);
  });

  it('only warns about missing seeds in a league with automatic release off, which has no window', () => {
    const checks = evaluateReleaseChecks({ ...seeded, unseededParticipantCount: 2, autoReleaseDays: null });

    expect(checks.find((check) => check.key === ReleaseCheckKey.SEEDS_PRESENT)?.holds).toBe(ReleaseCheckHold.NOTHING);
  });

  it('leaves the seeds check out of an event with no field yet, whose empty field is the field check\'s to report', () => {
    const checks = evaluateReleaseChecks({ ...seeded, participantCount: 0 });

    expect(checks.map((check) => check.key)).not.toContain(ReleaseCheckKey.SEEDS_PRESENT);
  });

  it('needs seeds only for a slot that reseeds its winners, never a fixed bracket', () => {
    expect(pairingNeedsSeeds(SlotPairing.RESEEDED)).toBe(true);
    expect(pairingNeedsSeeds(SlotPairing.FIXED)).toBe(false);
  });
});

describe('the bracket seats check (#2182)', () => {
  const seated = { ...READY, emptySeatCount: 0 };

  it('passes an event whose Season seats all hold a team, judged after the seeds check', () => {
    const checks = evaluateReleaseChecks(seated);

    expect(checks.find((check) => check.key === ReleaseCheckKey.SEATS_FILLED)).toEqual({ key: 'SEATS_FILLED', passed: true, holds: 'EVERY_RELEASE', value: { emptySeats: 0, unnamedSeedGroups: [] } });
    expect(checks.map((check) => check.key).slice(-2)).toEqual(['SEATS_FILLED', 'CONTEST_SETUPS_ON']);
  });

  it('judges a seated event that pairs by seed by its seats alone, with no seeds check: its seeds are its seats\'', () => {
    const checks = evaluateReleaseChecks({ ...seated, pairsBySeed: true, emptySeatCount: 2 });

    expect(checks.map((check) => check.key)).not.toContain(ReleaseCheckKey.SEEDS_PRESENT);
    expect(checks.find((check) => check.key === ReleaseCheckKey.SEATS_FILLED)).toMatchObject({ passed: false, value: { emptySeats: 2, unnamedSeedGroups: [] } });
  });

  it('holds every release, a root admin\'s too, when seats are empty inside the league\'s automatic release window', () => {
    const checks = evaluateReleaseChecks({ ...seated, emptySeatCount: 3 });

    expect(manualReleaseBlockers(checks)).toEqual([{ key: 'SEATS_FILLED', passed: false, holds: 'EVERY_RELEASE', value: { emptySeats: 3, unnamedSeedGroups: [] } }]);
  });

  it('only warns about empty seats before the window opens, or in a league with automatic release off', () => {
    const early = evaluateReleaseChecks({ ...seated, emptySeatCount: 3, nextSlotStart: new Date(NOW.getTime() + 10 * DAY) });
    const off = evaluateReleaseChecks({ ...seated, emptySeatCount: 3, autoReleaseDays: null });

    expect(early.find((check) => check.key === ReleaseCheckKey.SEATS_FILLED)?.holds).toBe(ReleaseCheckHold.NOTHING);
    expect(failedReleaseChecks(early)).toEqual([]);
    expect(off.find((check) => check.key === ReleaseCheckKey.SEATS_FILLED)?.holds).toBe(ReleaseCheckHold.NOTHING);
  });

  it('fails the seats check while a region named each Season has no name this Season, though every seat holds a team (10h.2f)', () => {
    const checks = evaluateReleaseChecks({ ...seated, unnamedSeedGroups: ['Region 1', 'Region 3'] });

    expect(manualReleaseBlockers(checks)).toEqual([{ key: 'SEATS_FILLED', passed: false, holds: 'EVERY_RELEASE', value: { emptySeats: 0, unnamedSeedGroups: ['Region 1', 'Region 3'] } }]);
  });

  it('leaves the seats check out of an event with no seats, and of one whose field is not loaded yet', () => {
    expect(evaluateReleaseChecks(READY).map((check) => check.key)).not.toContain(ReleaseCheckKey.SEATS_FILLED);
    expect(evaluateReleaseChecks({ ...seated, emptySeatCount: 3, participantCount: 0 }).map((check) => check.key)).not.toContain(ReleaseCheckKey.SEATS_FILLED);
  });
});

describe('the format check (#2430)', () => {
  it('leaves the format check out of an event whose feed names no format', () => {
    expect(evaluateReleaseChecks(READY).map((check) => check.key)).not.toContain(ReleaseCheckKey.FORMAT_SCORED);
  });

  it('passes an event whose feed names a format its provider scores, judged on that format', () => {
    const checks = evaluateReleaseChecks({ ...READY, format: { format: CompetitionFormat.INDIVIDUAL_SCORE, scored: true } });

    expect(checks.at(-1)).toEqual({ key: ReleaseCheckKey.FORMAT_SCORED, passed: true, holds: ReleaseCheckHold.EVERY_RELEASE, value: CompetitionFormat.INDIVIDUAL_SCORE });
    expect(failedReleaseChecks(checks)).toEqual([]);
  });

  it('fails an event of a format its provider does not score, holding a root admin\'s release too, whatever the window', () => {
    const checks = evaluateReleaseChecks({ ...READY, nextSlotStart: new Date(NOW.getTime() + 60 * DAY), format: { format: CompetitionFormat.TEAM_SCORE, scored: false } });

    expect(manualReleaseBlockers(checks)).toEqual([{ key: ReleaseCheckKey.FORMAT_SCORED, passed: false, holds: ReleaseCheckHold.EVERY_RELEASE, value: CompetitionFormat.TEAM_SCORE }]);
  });
});

describe('describeFailedReleaseCheck (#1823)', () => {
  const words = (check: ReleaseCheck) => describeFailedReleaseCheck(check, GOLFER);
  const held = ReleaseCheckHold.EVERY_RELEASE;

  it('words every failed check the way a release refusal and the draft email say it', () => {
    expect(words({ key: ReleaseCheckKey.ROUNDS_SCHEDULED, passed: false, holds: held, value: 0 })).toEqual(['its rounds are not scheduled']);
    expect(words({ key: ReleaseCheckKey.FIELD_LOADED, passed: false, holds: held, value: 0 })).toEqual(['its field is not loaded']);
    expect(words({ key: ReleaseCheckKey.TIERS_ASSIGNED, passed: false, holds: held, value: 3 })).toEqual(['3 active participant(s) have no tier']);
    expect(words({ key: ReleaseCheckKey.TIERS_FILLED, passed: false, holds: held, value: [5, 6] })).toEqual(['Tier 5 has no golfers', 'Tier 6 has no golfers']);
    expect(words({ key: ReleaseCheckKey.PRICES_ASSIGNED, passed: false, holds: held, value: null })).toEqual(['its prices have not been assigned']);
    expect(words({ key: ReleaseCheckKey.PRICES_ASSIGNED, passed: false, holds: held, value: 4 })).toEqual(['4 active participant(s) have no price']);
    expect(words({ key: ReleaseCheckKey.BRACKET_COMPLETE, passed: false, holds: held, value: ['its bracket is not loaded'] })).toEqual(['its bracket is not loaded']);
    expect(words({ key: ReleaseCheckKey.SEEDS_PRESENT, passed: false, holds: held, value: 2 })).toEqual(['2 active participant(s) have no seed']);
    expect(words({ key: ReleaseCheckKey.SEATS_FILLED, passed: false, holds: held, value: { emptySeats: 3, unnamedSeedGroups: [] } })).toEqual(['3 bracket seat(s) have no team']);
    expect(words({ key: ReleaseCheckKey.SEATS_FILLED, passed: false, holds: held, value: { emptySeats: 0, unnamedSeedGroups: ['Region 2'] } })).toEqual(['Region 2 has no name this season']);
    expect(words({ key: ReleaseCheckKey.CONTEST_SETUPS_ON, passed: false, holds: held, value: 0 })).toEqual(['its sport league has no active contest setup']);
    expect(words({ key: ReleaseCheckKey.FORMAT_SCORED, passed: false, holds: held, value: CompetitionFormat.TEAM_SCORE })).toEqual(['its provider does not score team stroke play']);
  });
});

describe('the automatic release window (#1823, #2049)', () => {
  it('holds a next slot still ahead and no more days away than the window, and not one started, further off or missing', () => {
    expect(isWithinAutoReleaseWindow(new Date(NOW.getTime() + 7 * DAY), 7, NOW)).toBe(true);
    expect(isWithinAutoReleaseWindow(new Date(NOW.getTime() + 7 * DAY + 1), 7, NOW)).toBe(false);
    expect(isWithinAutoReleaseWindow(NOW, 7, NOW)).toBe(false);
    expect(isWithinAutoReleaseWindow(null, 7, NOW)).toBe(false);
    expect(autoReleaseHorizon(NOW)).toEqual(new Date(NOW.getTime() + AUTO_RELEASE_DAYS_RANGE.max * DAY));
  });

  it('opens the window the league\'s days before the next slot starts', () => {
    expect(autoReleaseWindowOpensAt(new Date(NOW.getTime() + 10 * DAY), 7)).toEqual(new Date(NOW.getTime() + 3 * DAY));
  });
});

describe('when a Season slot has started, the one rule (#2013, #2049)', () => {
  const ahead = new Date(NOW.getTime() + DAY);
  const past = new Date(NOW.getTime() - DAY);
  const event = { status: SportEventStatus.SCHEDULED, startDate: ahead, kindSyncProviders: NO_FEED };
  const synced = (status: SeasonSlotStatus, startsAt: Date | null, precision: StartPrecision = StartPrecision.DATE_TIME) => (
    { status, startsAt, startsAtPrecision: startsAt === null ? null : precision, isTestData: false }
  );

  it('counts a synced slot started once its first game\'s start has passed, even while the feed has not moved its status', () => {
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.SCHEDULED, past), event, NOW)).toBe(true);
  });

  it('does not count a synced slot started before its posted start, whatever the feed says of its status (#3010)', () => {
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.IN_PROGRESS, ahead), event, NOW)).toBe(false);
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.COMPLETED, ahead), event, NOW)).toBe(false);
  });

  it('counts a synced slot started at its posted start exactly', () => {
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.SCHEDULED, NOW), event, NOW)).toBe(true);
  });

  it('never counts a cancelled slot, or one with no posted start, as started, whatever its status', () => {
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.CANCELLED, past), event, NOW)).toBe(false);
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.SCHEDULED, null), event, NOW)).toBe(false);
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.IN_PROGRESS, null), event, NOW)).toBe(false);
  });

  it('judges a test slot by its event\'s timing, not its own', () => {
    const testSlot = { status: SeasonSlotStatus.SCHEDULED, startsAt: past, startsAtPrecision: StartPrecision.DATE_TIME, isTestData: true };
    expect(hasSeasonSlotStarted(testSlot, event, NOW)).toBe(false);
    expect(hasSeasonSlotStarted(testSlot, { status: SportEventStatus.IN_PROGRESS, startDate: ahead, kindSyncProviders: NO_FEED }, NOW)).toBe(true);
  });

  it('judges a test slot loaded as documents by its own fed start, as any fed slot, not its event\'s timing (#3706)', () => {
    const loaded = (startsAt: Date) => ({ status: SeasonSlotStatus.SCHEDULED, startsAt, startsAtPrecision: StartPrecision.DATE_TIME, isTestData: true });
    expect(hasSeasonSlotStarted(loaded(past), { ...event, kindSyncProviders: EVENTS_FED }, NOW)).toBe(true);
    expect(hasSeasonSlotStarted(loaded(ahead), { status: SportEventStatus.IN_PROGRESS, startDate: past, kindSyncProviders: EVENTS_FED }, NOW)).toBe(false);
  });

  it('dates a test slot by hand only while no provider feeds its start: a fed kind other than the events sync leaves it a root admin\'s (#3706)', () => {
    const testSlot = { isTestData: true };
    expect(isSlotDatedByHand(testSlot, { kindSyncProviders: NO_FEED })).toBe(true);
    expect(isSlotDatedByHand(testSlot, { kindSyncProviders: [{ syncKind: ProviderSyncKind.SCORES }] })).toBe(true);
    expect(isSlotDatedByHand(testSlot, { kindSyncProviders: EVENTS_FED })).toBe(false);
    expect(isSlotDatedByHand({ isTestData: false }, { kindSyncProviders: NO_FEED })).toBe(false);
  });

  it('never counts a slot whose start is only a day as started by the clock, even once that day has passed, while its status is still scheduled', () => {
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.SCHEDULED, past, StartPrecision.DATE), event, NOW)).toBe(false);
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.SCHEDULED, NOW, StartPrecision.DATE), event, NOW)).toBe(false);
  });

  it('counts a slot whose start is only a day as started once its own status says it is under way or over', () => {
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.IN_PROGRESS, past, StartPrecision.DATE), event, NOW)).toBe(true);
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.COMPLETED, past, StartPrecision.DATE), event, NOW)).toBe(true);
    expect(hasSeasonSlotStarted(synced(SeasonSlotStatus.CANCELLED, past, StartPrecision.DATE), event, NOW)).toBe(false);
  });
});

describe('when a Season slot is due to start (#3097)', () => {
  const event = { status: SportEventStatus.SCHEDULED, startDate: null, kindSyncProviders: NO_FEED };
  const dayOnly = (status: SeasonSlotStatus, day: string) => ({ status, startsAt: new Date(`${day}T00:00:00Z`), startsAtPrecision: StartPrecision.DATE, isTestData: false });
  const NEW_YORK = 'America/New_York';

  it('makes a day-only slot due from its day\'s local midnight in the league\'s time zone, though it has not started until its play does', () => {
    const slot = dayOnly(SeasonSlotStatus.SCHEDULED, '2026-01-15');
    expect(seasonSlotDueAt(slot, NEW_YORK)).toEqual(new Date('2026-01-15T05:00:00Z'));
    expect(isSeasonSlotDue(slot, event, NEW_YORK, new Date('2026-01-15T04:59:00Z'))).toBe(false);
    expect(isSeasonSlotDue(slot, event, NEW_YORK, new Date('2026-01-15T05:00:00Z'))).toBe(true);
    expect(hasSeasonSlotStarted(slot, event, new Date('2026-01-16T12:00:00Z'))).toBe(false);
  });

  it('makes a timed slot due at its posted start, and never a cancelled or unscheduled one', () => {
    const timed = { status: SeasonSlotStatus.SCHEDULED, startsAt: NOW, startsAtPrecision: StartPrecision.DATE_TIME, isTestData: false };
    expect(isSeasonSlotDue(timed, event, NEW_YORK, NOW)).toBe(true);
    expect(isSeasonSlotDue(timed, event, NEW_YORK, new Date(NOW.getTime() - 1))).toBe(false);
    expect(isSeasonSlotDue({ ...timed, status: SeasonSlotStatus.CANCELLED }, event, NEW_YORK, NOW)).toBe(false);
    expect(isSeasonSlotDue({ ...dayOnly(SeasonSlotStatus.CANCELLED, '2026-01-14') }, event, NEW_YORK, NOW)).toBe(false);
    expect(isSeasonSlotDue({ ...timed, startsAt: null, startsAtPrecision: null }, event, NEW_YORK, NOW)).toBe(false);
  });

  it('passes a day-only slot whose day has begun by as the next to start, so a passed day never blocks the slots after it', () => {
    const passed = dayOnly(SeasonSlotStatus.SCHEDULED, '2026-01-14');
    const later = dayOnly(SeasonSlotStatus.SCHEDULED, '2026-01-20');
    expect(nextSlotToStart([passed, later], event, NEW_YORK, NOW)).toEqual(new Date('2026-01-20T05:00:00Z'));
  });
});

describe('hasSlotLeftToStart (#3278)', () => {
  const event = { status: SportEventStatus.DRAFT, startDate: new Date(NOW.getTime() - 2 * DAY), kindSyncProviders: NO_FEED };
  const slot = (status: SeasonSlotStatus, startsAt: Date | null) => ({ status, startsAt, startsAtPrecision: startsAt === null ? null : StartPrecision.DATE_TIME, isTestData: false });
  const UTC = 'UTC';

  it('is true while some slot starts later, so a contest can still be made on the event', () => {
    expect(hasSlotLeftToStart([slot(SeasonSlotStatus.COMPLETED, new Date(NOW.getTime() - DAY)), slot(SeasonSlotStatus.SCHEDULED, new Date(NOW.getTime() + DAY))], event, UTC, NOW)).toBe(true);
  });

  it('is false once every slot has started, whatever the slot\'s status says', () => {
    expect(hasSlotLeftToStart([slot(SeasonSlotStatus.COMPLETED, new Date(NOW.getTime() - 2 * DAY)), slot(SeasonSlotStatus.SCHEDULED, new Date(NOW.getTime() - DAY))], event, UTC, NOW)).toBe(false);
  });

  it('is false for a day-only slot whose day has begun in its league\'s time zone, though its play has not started', () => {
    const dayOnly = { status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2026-01-15T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, isTestData: false };
    expect([
      hasSlotLeftToStart([dayOnly], event, 'America/New_York', new Date('2026-01-15T04:59:00Z')),
      hasSlotLeftToStart([dayOnly], event, 'America/New_York', new Date('2026-01-15T05:00:00Z')),
    ]).toEqual([true, false]);
  });

  it('counts a slot with no start yet as left to start: it has not started, it only has no date to give', () => {
    expect(hasSlotLeftToStart([slot(SeasonSlotStatus.SCHEDULED, null)], event, UTC, NOW)).toBe(true);
  });

  it('is false for an event whose every slot is cancelled, or that covers none', () => {
    expect([
      hasSlotLeftToStart([slot(SeasonSlotStatus.CANCELLED, new Date(NOW.getTime() + DAY)), slot(SeasonSlotStatus.CANCELLED, null)], event, UTC, NOW),
      hasSlotLeftToStart([], event, UTC, NOW),
    ]).toEqual([false, false]);
  });

  it('reads a test slot by the one started rule, its event\'s start', () => {
    const testSlot = { status: SeasonSlotStatus.SCHEDULED, startsAt: null, startsAtPrecision: null, isTestData: true };
    expect([
      hasSlotLeftToStart([testSlot], event, UTC, NOW),
      hasSlotLeftToStart([testSlot], { ...event, startDate: new Date(NOW.getTime() + DAY) }, UTC, NOW),
    ]).toEqual([false, true]);
  });
});

describe('nextSlotToStart (#2049)', () => {
  const event = { status: SportEventStatus.DRAFT, startDate: new Date(NOW.getTime() - 2 * DAY), kindSyncProviders: NO_FEED };
  const slot = (status: SeasonSlotStatus, startsAt: Date | null) => ({ status, startsAt, startsAtPrecision: startsAt === null ? null : StartPrecision.DATE_TIME, isTestData: false });

  it('is the earliest start of the slots not yet started, skipping started, cancelled and unscheduled ones', () => {
    const next = nextSlotToStart([
      slot(SeasonSlotStatus.COMPLETED, new Date(NOW.getTime() - 2 * DAY)),
      slot(SeasonSlotStatus.SCHEDULED, new Date(NOW.getTime() - DAY)),
      slot(SeasonSlotStatus.CANCELLED, new Date(NOW.getTime() + DAY)),
      slot(SeasonSlotStatus.SCHEDULED, new Date(NOW.getTime() + 5 * DAY)),
      slot(SeasonSlotStatus.SCHEDULED, new Date(NOW.getTime() + 3 * DAY)),
      slot(SeasonSlotStatus.SCHEDULED, null),
    ], event, UTC, NOW);

    expect(next).toEqual(new Date(NOW.getTime() + 3 * DAY));
  });

  it('keeps a slot the feed calls under way early as the next to start, by its posted start still ahead (#3010)', () => {
    expect(nextSlotToStart([slot(SeasonSlotStatus.IN_PROGRESS, new Date(NOW.getTime() + DAY))], event, UTC, NOW)).toEqual(new Date(NOW.getTime() + DAY));
  });

  it('is null for an event with every slot started', () => {
    expect(nextSlotToStart([slot(SeasonSlotStatus.COMPLETED, new Date(NOW.getTime() - DAY))], event, UTC, NOW)).toBeNull();
  });
});

describe('nextSlotToStart: the slot that starts earliest (#2020)', () => {
  const event = { status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + DAY), kindSyncProviders: NO_FEED };
  const slot = (startsAt: Date | null) => ({ status: SeasonSlotStatus.SCHEDULED, startsAt, startsAtPrecision: startsAt === null ? null : StartPrecision.DATE_TIME, isTestData: false });

  it('is the start of the slot that starts earliest, whatever order the slots come in', () => {
    const first = new Date(NOW.getTime() + 2 * DAY);
    expect(nextSlotToStart([slot(new Date(NOW.getTime() + 4 * DAY)), slot(first), slot(new Date(NOW.getTime() + 3 * DAY))], event, UTC, NOW)).toEqual(first);
  });

  it('is null with no slot ahead', () => {
    expect(nextSlotToStart([slot(null)], event, UTC, NOW)).toBeNull();
  });
});
