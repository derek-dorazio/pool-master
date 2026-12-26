import { ChampionshipYearStatus, isChampionshipYearFrozen } from '@poolmaster/shared/domain';

describe('isChampionshipYearFrozen (#4017)', () => {
  it('lets an open year change, and freezes it from the moment it begins to close', () => {
    expect(Object.values(ChampionshipYearStatus).map((status) => [status, isChampionshipYearFrozen(status)])).toEqual([
      ['OPEN', false],
      ['CLOSING', true],
      ['SETTLED', true],
    ]);
  });
});
