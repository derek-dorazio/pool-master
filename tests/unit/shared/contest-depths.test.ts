import { ContestStatus, ContestType, entryOnlySlotOf, type ContestRow, type ContestWithCoverage, type ContestWithDraw } from '@poolmaster/shared/domain';
import { buildContest } from '../../factories';

/** Each compiles only for a contest read at least that deep; the refusals below are checked by `tsc`, not at run time. */
function takesCoverage(contest: ContestWithCoverage): string {
  return contest.id;
}
function takesDraw(contest: ContestWithDraw): string {
  return contest.id;
}

describe('a contest read is taken only by a function that needs no more of the contest than the read gives (#3986)', () => {
  const contest = buildContest({ id: 'contest-1', contestType: ContestType.TIERED, status: ContestStatus.OPEN });
  const row: ContestRow = contest;
  const covered: ContestWithCoverage = contest;

  it('refuses at compile time a contest read by its row alone where a helper reads its covered slots', () => {
    // @ts-expect-error The row read no covered slots, so the contest's one entry slot cannot be told from it.
    entryOnlySlotOf(row);
    // @ts-expect-error The same for a function naming the depth it needs.
    takesCoverage(row);
    expect(true).toBe(true);
  });

  it('refuses at compile time a contest read without its draw where its draw, league status or Game is needed', () => {
    // @ts-expect-error A contest read with its slots alone would pass for one that is not drawn.
    takesDraw(covered);
    expect(true).toBe(true);
  });

  it('takes a deeper read where a shallower one is enough', () => {
    expect([takesCoverage(contest), takesDraw(contest)]).toEqual(['contest-1', 'contest-1']);
  });
});
