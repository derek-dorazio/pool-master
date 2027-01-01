import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { tieredChoices } from '@/test/rules-bounds';
import { buildManagedContest, buildTier } from '../test/contest-admin-fixtures';
import {
  bindManageContestMocks,
  primeMocks,
  renderAt,
} from '../test/manage-contest-scene';

bindManageContestMocks();

describe('Commissioner tools › Contests › one contest › tiers', () => {
  it('lists the event\'s tiers in the order the API sends them, Tier 1 on top, each with its golfer count', async () => {
    primeMocks({
      managedContest: buildManagedContest({ sportEvents: [{ sportEventId: 'event-1', effectiveTiers: [buildTier(1, 8), buildTier(2, 1), buildTier(3, 14)], tieredRosterChoices: tieredChoices(3, 1) }] }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const tiers = within(await screen.findByTestId('contest-tiers'));
    const rows = tiers.getAllByTestId(/^contest-tier-\d$/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['contest-tier-1', 'contest-tier-2', 'contest-tier-3']);
    expect(rows[0]).toHaveTextContent('Tier 1');
    expect(rows[0]).toHaveTextContent('8 golfers');
    expect(rows[1]).toHaveTextContent('1 golfer');
  });
});
