import { FROZEN_CHAMPIONSHIP_YEAR_STATUSES } from '@poolmaster/shared/domain';

describe('FROZEN_CHAMPIONSHIP_YEAR_STATUSES (#4017)', () => {
  it('lets an open year change, and freezes it from the moment it begins to close', () => {
    expect(FROZEN_CHAMPIONSHIP_YEAR_STATUSES).toEqual(['CLOSING', 'SETTLED']);
  });
});
