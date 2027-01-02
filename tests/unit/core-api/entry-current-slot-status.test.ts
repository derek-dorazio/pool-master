/** An entry's status on the slot its contest's pages open on (#4593): which slot is read, and from which of the entry's rows. */
import { expect } from '@jest/globals';
import { ContestEntryStatus, ContestType, type ContestCoveredSlot } from '@poolmaster/shared/domain';
import { currentSlotStatusOf } from '../../../packages/core-api/src/modules/contests/entry-current-slot-status';
import { buildCoveredSlot } from '../../factories';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

const NOW = new Date('2026-10-04T20:00:00.000Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60 * 1000);
const slot = (week: number, hours: number): ContestCoveredSlot => buildCoveredSlot({ contestSeasonSlotId: `slot-${week}`, seasonSlotId: `season-${week}`, playOrder: week, locksAt: at(hours), startsAt: at(hours) });
const WEEKS = [slot(1, -100), slot(2, 5), slot(3, 200)];
const entryWith = (statuses: Record<string, ContestEntryStatus>) => ({
  slots: Object.entries(statuses).map(([contestSeasonSlotId, status]) => ({ contestSeasonSlotId, status })),
});
const { DRAFT, SUBMITTED } = ContestEntryStatus;

describe('currentSlotStatusOf', () => {
  it('reads the week being picked in a contest picked week by week, not one already played or one to come', () => {
    const contest = { typeDefinition: typeDefinitionOf(ContestType.PICK_EM), coveredSlots: WEEKS };
    expect(currentSlotStatusOf(contest, entryWith({ 'slot-1': SUBMITTED, 'slot-2': DRAFT, 'slot-3': SUBMITTED }), NOW)).toBe(DRAFT);
    expect(currentSlotStatusOf(contest, entryWith({ 'slot-1': DRAFT, 'slot-2': SUBMITTED, 'slot-3': DRAFT }), NOW)).toBe(SUBMITTED);
  });

  it('reads the one row an entry has in a contest picked once, whichever slot its pages open on', () => {
    const contest = { typeDefinition: typeDefinitionOf(ContestType.TIERED), coveredSlots: WEEKS };
    expect(currentSlotStatusOf(contest, entryWith({ 'slot-1': SUBMITTED }), NOW)).toBe(SUBMITTED);
  });

  it('reads the week a survivor contest ended on, never the next one, which nobody is asked to pick (#4625)', () => {
    const contest = { typeDefinition: typeDefinitionOf(ContestType.SURVIVOR), coveredSlots: WEEKS.map((week, index) => ({ ...week, isAfterEnd: index > 0 })) };
    expect(currentSlotStatusOf(contest, entryWith({ 'slot-1': SUBMITTED, 'slot-2': DRAFT }), NOW)).toBe(SUBMITTED);
  });

  it('is a draft where the entry has no row yet, or the contest covers no slot', () => {
    expect(currentSlotStatusOf({ typeDefinition: typeDefinitionOf(ContestType.PICK_EM), coveredSlots: WEEKS }, entryWith({}), NOW)).toBe(DRAFT);
    expect(currentSlotStatusOf({ typeDefinition: typeDefinitionOf(ContestType.TIERED), coveredSlots: [] }, entryWith({}), NOW)).toBe(DRAFT);
  });
});
