import { describe, expect, it } from 'vitest';
import { ContestEntryStatus, ContestStatus, ContestType } from '@poolmaster/contract';
import type { ContestSummaryDto, MyContestEntrySummaryDto } from '@/lib/api';
import { buildContest, buildContestSportEvent, myContestEntriesData } from './test/contest-admin-fixtures';
import { describeContestNextStep } from './my-contest-entry';

const open = buildContest({
  id: 'contest-1',
  status: ContestStatus.OPEN,
  sportEvents: [buildContestSportEvent({ startDate: '2026-04-10T12:00:00.000Z' })],
});

type MyEntryFixture = Parameters<typeof myContestEntriesData>[0][number];

/** One of the team's entries in the contest, as the API's my-entries row gives it: with entries left unless told otherwise. */
function entry(id: string, status: ContestEntryStatus, overrides: Partial<MyContestEntrySummaryDto> = {}): MyEntryFixture {
  return { id, name: id, contestId: 'contest-1', status, addEntryRefusal: null, ...overrides };
}

type StepInput = Parameters<typeof describeContestNextStep>[0];

/** The step for the team's entries, given as the API's my-entries rows (#3317). */
function nextStep({ myEntries = [], ...overrides }: Partial<Omit<StepInput, 'mine'>> & { myEntries?: MyEntryFixture[] } = {}) {
  return describeContestNextStep({
    contest: open,
    entriesState: 'ready',
    hasTeam: true,
    leagueCode: 'BIGDAWGS',
    ...overrides,
    mine: myContestEntriesData(myEntries).entries,
  });
}

describe('describeContestNextStep', () => {
  it('starts a new entry on an open contest the team is not in', () => {
    expect(nextStep()).toEqual({ kind: 'start' });
  });

  it('opens a submitted entry\'s pick screen as Edit picks, with Add entry while there is room', () => {
    expect(nextStep({ myEntries: [entry('entry-1', ContestEntryStatus.SUBMITTED)] })).toEqual({
      kind: 'entered',
      offersAddEntry: true,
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

  it('starts a new entry on an open contest whatever its row could say of room, since a list row does not say a contest is full', () => {
    const row: Pick<ContestSummaryDto, 'id' | 'status' | 'entriesOpen'> = { id: open.id, status: open.status, entriesOpen: true };

    expect(nextStep({ contest: row })).toEqual({ kind: 'start' });
  });

  it('offers no Add entry once the API answers none of the team\'s entries may add another', () => {
    expect(nextStep({ myEntries: [entry('entry-1', ContestEntryStatus.SUBMITTED, { addEntryRefusal: 'TEAM_ENTRIES_USED' })] })).toMatchObject({ kind: 'entered', offersAddEntry: false });
  });

  it('offers a team its entries by the API\'s two answers apart: its picks while the contest takes them though it can add none, and nothing once both are closed', () => {
    const mine = [entry('entry-1', ContestEntryStatus.SUBMITTED, { addEntryRefusal: 'TEAM_ENTRIES_USED' })];
    const closed = [entry('entry-1', ContestEntryStatus.SUBMITTED, { addEntryRefusal: 'ENTRIES_CLOSED' })];

    expect(nextStep({ myEntries: mine })).toMatchObject({ kind: 'entered', offersAddEntry: false, edit: { label: 'Edit picks' } });
    expect(nextStep({ contest: { ...open, entriesOpen: false }, myEntries: closed })).toEqual({ kind: 'none' });
  });

  it('offers nothing but its page on a live contest with no week to pick, whether or not the team is in it', () => {
    const live = { ...open, status: ContestStatus.ACTIVE };

    expect(nextStep({ contest: live, myEntries: [entry('entry-1', ContestEntryStatus.SUBMITTED)] })).toEqual({ kind: 'live', picks: null });
    expect(nextStep({ contest: live })).toEqual({ kind: 'live', picks: null });
  });

  describe('a live contest picked week by week', () => {
    const survivor = { ...open, id: 'survivor', status: ContestStatus.ACTIVE, contestType: ContestType.SURVIVOR };
    const week2 = (status: ContestEntryStatus): MyContestEntrySummaryDto['openPickSlot'] => ({ contestSeasonSlotId: 'contest-slot-week-2', weekNumber: 2, status });
    const onWeek2 = (id: string, status: ContestEntryStatus): MyEntryFixture => ({ ...entry(id, ContestEntryStatus.SUBMITTED), contestId: 'survivor', openPickSlot: week2(status) });

    it('offers Make week 2 picks once the API names week 2 as taking the entry\'s picks, for an entry with none on it', () => {
      expect(nextStep({ contest: survivor, myEntries: [onWeek2('entry-1', ContestEntryStatus.DRAFT)] })).toEqual({
        kind: 'live',
        picks: { label: 'Make week 2 picks', to: '/league/BIGDAWGS/contests/survivor/entries/entry-1' },
      });
    });

    it('offers Finish your picks for an open slot that has no week number', () => {
      const noWeek: MyEntryFixture = { ...onWeek2('entry-1', ContestEntryStatus.DRAFT), openPickSlot: { contestSeasonSlotId: 'contest-slot-round', weekNumber: null, status: ContestEntryStatus.DRAFT } };

      expect(nextStep({ contest: survivor, myEntries: [noWeek] })).toMatchObject({ picks: { label: 'Finish your picks' } });
    });

    it('offers Edit picks once week 2\'s picks are in, and the contest page when the team has more than one entry asked for picks', () => {
      expect(nextStep({ contest: survivor, myEntries: [onWeek2('entry-1', ContestEntryStatus.SUBMITTED)] })).toMatchObject({
        picks: { label: 'Edit picks', to: '/league/BIGDAWGS/contests/survivor/entries/entry-1' },
      });
      expect(nextStep({ contest: survivor, myEntries: [onWeek2('entry-1', ContestEntryStatus.SUBMITTED), onWeek2('entry-2', ContestEntryStatus.DRAFT)] })).toMatchObject({
        picks: { label: 'Edit picks', to: '/league/BIGDAWGS/contests/survivor' },
      });
    });

    it('offers no picks while the API names no open slot on any entry, to a team with no entry, or while its entries are unknown', () => {
      expect(nextStep({ contest: survivor, myEntries: [{ ...onWeek2('entry-1', ContestEntryStatus.DRAFT), openPickSlot: null }] })).toMatchObject({ picks: null });
      expect(nextStep({ contest: survivor })).toMatchObject({ picks: null });
      expect(nextStep({ contest: survivor, entriesState: 'loading', myEntries: [onWeek2('entry-1', ContestEntryStatus.DRAFT)] })).toMatchObject({ kind: 'live', picks: null });
    });
  });

  it('offers nothing on a set-up contest, or an open one the API says takes no more entries', () => {
    expect(nextStep({ contest: { ...open, status: ContestStatus.DRAFT, entriesOpen: false } })).toEqual({ kind: 'none' });
    expect(nextStep({ contest: { ...open, entriesOpen: false } })).toEqual({ kind: 'none' });
  });

  it('only notes why while the entries are unknown or the viewer has no team, so it never starts a second entry', () => {
    expect(nextStep({ entriesState: 'loading' })).toEqual({ kind: 'note', note: 'Checking your entry...' });
    expect(nextStep({ entriesState: 'failed' })).toEqual({ kind: 'note', note: "We couldn't check your entry." });
    expect(nextStep({ hasTeam: false })).toEqual({ kind: 'note', note: 'Create your team to enter.' });
  });
});
