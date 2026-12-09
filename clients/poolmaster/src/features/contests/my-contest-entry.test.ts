import { describe, expect, it } from 'vitest';
import { ContestEntryStatus, ContestStatus, ContestType } from '@poolmaster/shared/domain';
import type { ContestDto } from '@/lib/api';
import { buildContest, buildContestEntry, buildContestSportEvent } from './test/contest-admin-fixtures';
import { entrySlotIdOf } from './test/covered-slots';
import { contestCapacityCount, describeContestNextStep, isContestFull } from './my-contest-entry';

const NOW = new Date('2026-04-01T12:00:00.000Z');
const open = buildContest({
  id: 'contest-1',
  status: ContestStatus.OPEN,
  sportEvents: [buildContestSportEvent({ startDate: '2026-04-10T12:00:00.000Z' })],
  canEnter: true,
});

const SUBMITTED_AT = '2026-04-09T12:00:00.000Z';

/** When a slot in `status` was submitted: a submitted slot has its time, a draft none. */
function submittedAtFor(status: ContestEntryStatus): string | null {
  return status === ContestEntryStatus.SUBMITTED ? SUBMITTED_AT : null;
}

function entry(id: string, status: ContestEntryStatus) {
  return buildContestEntry({ id, name: id, slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status, submittedAt: submittedAtFor(status) }] });
}

function nextStep(overrides: Partial<Parameters<typeof describeContestNextStep>[0]> = {}) {
  return describeContestNextStep({
    bestPlace: undefined,
    contest: open,
    entriesState: 'ready',
    hasTeam: true,
    leagueCode: 'BIGDAWGS',
    myEntries: [],
    now: NOW,
    placeByEntryId: new Map(),
    ...overrides,
  });
}

