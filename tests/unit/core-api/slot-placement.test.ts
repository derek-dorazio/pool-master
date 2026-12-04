import { expect } from '@jest/globals';
import { PrismaSlotProviderMatchType } from '@prisma/client';
import { placedByWindowUnder, windowsPlacedUnder } from '../../../packages/core-api/src/adapters/slot-placement';

// Which Season slots the league's selected provider mapping places by date window, and the windows
// already set on such slots that a root admin's new window must not overlap.

const SELECTED = 'mapping-selected';
type Mapping = { sportLeagueProviderMappingId: string; matchType: PrismaSlotProviderMatchType };
const byWindow: Mapping[] = [{ sportLeagueProviderMappingId: SELECTED, matchType: PrismaSlotProviderMatchType.DATE_WINDOW }];
const START = new Date('2027-12-18T00:00:00Z');
const END = new Date('2027-12-21T00:00:00Z');

describe('slot placement by date window', () => {
  it('places a slot by window only through a DATE_WINDOW mapping of the selected provider mapping', () => {
    expect(placedByWindowUnder(SELECTED, byWindow)).toBe(true);
    expect(placedByWindowUnder('mapping-other', byWindow)).toBe(false);
    expect(placedByWindowUnder(null, byWindow)).toBe(false);
    expect(placedByWindowUnder(SELECTED, [{ sportLeagueProviderMappingId: SELECTED, matchType: PrismaSlotProviderMatchType.REST_OF_PHASE }])).toBe(false);
  });

  it('answers the set windows of slots placed by window, leaving out a slot with an end unset or placed another way', () => {
    const slot = (id: string, overrides: Partial<{ windowStartsAt: Date | null; windowEndsAt: Date | null }> = {}, providerMappings = byWindow) => ({
      id, windowStartsAt: START, windowEndsAt: END, ...overrides, definition: { key: id.toUpperCase(), providerMappings },
    });

    expect(windowsPlacedUnder(SELECTED, [
      slot('quarterfinal'),
      slot('no-start', { windowStartsAt: null }),
      slot('no-end', { windowEndsAt: null }),
      slot('bowl', {}, [{ sportLeagueProviderMappingId: SELECTED, matchType: PrismaSlotProviderMatchType.REST_OF_PHASE }]),
    ])).toEqual([{ seasonSlotId: 'quarterfinal', key: 'QUARTERFINAL', startsAt: START, endsAt: END }]);
  });
});
