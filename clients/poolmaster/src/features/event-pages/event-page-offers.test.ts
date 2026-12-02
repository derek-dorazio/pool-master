import { describe, expect, it } from 'vitest';
import { primaryOffer, withPrimaryOffer } from './event-page-offers';
import { championshipWeekendFixture, offerFixture } from './event-page-test-fixtures';

describe('a page\'s primary offer', () => {
  it('pairs each page with its primary offer, in the order given, and leaves out a page between seasons with none', () => {
    const heading = championshipWeekendFixture({ id: 'page-heading' });
    const between = championshipWeekendFixture({ id: 'page-between', offers: [offerFixture('nfl-squares', { sortOrder: 3 })] });

    expect(primaryOffer(between)).toBeUndefined();
    expect(withPrimaryOffer([between, heading])).toEqual([{ page: heading, primary: primaryOffer(heading) }]);
  });
});