describe('describeContestNextStep', () => {
  it('starts a new entry on an open contest the team is not in', () => {
    expect(nextStep()).toEqual({ kind: 'start' });
  });

  it('opens a submitted entry\'s pick screen as Edit picks, with Add entry while there is room', () => {
    expect(nextStep({ myEntries: [entry('entry-1', ContestEntryStatus.SUBMITTED)] })).toEqual({
      kind: 'entered',
      canAddEntry: true,
      edit: { label: 'Edit picks', to: '/league/BIGDAWGS/contests/contest-1/entries/entry-1' },
    });
  });

  it('opens a draft entry\'s pick screen to finish it', () => {
    expect(nextStep({ myEntries: [entry('entry-2', ContestEntryStatus.DRAFT)] })).toMatchObject({
      kind: 'entered',
      edit: { label: 'Finish your picks', to: '/league/BIGDAWGS/contests/contest-1/entries/entry-2' },
    });
  });

  it('sends Edit picks to the contest page when the team has more than one entry, where each has its ✎', () => {
    const step = nextStep({ myEntries: [entry('entry-1', ContestEntryStatus.SUBMITTED), entry('entry-2', ContestEntryStatus.DRAFT)] });

    expect(step).toMatchObject({ kind: 'entered', edit: { label: 'Edit picks', to: '/league/BIGDAWGS/contests/contest-1' } });
  });

  it('says Full on a full contest the team is not in, and offers no Add entry to a team that is', () => {
    const full: ContestDto = { ...open, entriesPerContest: 2, entryCount: 2, canEnter: false };

    expect(nextStep({ contest: full })).toEqual({ kind: 'full' });
    expect(nextStep({ contest: full, myEntries: [entry('entry-1', ContestEntryStatus.SUBMITTED)] })).toMatchObject({ kind: 'entered', canAddEntry: false });
  });

  it('offers no Add entry to a team at its own entry limit in a contest with room, as the API says it cannot enter', () => {
    const atTeamLimit: ContestDto = { ...open, entriesPerContest: 50, allEntryCount: 3, canEnter: false };

    expect(nextStep({ contest: atTeamLimit, myEntries: [entry('entry-1', ContestEntryStatus.SUBMITTED)] })).toMatchObject({ kind: 'entered', canAddEntry: false });
  });

  it('gives a live contest the team\'s best place, or none when it is not in it', () => {
    const live: ContestDto = { ...open, status: ContestStatus.ACTIVE };
    const place = { entryId: 'entry-1', position: 3, tied: false, displayPosition: '3', isOut: false };

    expect(nextStep({ contest: live, bestPlace: place })).toEqual({ kind: 'standing', place, picks: null });
    expect(nextStep({ contest: live })).toEqual({ kind: 'standing', place: null, picks: null });
  });

  describe('a live contest picked week by week', () => {
    const weeks = [1, 2].map((week) => buildContestSportEvent({ sportEventId: `week-${week}`, name: `Week ${week}`, startDate: `2026-04-0${week}T17:00:00.000Z` }));
    const base = buildContest({ id: 'survivor', status: ContestStatus.ACTIVE, contestType: ContestType.SURVIVOR, sportEvents: weeks });
    const survivor: ContestDto = {
      ...base,
      coveredSlots: base.coveredSlots.map((slot, index) => ({ ...slot, weekNumber: index + 1 })),
      openPickSlotId: entrySlotIdOf('week-2'),
    };
    const onWeek2 = (id: string, status: ContestEntryStatus) => buildContestEntry({ id, name: id, slots: [
      { contestSeasonSlotId: entrySlotIdOf('week-1'), status: ContestEntryStatus.SUBMITTED, submittedAt: SUBMITTED_AT },
      { contestSeasonSlotId: entrySlotIdOf('week-2'), status, submittedAt: submittedAtFor(status) },
    ] });

    it('offers Make week 2 picks beside the standing once week 1 has kicked off and week 2 takes picks, for an entry with none on week 2', () => {
      expect(nextStep({ contest: survivor, myEntries: [onWeek2('entry-1', ContestEntryStatus.DRAFT)] })).toEqual({
        kind: 'standing',
        place: null,
        picks: { label: 'Make week 2 picks', to: '/league/BIGDAWGS/contests/survivor/entries/entry-1' },
      });
    });

    it('offers Edit picks once week 2\'s picks are in, and the contest page when the team has more than one entry', () => {
      expect(nextStep({ contest: survivor, myEntries: [onWeek2('entry-1', ContestEntryStatus.SUBMITTED)] })).toMatchObject({
        picks: { label: 'Edit picks', to: '/league/BIGDAWGS/contests/survivor/entries/entry-1' },
      });
      expect(nextStep({ contest: survivor, myEntries: [onWeek2('entry-1', ContestEntryStatus.SUBMITTED), onWeek2('entry-2', ContestEntryStatus.DRAFT)] })).toMatchObject({
        picks: { label: 'Edit picks', to: '/league/BIGDAWGS/contests/survivor' },
      });
    });

    it('offers no picks while no week takes picks, to a team with no entry, or while its entries are unknown', () => {
      expect(nextStep({ contest: { ...survivor, openPickSlotId: null }, myEntries: [onWeek2('entry-1', ContestEntryStatus.DRAFT)] })).toMatchObject({ picks: null });
      expect(nextStep({ contest: survivor })).toMatchObject({ picks: null });
      expect(nextStep({ contest: survivor, entriesState: 'loading', myEntries: undefined })).toMatchObject({ kind: 'standing', picks: null });
    });
  });

  it('offers nothing on a set-up contest, or an open one whose entries have closed', () => {
    expect(nextStep({ contest: { ...open, status: ContestStatus.DRAFT } })).toEqual({ kind: 'none' });
    expect(nextStep({ now: new Date('2026-04-11T12:00:00.000Z') })).toEqual({ kind: 'none' });
  });

  it('only notes why while the entries are unknown or the viewer has no team, so it never starts a second entry', () => {
    expect(nextStep({ entriesState: 'loading', myEntries: undefined })).toEqual({ kind: 'note', note: 'Checking your entry...' });
    expect(nextStep({ entriesState: 'failed', myEntries: undefined })).toEqual({ kind: 'note', note: "We couldn't check your entry." });
    expect(nextStep({ hasTeam: false })).toEqual({ kind: 'note', note: 'Create your team to enter.' });
  });
});

describe('isContestFull', () => {
  it('is full once the count reaches the cap, and never without a cap', () => {
    expect(isContestFull({ entriesPerContest: 3 }, 3)).toBe(true);
    expect(isContestFull({ entriesPerContest: 3 }, 2)).toBe(false);
    expect(isContestFull({ entriesPerContest: null }, 500)).toBe(false);
  });
});

describe('contestCapacityCount', () => {
  it('counts every entry when the read carries it, else the submitted ones, else none', () => {
    expect(contestCapacityCount({ allEntryCount: 5, entryCount: 3 })).toBe(5);
    expect(contestCapacityCount({ allEntryCount: 0, entryCount: 3 })).toBe(3);
    expect(contestCapacityCount({ entryCount: 3 })).toBe(3);
    expect(contestCapacityCount({})).toBe(0);
  });
});
